// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAccountingWorkbook } from "./excel-export";
import { createEmptyProject, type CategoryId, type Expense } from "../types";

const templatePath = path.resolve(process.cwd(), "resources/christmas-blessing-template.xlsx");
let templateBytes: Buffer;
const requested: string[] = [];

beforeEach(async () => {
  templateBytes = await readFile(templatePath);
  requested.length = 0;
  vi.stubGlobal("fetch", async (url: string) => { requested.push(String(url)); return new Response(new Uint8Array(templateBytes)); });
});
afterEach(() => vi.unstubAllGlobals());

const expense = (id: string, category: CategoryId, amount: number, overrides: Partial<Expense> = {}): Expense => ({
  id, createdOrder: Number(id), category, date: "2026-12-24", content: `지출 ${id}`, amount, note: "",
  receiptMode: "offline-original", originalConfirmed: true, attachments: [], itemDetails: "", isFuel: false,
  paymentSource: "team", settlementTargetAmount: 0, settledAmount: 0, settlementStatus: "not-applicable", ...overrides,
});

async function openWorkbook(bytes: Uint8Array | Buffer) {
  const zip = await JSZip.loadAsync(bytes);
  const xml = async (name: string) => new DOMParser().parseFromString(await zip.file(name)!.async("string"), "application/xml");
  const shared = [...(await xml("xl/sharedStrings.xml")).querySelectorAll("si")]
    .map((item) => [...item.querySelectorAll("t")].map((node) => node.textContent ?? "").join(""));
  const sheets = await Promise.all([1, 2, 3, 4].map((index) => xml(`xl/worksheets/sheet${index}.xml`)));
  const cell = (sheet: number, reference: string) => sheets[sheet - 1].querySelector(`c[r="${reference}"]`);
  const text = (sheet: number, reference: string) => {
    const target = cell(sheet, reference);
    const value = target?.querySelector("v")?.textContent;
    return value == null ? "" : target!.getAttribute("t") === "s" ? shared[Number(value)] : value;
  };
  const merges = (sheet: number) => [...sheets[sheet - 1].querySelectorAll("mergeCell")].map((node) => node.getAttribute("ref"));
  return { zip, sheets, cell, text, merges, workbook: await xml("xl/workbook.xml") };
}

const sampleProject = () => {
  const project = createEmptyProject("christmas-blessing-2026");
  Object.assign(project.meta, {
    community: "샘플", groupName: "사랑", teamName: "포천팀", destination: "포천 샘플교회", headcount: 10,
    startDate: "2026-12-24", endDate: "2026-12-25", ministryContent: "성탄예배, 새벽송",
    leaderName: "팀장이름", leaderPhone: "010-0000-0001", accountantName: "회계이름", accountantPhone: "010-0000-0002", pastorName: "담당 목사",
  });
  project.duesPerPerson = 100_000;
  project.incomes = [{ id: "support", type: "teamSupport", amount: 300_000, receivedAt: "", memo: "" }];
  project.expenses = [
    expense("1", "transport", 100_000), expense("2", "transport", 50_000), expense("3", "meals", 200_000, { mealHeadcount: 10 }),
    expense("4", "ministry", 80_000), expense("5", "gifts", 400_000), expense("6", "gifts", 100_000), expense("7", "gifts", 20_000),
    expense("8", "offering", 300_000), expense("9", "misc", 50_000),
  ];
  return project;
};

it("크리스마스 양식의 총괄표·회계보고서·영수증철 칸을 채운다", async () => {
  const before = createHash("sha256").update(templateBytes).digest("hex");
  const output = await createAccountingWorkbook(sampleProject());
  const directory = path.resolve(process.cwd(), "artifacts/verification");
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "accounting-christmas-output.xlsx"), output);
  expect(requested).toHaveLength(1);
  expect(requested[0]).toContain("christmas-blessing-template.xlsx");

  const book = await openWorkbook(output);
  expect([...book.workbook.querySelectorAll("sheet")].map((sheet) => sheet.getAttribute("name")))
    .toEqual(["표지_총괄표", "회계보고서_포천팀", "금전출납부_포천팀", "영수증철", "헌금 영수증 샘플", "영수증 샘플"]);
  expect(book.text(1, "A1")).toBe("[샘플]공동체  2026 크리스마스 블레싱 회계보고");
  expect(["B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P"].map((column) => book.text(1, `${column}5`)))
    .toEqual(["포천 샘플교회", "10", "1000000", "300000", "0", "1300000", "150000", "0", "200000", "80000", "520000", "300000", "50000", "1300000", "0"]);
  expect(book.text(1, "O30")).toBe("1300000");

  expect(["A1", "D3", "E3", "A5", "A6", "A7", "A8", "A9", "A10", "C10", "A11", "C11"].map((reference) => book.text(2, reference))).toEqual([
    "2026 (샘플) 크리스마스블레싱 회계보고서", "회계이름", "담당 목사", "▶ 공동체/부서 : 샘플 / 사랑 그룹", "▶ 지역/교회명 : 포천 샘플교회",
    "▶ 기     간 : 12월 24일~25일", "▶ 사역내용 : 성탄예배, 새벽송", "▶ 참여인원 :  10명",
    "   - 팀  장 : 팀장이름", "010-0000-0001", "   - 회  계 : 회계이름", "010-0000-0002",
  ]);
  expect(["E15", "E16", "E17", "E18", "E19", "E20", "E21"].map((reference) => book.text(2, reference)))
    .toEqual(["150000", "0", "200000", "80000", "520000", "300000", "50000"]);
  expect(book.cell(2, "E23")!.querySelector("f")!.textContent).toBe("MAX(B16-E18-E19,0)");
  expect(book.text(2, "E23")).toBe("0");
  expect(book.text(4, "A1")).toBe("샘플 공동체 포천팀 - 영수증 철");
  expect(createHash("sha256").update(await readFile(templatePath)).digest("hex")).toBe(before);
});

