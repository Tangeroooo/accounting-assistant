// @vitest-environment jsdom
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAccountingWorkbook } from "./excel-export";
import { applyDerivedState } from "./accounting";
import { CATEGORY_DEFINITIONS, createEmptyProject, type Expense } from "../types";

const templatePath = path.resolve(process.cwd(), "resources/accounting-template.xlsx");

const sharedStringValues = (document: Document) =>
  [...document.querySelectorAll("si")].map((item) =>
    [...item.querySelectorAll("t")].map((text) => text.textContent ?? "").join(""),
  );

const sharedStringCellText = (worksheet: Document, values: string[], reference: string) => {
  const cell = worksheet.querySelector(`c[r="${reference}"]`);
  const index = Number(cell?.querySelector("v")?.textContent);
  return values[index];
};

const makeExpense = (index: number): Expense => ({
  id: `expense-${index}`,
  createdOrder: index,
  category: "transport",
  date: `2026-07-${String(20 + index).padStart(2, "0")}`,
  content: `교통비 ${index}`,
  amount: 10_000 * index,
  note: "",
  receiptMode: "offline-original",
  originalConfirmed: true,
  attachments: [],
  itemDetails: "",
  isFuel: false,
  paymentSource: index === 1 ? "personal" : "team",
  payerId: index === 1 ? "payer-secret" : undefined,
  settlementTargetAmount: index === 1 ? 10_000 : 0,
  settledAmount: 0,
  settlementStatus: index === 1 ? "pending" : "not-applicable",
});

afterEach(() => vi.unstubAllGlobals());

describe("공식 템플릿 비파괴 내보내기", () => {
  it("식사 인원을 모든 품목 뒤에 '총 N명' 형식으로 붙인다", async () => {
    const originalBytes = await readFile(templatePath);
    vi.stubGlobal("fetch", async () => new Response(originalBytes));

    const project = createEmptyProject();
    project.expenses = [{
      ...makeExpense(1),
      category: "meals",
      content: "팀전체 점심 식사_추어탕*8개",
      itemDetails: "청국장*1개",
      mealHeadcount: 9,
    }];

    const outputZip = await JSZip.loadAsync(await createAccountingWorkbook(project));
    const sharedStrings = new DOMParser().parseFromString(
      await outputZip.file("xl/sharedStrings.xml")!.async("string"),
      "application/xml",
    );
    const sharedValues = sharedStringValues(sharedStrings);
    const ledger = new DOMParser().parseFromString(
      await outputZip.file("xl/worksheets/sheet3.xml")!.async("string"),
      "application/xml",
    );

    expect(sharedStringCellText(ledger, sharedValues, "C9"))
      .toBe("[식대간식비] 팀전체 점심 식사_추어탕*8개_청국장*1개_총 9명");
  });

  it("원본은 그대로 두고 금전출납부 행을 실제 영수증 건수에 맞추며 샘플을 보존한다", async () => {
    const originalBytes = await readFile(templatePath);
    const beforeHash = createHash("sha256").update(originalBytes).digest("hex");
    vi.stubGlobal("fetch", async () => new Response(originalBytes));

    const project = createEmptyProject();
    project.meta.community = "테스트";
    project.meta.teamName = "강릉팀";
    project.meta.headcount = 7;
    project.duesPerPerson = 40_000;
    project.people = [{ id: "payer-secret", name: "비공개 결제자", bankMemo: "비공개 계좌" }];
    project.expenses = Array.from({ length: 8 }, (_, index) => makeExpense(index + 1));
    project.expenses[0].category = "teamMinistry";
    project.expenses[0].amount = 305_850;
    project.expenses[6].itemDetails = "택시 1회";
    project.incomes = [
      { id: "income", type: "dues", amount: 280_000, receivedAt: "2026-07-01", memo: "" },
      { id: "support", type: "teamSupport", amount: 300_000, receivedAt: "2026-07-01", memo: "" },
    ];

    const outputBytes = await createAccountingWorkbook(applyDerivedState(project));
    const verificationDirectory = path.resolve(process.cwd(), "artifacts/verification");
    await mkdir(verificationDirectory, { recursive: true });
    await writeFile(path.join(verificationDirectory, "accounting-output.xlsx"), outputBytes);
    const originalZip = await JSZip.loadAsync(originalBytes);
    const outputZip = await JSZip.loadAsync(outputBytes);

    for (const path of ["xl/worksheets/sheet4.xml", "xl/worksheets/sheet5.xml", "xl/worksheets/sheet6.xml", "xl/styles.xml"]) {
      expect(await outputZip.file(path)?.async("uint8array")).toEqual(await originalZip.file(path)?.async("uint8array"));
    }

    const ledger = await outputZip.file("xl/worksheets/sheet3.xml")!.async("string");
    expect(ledger).toContain("SUM(D5:D11)");
    expect(ledger).not.toContain('t="inlineStr"');

    const sharedStrings = new DOMParser().parseFromString(
      await outputZip.file("xl/sharedStrings.xml")!.async("string"),
      "application/xml",
    );
    const sharedValues = sharedStringValues(sharedStrings);
    const ledgerDocument = new DOMParser().parseFromString(ledger, "application/xml");
    const originalLedgerDocument = new DOMParser().parseFromString(
      await originalZip.file("xl/worksheets/sheet3.xml")!.async("string"),
      "application/xml",
    );
    expect(sharedValues).toContain("[교통비] 교통비 7_택시 1회");
    expect(sharedValues).toContain("팀별사역지원금 300.000원\n팀회비\n5.850원 사용");
    expect(sharedStringCellText(ledgerDocument, sharedValues, "C10")).toBe("[교통비] 교통비 7_택시 1회");
    expect(sharedValues).not.toContain("비공개 결제자");
    expect(sharedValues).not.toContain("비공개 계좌");

    const templateSubtotalRows = [10, 14, 23, 28, 33, 39, 41, 46];
    const outputSubtotalRows = [12, 14, 16, 18, 20, 22, 24, 26];
    const templateCategoryRows = [5, 11, 15, 24, 29, 34, 40, 42];
    const outputCategoryRows = [5, 13, 15, 17, 19, 21, 23, 25];
    expect(outputCategoryRows.map((row) => sharedStringCellText(ledgerDocument, sharedValues, `A${row}`)))
      .toEqual(templateCategoryRows.map((row) => sharedStringCellText(originalLedgerDocument, sharedValues, `A${row}`)));
    expect(outputCategoryRows.map((row) => ledgerDocument.querySelector(`c[r="A${row}"]`)?.getAttribute("s")))
      .toEqual(templateCategoryRows.map((row) => originalLedgerDocument.querySelector(`c[r="A${row}"]`)?.getAttribute("s")));
    expect(sharedStringCellText(ledgerDocument, sharedValues, "A27"))
      .toBe(sharedStringCellText(originalLedgerDocument, sharedValues, "A47"));
    expect(ledgerDocument.querySelector('c[r="A27"]')?.getAttribute("s"))
      .toBe(originalLedgerDocument.querySelector('c[r="A47"]')?.getAttribute("s"));
    const standardSubtotalLabel = sharedStringCellText(originalLedgerDocument, sharedValues, "B10");
    expect(outputSubtotalRows.map((row) => sharedStringCellText(ledgerDocument, sharedValues, `B${row}`)))
      .toEqual(outputSubtotalRows.map(() => standardSubtotalLabel));
    // 문구만 통일하고 각 항목 소계 셀의 기존 서식은 그대로 유지한다.
    expect(outputSubtotalRows.map((row) => ledgerDocument.querySelector(`c[r="B${row}"]`)?.getAttribute("s")))
      .toEqual(templateSubtotalRows.map((row) => originalLedgerDocument.querySelector(`c[r="B${row}"]`)?.getAttribute("s")));

    // 교통비 7건은 5~11행만 사용하고 12행에서 합산한다.
    expect(ledgerDocument.querySelector('c[r="D12"] f')?.textContent).toBe("SUM(D5:D11)");
    expect(ledgerDocument.querySelector('mergeCell[ref="A5:A12"]')).not.toBeNull();
    // 지출이 없는 항목은 빈 거래행 하나와 소계행을 둔다.
    for (const row of [13, 15, 17, 19, 23, 25]) {
      for (const column of ["B", "C", "D", "E", "F"]) {
        expect(ledgerDocument.querySelector(`c[r="${column}${row}"]`)?.children).toHaveLength(0);
      }
      expect(ledgerDocument.querySelector(`row[r="${row}"]`)?.getAttribute("ht")).toBe("16.5");
    }
    for (const [blankRow, subtotalRow] of [[13, 14], [15, 16], [17, 18], [19, 20], [23, 24], [25, 26]]) {
      expect(ledgerDocument.querySelector(`c[r="D${subtotalRow}"] f`)?.textContent).toBe(`SUM(D${blankRow}:D${blankRow})`);
      expect(ledgerDocument.querySelector(`c[r="D${subtotalRow}"] v`)?.textContent).toBe("0");
      expect(ledgerDocument.querySelector(`mergeCell[ref="A${blankRow}:A${subtotalRow}"]`)).not.toBeNull();
    }
    // 팀별사역비 1건은 거래행 21행과 소계행 22행으로 정확히 구성한다.
    expect(ledgerDocument.querySelector('c[r="D22"] f')?.textContent).toBe("SUM(D21:D21)");
    expect(ledgerDocument.querySelector('mergeCell[ref="A21:A22"]')).not.toBeNull();
    expect(ledgerDocument.querySelector('mergeCell[ref="F21:F23"]')).toBeNull();
    expect(Number(ledgerDocument.querySelector('row[r="21"]')?.getAttribute("ht"))).toBeGreaterThan(16.5);
    // 오른쪽 샘플은 50행까지 남아도 제출용 A:F는 각주 30행에서 끝난다.
    const leftReferences = [...ledgerDocument.querySelectorAll("sheetData c")]
      .map((cell) => cell.getAttribute("r") ?? "")
      .filter((reference) => /^[A-F]\d+$/.test(reference));
    expect(Math.max(...leftReferences.map((reference) => Number(reference.match(/\d+$/)?.[0])))).toBe(30);
    expect(ledgerDocument.querySelector('mergeCell[ref="H5:H10"]')).not.toBeNull();
    expect(ledgerDocument.querySelector("dimension")?.getAttribute("ref")).toBe("A1:N50");

    let sharedReferenceCount = 0;
    for (const worksheetFile of outputZip.file(/xl\/worksheets\/sheet\d+\.xml/)) {
      const worksheet = new DOMParser().parseFromString(
        await worksheetFile.async("string"),
        "application/xml",
      );
      for (const cell of worksheet.querySelectorAll('c[t="s"]')) {
        sharedReferenceCount += 1;
        const index = Number(cell.querySelector("v")?.textContent);
        expect(Number.isInteger(index)).toBe(true);
        expect(index).toBeGreaterThanOrEqual(0);
        expect(index).toBeLessThan(sharedValues.length);
      }
      expect(worksheet.querySelector('c[t="inlineStr"]')).toBeNull();
    }
    expect(Number(sharedStrings.documentElement.getAttribute("uniqueCount"))).toBe(sharedValues.length);
    expect(Number(sharedStrings.documentElement.getAttribute("count"))).toBe(sharedReferenceCount);

    const report = new DOMParser().parseFromString(await outputZip.file("xl/worksheets/sheet2.xml")!.async("string"), "application/xml");
    expect(report.querySelector('c[r="E25"] v')?.textContent).toBe("0");
    expect(report.querySelector('c[r="B6"]')?.children).toHaveLength(0);
    expect(sharedStringCellText(report, sharedValues, "C6")).toBe("그룹명 : ");

    const summary = new DOMParser().parseFromString(
      await outputZip.file("xl/worksheets/sheet1.xml")!.async("string"),
      "application/xml",
    );
    expect(summary.querySelector('c[r="G6"] f')?.getAttribute("t")).toBe("shared");
    expect(summary.querySelector('c[r="G6"] f')?.getAttribute("ref")).toBe("G6:G25");
    expect(summary.querySelector('c[r="G7"] f')?.getAttribute("si")).toBe("0");
    expect(summary.querySelector('c[r="D26"] f')?.getAttribute("ref")).toBe("D26:P26");
    expect(summary.querySelector('c[r="E26"] f')?.getAttribute("si")).toBe("3");

    const workbook = await outputZip.file("xl/workbook.xml")!.async("string");
    expect(workbook).toContain("'국내-금전출납부'!$A$1:$F$30");
    expect([...outputZip.file(/xl\/worksheets\/sheet\d+\.xml/)]).toHaveLength(6);

    const afterBytes = await readFile(templatePath);
    const afterHash = createHash("sha256").update(afterBytes).digest("hex");
    expect(afterHash).toBe(beforeHash);
  });

  it("모든 항목의 거래행을 영수증 건수와 맞추고 0건이면 빈 행 하나를 둔다", async () => {
    const originalBytes = await readFile(templatePath);
    vi.stubGlobal("fetch", async () => new Response(originalBytes));

    const project = createEmptyProject();
    const counts = [0, 1, 2, 3, 4, 5, 6, 7];
    let expenseIndex = 1;
    project.expenses = CATEGORY_DEFINITIONS.flatMap((definition, categoryIndex) =>
      Array.from({ length: counts[categoryIndex] }, (_, receiptIndex) => ({
        ...makeExpense(expenseIndex++),
        category: definition.id,
        date: `2026-07-${String(receiptIndex + 1).padStart(2, "0")}`,
        receiptNumber: receiptIndex + 1,
      })),
    );

    const outputZip = await JSZip.loadAsync(await createAccountingWorkbook(project));
    const ledger = new DOMParser().parseFromString(
      await outputZip.file("xl/worksheets/sheet3.xml")!.async("string"),
      "application/xml",
    );

    let cursor = 5;
    CATEGORY_DEFINITIONS.forEach((_, categoryIndex) => {
      const count = counts[categoryIndex];
      const start = cursor;
      const detailCount = Math.max(1, count);
      const total = start + detailCount;
      const totalCell = ledger.querySelector(`c[r="D${total}"]`);

      if (count === 0) {
        for (const column of ["B", "C", "D", "E", "F"]) {
          expect(ledger.querySelector(`c[r="${column}${start}"]`)?.children).toHaveLength(0);
        }
        expect(ledger.querySelector(`row[r="${start}"]`)?.getAttribute("ht")).toBe("16.5");
      }
      expect(totalCell?.querySelector("f")?.textContent).toBe(`SUM(D${start}:D${total - 1})`);
      expect(ledger.querySelector(`mergeCell[ref="A${start}:A${total}"]`)).not.toBeNull();
      expect(ledger.querySelector(`mergeCell[ref="B${total}:C${total}"]`)).not.toBeNull();
      cursor = total + 1;
    });

    const expectedFooterEnd = cursor + 3;
    const leftReferences = [...ledger.querySelectorAll("sheetData c")]
      .map((cell) => cell.getAttribute("r") ?? "")
      .filter((reference) => /^[A-F]\d+$/.test(reference));
    expect(Math.max(...leftReferences.map((reference) => Number(reference.match(/\d+$/)?.[0])))).toBe(expectedFooterEnd);

    const workbook = await outputZip.file("xl/workbook.xml")!.async("string");
    expect(workbook).toContain(`'국내-금전출납부'!$A$1:$F$${expectedFooterEnd}`);
  });

  it.each(["domestic", "overseas"] as const)(
    "금전출납부 A:F를 한 페이지 폭에 맞춰 인쇄하고 길어지면 세로로만 나눈다 (%s)",
    async (accountingRegion) => {
      const originalBytes = await readFile(templatePath);
      vi.stubGlobal("fetch", async () => new Response(originalBytes));

      const project = createEmptyProject();
      project.meta.accountingRegion = accountingRegion;
      project.expenses = [makeExpense(1)];

      const outputZip = await JSZip.loadAsync(await createAccountingWorkbook(project));
      const ledger = new DOMParser().parseFromString(
        await outputZip.file("xl/worksheets/sheet3.xml")!.async("string"),
        "application/xml",
      );
      const pageSetup = ledger.querySelector("pageSetup");

      expect(ledger.querySelector("sheetPr")?.lastElementChild?.localName).toBe("pageSetUpPr");
      expect(ledger.querySelector("sheetPr > pageSetUpPr")?.getAttribute("fitToPage")).toBe("1");
      expect(pageSetup?.getAttribute("fitToWidth")).toBe("1");
      expect(pageSetup?.getAttribute("fitToHeight")).toBe("0");
      expect(pageSetup?.hasAttribute("scale")).toBe(false);
      expect(pageSetup?.getAttribute("paperSize")).toBe("9");
      expect(pageSetup?.getAttribute("orientation")).toBe("portrait");
      expect(ledger.querySelector("colBreaks")).toBeNull();
    },
  );

  it("해외 회계 제목·시트명과 루피·엔의 소수 원화 환산액을 출력한다", async () => {
    const originalBytes = await readFile(templatePath);
    const beforeHash = createHash("sha256").update(originalBytes).digest("hex");
    vi.stubGlobal("fetch", async () => new Response(originalBytes));

    const project = createEmptyProject();
    project.meta.accountingRegion = "overseas";
    project.meta.community = "SNS CROSS";
    project.meta.teamName = "인도일본팀";
    project.exchangeRatesToKrw = { INR: 16.55, JPY: 9.12 };
    project.expenses = [
      { ...makeExpense(1), amount: 8_400.25, currency: "INR" },
      { ...makeExpense(2), amount: 100.5, currency: "JPY" },
      { ...makeExpense(3), amount: 10.75, currency: "KRW" },
    ];

    const outputBytes = await createAccountingWorkbook(project);
    const verificationDirectory = path.resolve(process.cwd(), "artifacts/verification");
    await mkdir(verificationDirectory, { recursive: true });
    await writeFile(path.join(verificationDirectory, "accounting-overseas-output.xlsx"), outputBytes);
    const outputZip = await JSZip.loadAsync(outputBytes);
    const workbook = await outputZip.file("xl/workbook.xml")!.async("string");
    expect(workbook).toContain('name="총괄표-해외"');
    expect(workbook).toContain('name="해외-회계보고서 "');
    expect(workbook).toContain('name="해외-금전출납부"');
    expect(workbook).toContain("'해외-금전출납부'!$A$1:$F$26");

    const sharedStrings = new DOMParser().parseFromString(
      await outputZip.file("xl/sharedStrings.xml")!.async("string"),
      "application/xml",
    );
    const sharedValues = sharedStringValues(sharedStrings);
    const summary = new DOMParser().parseFromString(
      await outputZip.file("xl/worksheets/sheet1.xml")!.async("string"),
      "application/xml",
    );
    const report = new DOMParser().parseFromString(
      await outputZip.file("xl/worksheets/sheet2.xml")!.async("string"),
      "application/xml",
    );
    const ledger = new DOMParser().parseFromString(
      await outputZip.file("xl/worksheets/sheet3.xml")!.async("string"),
      "application/xml",
    );
    const receiptTemplate = new DOMParser().parseFromString(
      await outputZip.file("xl/worksheets/sheet6.xml")!.async("string"),
      "application/xml",
    );
    expect(sharedStringCellText(summary, sharedValues, "A1")).toContain("회계보고 - 해외");
    expect(sharedStringCellText(report, sharedValues, "A1")).toContain("회계보고서 - 해외");
    expect(sharedStringCellText(ledger, sharedValues, "A1")).toContain("-해외 인도일본팀");
    expect(sharedStringCellText(receiptTemplate, sharedValues, "A1")).toContain("- 해외 인도일본팀 - 영수증철");
    expect(Number(ledger.querySelector('c[r="D5"] v')?.textContent)).toBe(139_024.1375);
    expect(Number(ledger.querySelector('c[r="D6"] v')?.textContent)).toBe(916.56);
    expect(Number(ledger.querySelector('c[r="D7"] v')?.textContent)).toBe(10.75);

    const styles = new DOMParser().parseFromString(
      await outputZip.file("xl/styles.xml")!.async("string"),
      "application/xml",
    );
    const decimalFormat = [...styles.querySelectorAll("numFmt")].find((item) => item.getAttribute("formatCode")?.includes("######"));
    const detailStyle = [...styles.querySelectorAll("cellXfs > xf")][Number(ledger.querySelector('c[r="D5"]')?.getAttribute("s"))];
    expect(decimalFormat).toBeDefined();
    expect(detailStyle?.getAttribute("numFmtId")).toBe(decimalFormat?.getAttribute("numFmtId"));
    expect(createHash("sha256").update(await readFile(templatePath)).digest("hex")).toBe(beforeHash);
  });

  it("세부내역과 비고의 실제 줄 수 중 큰 값으로 거래행 높이를 정한다", async () => {
    const originalBytes = await readFile(templatePath);
    vi.stubGlobal("fetch", async () => new Response(originalBytes));

    const project = createEmptyProject();
    project.expenses = [
      {
        ...makeExpense(1),
        content: "짧은 내용",
        note: "비고내용".repeat(30),
      },
      {
        ...makeExpense(2),
        content: "긴 세부내역",
        itemDetails: "세부내역".repeat(30),
        note: "",
      },
      {
        ...makeExpense(3),
        content: "짧은 내용",
        itemDetails: "",
        note: "짧은 비고",
      },
    ];

    const outputBytes = await createAccountingWorkbook(project);
    const verificationDirectory = path.resolve(process.cwd(), "artifacts/verification");
    await mkdir(verificationDirectory, { recursive: true });
    await writeFile(path.join(verificationDirectory, "accounting-row-height-output.xlsx"), outputBytes);
    const outputZip = await JSZip.loadAsync(outputBytes);
    const ledger = new DOMParser().parseFromString(
      await outputZip.file("xl/worksheets/sheet3.xml")!.async("string"),
      "application/xml",
    );

    const noteDrivenHeight = Number(ledger.querySelector('row[r="5"]')?.getAttribute("ht"));
    const contentDrivenHeight = Number(ledger.querySelector('row[r="6"]')?.getAttribute("ht"));
    const singleLineHeight = Number(ledger.querySelector('row[r="7"]')?.getAttribute("ht"));
    expect(noteDrivenHeight).toBeGreaterThan(contentDrivenHeight);
    expect(contentDrivenHeight).toBeGreaterThan(singleLineHeight);
    expect(noteDrivenHeight).toBeGreaterThanOrEqual(300);
    expect(contentDrivenHeight).toBeGreaterThanOrEqual(50);
    expect(singleLineHeight).toBe(16.5);
  });
});