it("금전출납부는 7개 항목을 실제 건수만큼 만들고 오른쪽 예시와 서식을 보존한다", async () => {
  const book = await openWorkbook(await createAccountingWorkbook(sampleProject()));
  const original = await openWorkbook(templateBytes);
  expect(book.text(3, "A1")).toBe("▶ 금전출납부( 샘플 공동체 포천팀)");
  // 항목 시작 행: 교통비 4(2건), 숙박비 7(빈 행), 식대 9, 사역비 11, 선물 13(3건), 헌금 17, 잡비 19
  expect([4, 7, 9, 11, 13, 17, 19].map((row) => book.text(3, `A${row}`))).toEqual([4, 12, 15, 23, 31, 46, 48].map((row) => original.text(3, `A${row}`)));
  expect([book.text(3, "B4"), book.text(3, "C4"), book.text(3, "D4"), book.text(3, "E5")]).toEqual(["46380", "[교통비] 지출 1", "100000", "2"]);
  // 날짜 칸이 좁아 빈 양식의 "12월 24일"은 잘린다. 작성 예시의 "12/24" 서식을 모든 거래에 쓴다.
  for (const row of [4, 5, 9, 11, 13, 17, 19]) expect(book.cell(3, `B${row}`)!.getAttribute("s")).toBe(original.cell(3, "H4")!.getAttribute("s"));
  expect(book.text(3, "C9")).toBe("[식대간식비] 지출 3_총 10명");
  expect(book.cell(3, "D16")!.querySelector("f")!.textContent).toBe("SUM(D13:D15)");
  expect(book.cell(3, "C21")!.querySelector("f")!.textContent).toBe("D6+D8+D10+D12+D16+D18+D20");
  expect(book.text(3, "C21")).toBe("1300000");
  expect(book.text(3, "A21")).toBe(original.text(3, "A57"));
  expect(book.text(3, "F13")).toBe("팀별사역지원금\n300,000원\n+\n팀비\n220,000원");
  expect(book.merges(3)).toEqual(expect.arrayContaining(["F13:F15", "A13:A16", "A21:B21", "C21:D21", "A23:D23", "G4:G11", "L31:L44"]));
  for (let row = 3; row <= 57; row += 1) for (const column of ["G", "H", "I", "J", "K", "L"]) {
    expect(book.text(3, `${column}${row}`)).toBe(original.text(3, `${column}${row}`));
    expect(book.cell(3, `${column}${row}`)?.getAttribute("s")).toBe(original.cell(3, `${column}${row}`)?.getAttribute("s"));
  }
  const noteHeight = [13, 14, 15].reduce((sum, row) => sum + Number(book.sheets[2].querySelector(`row[r="${row}"]`)!.getAttribute("ht")), 0);
  expect(noteHeight).toBeGreaterThanOrEqual(16.5 * 5);
});

it("A:F를 한 쪽 폭에 맞추고 총괄표와 회계보고서를 잘림이나 빈 쪽 없이 인쇄한다", async () => {
  const book = await openWorkbook(await createAccountingWorkbook(sampleProject()));
  const areas = Object.fromEntries([...book.workbook.querySelectorAll("definedName")].map((node) => [node.getAttribute("localSheetId"), node.textContent]));
  expect(areas).toEqual({ 0: "'표지_총괄표'!$A$1:$P$30", 1: "'회계보고서_포천팀'!$A$1:$E$23", 2: "'금전출납부_포천팀'!$A$1:$F$21", 3: "영수증철!$A$1:$H$47" });
  expect(book.sheets[2].documentElement.firstElementChild!.localName).toBe("sheetPr");
  expect(book.sheets[2].querySelector("sheetPr > pageSetUpPr")!.getAttribute("fitToPage")).toBe("1");
  const setup = book.sheets[2].querySelector("pageSetup")!;
  expect([setup.getAttribute("fitToWidth"), setup.getAttribute("fitToHeight"), setup.hasAttribute("scale")]).toEqual(["1", "0", false]);
});

it("비어 있는 프로젝트와 시트 이름에 쓸 수 없는 팀 이름도 저장한다", async () => {
  const empty = await openWorkbook(await createAccountingWorkbook(createEmptyProject("christmas-blessing-2026")));
  expect([...empty.workbook.querySelectorAll("sheet")][1].getAttribute("name")).toBe("회계보고서_○○");
  expect(empty.text(2, "A7")).toBe("▶ 기     간 : ");
  const project = sampleProject();
  project.meta.teamName = "포천/의정부: [연합]'팀' 아주아주아주아주아주아주아주 긴 이름의 팀";
  const book = await openWorkbook(await createAccountingWorkbook(project));
  const name = [...book.workbook.querySelectorAll("sheet")][2].getAttribute("name")!;
  expect(name.length).toBeLessThanOrEqual(31);
  expect(name).not.toMatch(/[\\/?*[\]:']/);
});
