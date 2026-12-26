import JSZip from "jszip";
import christmasTemplateUrl from "../../resources/christmas-blessing-template.xlsx?url";
import summerTemplateUrl from "../../resources/accounting-template.xlsx?url";
import { CATEGORY_DEFINITIONS, getCategory, type CategoryId, type EventType, type Expense, type ProjectData } from "../types";
import { applyDerivedState, isAutoTeamMinistryNote, reconciliationSummary } from "./accounting";
import { accountingRegionLabel, projectExpenseAmountKrw } from "./currency";
import { eventCategories, projectEventType, supportNoteCategory } from "./event-type";
import { receiptBookTitle } from "./receipt-book";

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

interface LedgerLayout {
  /** 제목·머리글 아래에서 거래가 시작되는 행 */
  firstRow: number;
  ranges: ReadonlyArray<{ id: CategoryId; start: number; total: number }>;
  grandTotalRow: number;
  /** 총지출액 아래 각주 행과 병합할 마지막 열 */
  footers: ReadonlyArray<{ row: number; mergeTo: string }>;
  /** 총지출액과 첫 각주 사이의 행 수 */
  footerOffset: number;
  grandTotalHeight: number;
  /** 오른쪽 작성 예시까지 포함한 시트의 마지막 열 */
  lastColumn: string;
  /** 각주 행이 비어 있어 인쇄 영역에서 뺄지 여부 */
  blankFooters: boolean;
  /** 날짜를 Excel 날짜 값으로 적을 때 서식을 가져올 셀. 없으면 "7월 23일" 같은 글자로 적는다. */
  dateStyle?: { row: number; column: string };
  /** 지원금·회비 비고의 서식을 가져올 셀 */
  autoNoteStyle: { row: number; column: string };
}

interface WorkbookLayout {
  templateUrl: string;
  ledger: LedgerLayout;
  /** 원본 양식의 인쇄 영역이 잘리거나 빈 쪽을 만들 때 시트 순서대로 바꿀 범위 */
  printAreas: Readonly<Record<number, string>>;
  /** 총괄표·회계보고서·금전출납부 순서의 시트 이름 */
  sheetNames: (project: ProjectData) => string[];
  receiptSheet: number;
  /** 영수증철 시트의 제목을 채울 때만 문자열을 돌려줍니다. */
  receiptTitle: (project: ProjectData) => string | null;
}

/** Excel 시트 이름에 쓸 수 없는 문자를 빼고 31자 제한에 맞춥니다. */
const teamSheetName = (prefix: string, project: ProjectData) => {
  const team = project.meta.teamName.replace(/[\\/?*[\]:']/g, " ").trim() || "○○";
  return `${prefix}_${team}`.slice(0, 31).trim();
};

const WORKBOOK_LAYOUTS: Record<EventType, WorkbookLayout> = {
  "summer-outreach-2026": {
    templateUrl: summerTemplateUrl,
    ledger: {
      firstRow: 5,
      ranges: [
        { id: "transport", start: 5, total: 10 },
        { id: "lodging", start: 11, total: 14 },
        { id: "meals", start: 15, total: 23 },
        { id: "ministry", start: 24, total: 28 },
        { id: "gifts", start: 29, total: 33 },
        { id: "teamMinistry", start: 34, total: 39 },
        { id: "offering", start: 40, total: 41 },
        { id: "misc", start: 42, total: 46 },
      ],
      grandTotalRow: 47,
      grandTotalHeight: 16.5,
      footers: [{ row: 49, mergeTo: "C" }, { row: 50, mergeTo: "D" }],
      footerOffset: 2,
      blankFooters: false,
      lastColumn: "N",
      autoNoteStyle: { row: 34, column: "M" },
    },
    printAreas: {},
    sheetNames: (project) => {
      const regionLabel = accountingRegionLabel(project);
      return [`총괄표-${regionLabel}`, `${regionLabel}-회계보고서 `, `${regionLabel}-금전출납부`];
    },
    receiptSheet: 6,
    receiptTitle: (project) => accountingRegionLabel(project) === "해외" ? receiptBookTitle(project) : null,
  },
  "christmas-blessing-2026": {
    templateUrl: christmasTemplateUrl,
    ledger: {
      firstRow: 4,
      ranges: [
        { id: "transport", start: 4, total: 11 },
        { id: "lodging", start: 12, total: 14 },
        { id: "meals", start: 15, total: 22 },
        { id: "ministry", start: 23, total: 30 },
        { id: "gifts", start: 31, total: 45 },
        { id: "offering", start: 46, total: 47 },
        { id: "misc", start: 48, total: 56 },
      ],
      grandTotalRow: 57,
      grandTotalHeight: 28.5,
      footers: [{ row: 59, mergeTo: "D" }],
      footerOffset: 2,
      blankFooters: true,
      // 빈 양식의 "12월 24일" 서식은 날짜 칸보다 넓어 잘린다. 작성 예시의 "12/24" 서식을 쓴다.
      dateStyle: { row: 4, column: "H" },
      lastColumn: "L",
      autoNoteStyle: { row: 31, column: "F" },
    },
    // 총괄표 원본은 G열까지만 인쇄되어 지출부가 빠지고, 회계보고서 원본은 37행까지라 빈 쪽이 하나 더 나온다.
    printAreas: { 0: "$A$1:$P$30", 1: "$A$1:$E$23" },
    sheetNames: (project) => ["표지_총괄표", teamSheetName("회계보고서", project), teamSheetName("금전출납부", project)],
    receiptSheet: 4,
    receiptTitle: receiptBookTitle,
  },
};

type XmlDocument = Document;

const parseXml = (value: string) => {
  const document = new DOMParser().parseFromString(value, "application/xml");
  const error = document.querySelector("parsererror");
  if (error) throw new Error(`엑셀 XML을 읽지 못했습니다: ${error.textContent}`);
  return document;
};

const serializeXml = (document: XmlDocument) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${new XMLSerializer()
    .serializeToString(document.documentElement)
    .replace(/^<\?xml[^>]*>/, "")}`;

const columnNumber = (reference: string) => {
  const letters = reference.match(/^[A-Z]+/)?.[0] ?? "A";
  return [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);
};

const rowNumber = (reference: string) => Number(reference.match(/\d+$/)?.[0] ?? 0);

const all = <T extends Element>(parent: ParentNode, selector: string) =>
  [...parent.querySelectorAll(selector)] as T[];

const cellAt = (document: XmlDocument, row: number, column: string) =>
  document.querySelector(`c[r="${column}${row}"]`) as Element | null;

const cloneCell = (
  document: XmlDocument,
  source: Element | null,
  column: string,
  row: number,
) => {
  const cell = source ? (source.cloneNode(true) as Element) : document.createElementNS(NS, "c");
  cell.setAttribute("r", `${column}${row}`);
  while (cell.firstChild) cell.removeChild(cell.firstChild);
  cell.removeAttribute("t");
  return cell;
};

const cloneRawCell = (source: Element, column: string, row: number) => {
  const cell = source.cloneNode(true) as Element;
  cell.setAttribute("r", `${column}${row}`);
  return cell;
};

const copyRawCellContent = (target: Element, source: Element) => {
  while (target.firstChild) target.removeChild(target.firstChild);
  const type = source.getAttribute("t");
  if (type) target.setAttribute("t", type);
  else target.removeAttribute("t");
  for (const child of [...source.children]) target.appendChild(child.cloneNode(true));
  return target;
};

const setText = (document: XmlDocument, cell: Element, value: string) => {
  while (cell.firstChild) cell.removeChild(cell.firstChild);
  cell.setAttribute("t", "inlineStr");
  const inline = document.createElementNS(NS, "is");
  const text = document.createElementNS(NS, "t");
  if (/^\s|\s$/.test(value)) text.setAttribute("xml:space", "preserve");
  text.textContent = value;
  inline.appendChild(text);
  cell.appendChild(inline);
};

/**
 * Excel for macOS repairs inline strings added to this Microsoft-authored
 * template. Move every generated text value into the workbook's existing
 * shared-string table before the package is written.
 */
const moveInlineStringsToSharedStrings = (
  sharedStringsDocument: XmlDocument,
  worksheetDocuments: XmlDocument[],
) => {
  const sharedStrings = sharedStringsDocument.documentElement;
  let nextIndex = all<Element>(sharedStrings, ":scope > si").length;

  for (const worksheet of worksheetDocuments) {
    for (const cell of all<Element>(worksheet, 'c[t="inlineStr"]')) {
      const value = all<Element>(cell, "is t")
        .map((node) => node.textContent ?? "")
        .join("");
      const item = sharedStringsDocument.createElementNS(NS, "si");
      const text = sharedStringsDocument.createElementNS(NS, "t");
      if (/^\s|\s$/.test(value)) text.setAttribute("xml:space", "preserve");
      text.textContent = value;
      item.appendChild(text);
      sharedStrings.appendChild(item);

      while (cell.firstChild) cell.removeChild(cell.firstChild);
      cell.setAttribute("t", "s");
      const reference = worksheet.createElementNS(NS, "v");
      reference.textContent = String(nextIndex);
      cell.appendChild(reference);
      nextIndex += 1;
    }
  }

  sharedStrings.setAttribute("uniqueCount", String(nextIndex));
};

const countSharedStringReferences = (document: XmlDocument) =>
  all<Element>(document, 'c[t="s"]').length;

const setNumber = (document: XmlDocument, cell: Element, value: number) => {
  while (cell.firstChild) cell.removeChild(cell.firstChild);
  cell.removeAttribute("t");
  const node = document.createElementNS(NS, "v");
  node.textContent = Number.isFinite(value) ? String(value) : "0";
  cell.appendChild(node);
};

const setFormula = (document: XmlDocument, cell: Element, formula: string, cached = 0) => {
  const existingFormula = cell.querySelector(":scope > f") as Element | null;
  const sharedFormula = existingFormula?.getAttribute("t") === "shared"
    ? (existingFormula.cloneNode(true) as Element)
    : null;
  while (cell.firstChild) cell.removeChild(cell.firstChild);
  cell.removeAttribute("t");
  const formulaNode = sharedFormula ?? document.createElementNS(NS, "f");
  if (!sharedFormula || formulaNode.textContent?.trim()) formulaNode.textContent = formula;
  const valueNode = document.createElementNS(NS, "v");
  valueNode.textContent = String(cached);
  cell.append(formulaNode, valueNode);
};

/** Excel 날짜 값(1899-12-30부터 센 날수) */
const excelDateSerial = (date: string) => {
  const [year, month, day] = date.split("-").map(Number);
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86_400_000);
};

const formatLedgerDate = (date: string) => {
  if (!date) return "";
  const [, month, day] = date.split("-");
  return `${month}월 ${day}일`;
};

const expenseContent = (expense: Expense) => {
  const category = getCategory(expense.category).label;
  const content = expense.content.trim().replace(/^\[[^\]]+\]\s*/, "");
  const taggedContent = `[${category}] ${content}`;
  const details = expense.itemDetails.trim();
  const completeContent = details ? `${taggedContent}_${details}` : taggedContent;
  if (expense.category === "meals" && expense.mealHeadcount) {
    return `${completeContent}_총 ${expense.mealHeadcount}명`;
  }
  return completeContent;
};

const excelCharacterWidth = (character: string) => {
  if (/\p{Mark}/u.test(character)) return 0;
  if (character === "\t") return 4;
  if (character === " ") return 0.5;
  // 맑은 고딕에서 한글·한자·일본어·전각문자·이모지는 숫자/영문보다 넓다.
  if (/[ᄀ-ᇿ⺀-꓏가-힯豈-﫿︐-﹯＀-｠￠-￦]|\p{Extended_Pictographic}/u.test(character)) {
    return 1.5;
  }
  return 1;
};

const wrappedLineCount = (value: string, excelColumnWidth: number) => {
  // 셀 안쪽 여백과 단어 단위 줄바꿈 오차를 감안해 실제 열 너비의 90%만 사용한다.
  const availableWidth = Math.max(1, (excelColumnWidth - 1.5) * 0.9);
  return value.split("\n").reduce((lineCount, explicitLine) => {
    if (!explicitLine) return lineCount + 1;
    let wrappedLines = 1;
    let currentWidth = 0;
    for (const character of explicitLine) {
      const characterWidth = excelCharacterWidth(character);
      if (currentWidth > 0 && currentWidth + characterWidth > availableWidth) {
        wrappedLines += 1;
        currentWidth = characterWidth;
      } else {
        currentWidth += characterWidth;
      }
    }
    return lineCount + wrappedLines;
  }, 0);
};

const ledgerRowHeight = (
  expense: Expense,
  contentColumnWidth: number,
  noteColumnWidth: number,
  note = expense.note,
) => {
  const contentLines = wrappedLineCount(expenseContent(expense), contentColumnWidth);
  const noteLines = note ? wrappedLineCount(note, noteColumnWidth) : 1;
  const requiredLines = Math.max(1, contentLines, noteLines);
  return Math.min(409.5, requiredLines === 1 ? 16.5 : requiredLines * 16.5 + 2);
};

const formatKoreanDate = (date: string) => {
  if (!date) return "";
  const [year, month, day] = date.split("-").map(Number);
  return `${year}년 ${month}월 ${day}일`;
};

/** 공식 예시의 "12월 24일~25일"처럼 반복되는 월을 줄입니다. */
const formatEventPeriod = (startDate: string, endDate: string) => {
  const [start, end] = [startDate, endDate].map((date) => date ? date.split("-").map(Number) : null);
  const label = (date: number[]) => `${date[1]}월 ${date[2]}일`;
  if (!start || !end) return start ? label(start) : end ? label(end) : "";
  if (startDate === endDate) return label(start);
  return start[1] === end[1] && start[0] === end[0] ? `${label(start)}~${end[2]}일` : `${label(start)}~${label(end)}`;
};

const updateTextCell = (document: XmlDocument, reference: string, value: string) => {
  const cell = document.querySelector(`c[r="${reference}"]`) as Element | null;
  if (!cell) throw new Error(`공식 템플릿 셀 ${reference}을 찾지 못했습니다.`);
  setText(document, cell, value);
};

const clearCellContent = (document: XmlDocument, reference: string) => {
  const cell = document.querySelector(`c[r="${reference}"]`) as Element | null;
  if (!cell) throw new Error(`공식 템플릿 셀 ${reference}을 찾지 못했습니다.`);
  while (cell.firstChild) cell.removeChild(cell.firstChild);
  cell.removeAttribute("t");
};

const updateNumberCell = (document: XmlDocument, reference: string, value: number) => {
  const cell = document.querySelector(`c[r="${reference}"]`) as Element | null;
  if (!cell) throw new Error(`공식 템플릿 셀 ${reference}을 찾지 못했습니다.`);
  setNumber(document, cell, value);
};

const updateFormulaCell = (
  document: XmlDocument,
  reference: string,
  formula: string,
  cached: number,
) => {
  const cell = document.querySelector(`c[r="${reference}"]`) as Element | null;
  if (!cell) throw new Error(`공식 템플릿 셀 ${reference}을 찾지 못했습니다.`);
  setFormula(document, cell, formula, cached);
};

function updateAccountingReport(document: XmlDocument, project: ProjectData) {
  const regionLabel = accountingRegionLabel(project);
  const income = {
    dues: project.incomes.filter((item) => item.type === "dues").reduce((sum, item) => sum + item.amount, 0),
    teamSupport: project.incomes.filter((item) => item.type === "teamSupport").reduce((sum, item) => sum + item.amount, 0),
    flowing: project.incomes.filter((item) => item.type === "flowing").reduce((sum, item) => sum + item.amount, 0),
  };
  const categoryTotals = Object.fromEntries(
    CATEGORY_DEFINITIONS.map((definition) => [
      definition.id,
      project.expenses
        .filter((expense) => expense.category === definition.id)
        .reduce((sum, expense) => sum + projectExpenseAmountKrw(project, expense), 0),
    ]),
  ) as Record<(typeof CATEGORY_DEFINITIONS)[number]["id"], number>;
  const totalIncome = income.dues + income.teamSupport + income.flowing;
  const totalExpense = Object.values(categoryTotals).reduce((sum, value) => sum + value, 0);
  const { returnAmount } = reconciliationSummary(project);

  updateTextCell(document, "A1", `2026년 여름 아웃리치 회계보고서 - ${regionLabel}`);
  updateTextCell(document, "D4", `이름 : ${project.meta.accountantName}`);
  updateTextCell(document, "E4", `이름 : ${project.meta.pastorName}`);
  updateTextCell(document, "A6", ` ▶ 공동체 : ${project.meta.community}`);
  clearCellContent(document, "B6");
  updateTextCell(document, "C6", `그룹명 : ${project.meta.groupName}`);
  updateTextCell(document, "A7", ` ▶ 사역지(지역/교회명or지역/단체명) : ${project.meta.destination}`);
  updateTextCell(
    document,
    "A8",
    ` ▶ 기  간 : ${formatKoreanDate(project.meta.startDate)}~${formatKoreanDate(project.meta.endDate)}`,
  );
  updateTextCell(document, "A9", ` ▶ 총인원 : ${project.meta.headcount}명`);
  updateTextCell(
    document,
    "A10",
    `     - 팀 장 : ${project.meta.leaderName} (연락처 : ${project.meta.leaderPhone})`,
  );
  updateTextCell(
    document,
    "A11",
    `     - 회 계 : ${project.meta.accountantName} (연락처 : ${project.meta.accountantPhone})`,
  );
  updateTextCell(document, "A12", ` ▶  제   출   일 : ${formatKoreanDate(project.meta.submissionDate)}`);

  updateNumberCell(document, "B16", income.dues);
  updateNumberCell(document, "B17", income.teamSupport);
  updateNumberCell(document, "B18", income.flowing);
  CATEGORY_DEFINITIONS.forEach((definition, index) =>
    updateNumberCell(document, `E${16 + index}`, categoryTotals[definition.id]),
  );
  updateFormulaCell(document, "B24", "SUM(B16:C19)", totalIncome);
  updateFormulaCell(document, "E24", "SUM(E16:E23)", totalExpense);
  updateNumberCell(document, "E25", returnAmount);
}

function updateCommunitySummary(document: XmlDocument, project: ProjectData) {
  const incomeByType = (type: ProjectData["incomes"][number]["type"]) =>
    project.incomes.filter((item) => item.type === type).reduce((sum, item) => sum + item.amount, 0);
  const categoryTotals = CATEGORY_DEFINITIONS.map((definition) =>
    project.expenses
      .filter((expense) => expense.category === definition.id)
      .reduce((sum, expense) => sum + projectExpenseAmountKrw(project, expense), 0),
  );
  const incomeValues = [incomeByType("dues"), incomeByType("teamSupport"), incomeByType("flowing")];
  const totalIncome = incomeValues.reduce((sum, value) => sum + value, 0);
  const totalExpense = categoryTotals.reduce((sum, value) => sum + value, 0);

  updateTextCell(
    document,
    "A1",
    `[${project.meta.community || "○○○"} 공동체 ] 2026년 여름 아웃리치 회계보고 - ${accountingRegionLabel(project)}`,
  );
  updateTextCell(document, "B6", project.meta.destination || project.meta.teamName);
  updateNumberCell(document, "C6", project.meta.headcount);
  ["D6", "E6", "F6"].forEach((reference, index) =>
    updateNumberCell(document, reference, incomeValues[index]),
  );
  updateFormulaCell(document, "G6", "SUM(D6:F6)", totalIncome);
  ["H6", "I6", "J6", "K6", "L6", "M6", "N6", "O6"].forEach((reference, index) =>
    updateNumberCell(document, reference, categoryTotals[index]),
  );
  updateFormulaCell(document, "P6", "SUM(H6:O6)", totalExpense);

  ["D26", "E26", "F26"].forEach((reference, index) =>
    updateFormulaCell(document, reference, `SUM(${reference[0]}6:${reference[0]}25)`, incomeValues[index]),
  );
  updateFormulaCell(document, "G26", "SUM(G6:G25)", totalIncome);
  ["H26", "I26", "J26", "K26", "L26", "M26", "N26", "O26"].forEach((reference, index) =>
    updateFormulaCell(
      document,
      reference,
      `SUM(${reference[0]}6:${reference[0]}25)`,
      categoryTotals[index],
    ),
  );
  updateFormulaCell(document, "P26", "SUM(P6:P25)", totalExpense);
}

const incomeByType = (project: ProjectData, type: ProjectData["incomes"][number]["type"]) =>
  project.incomes.filter((item) => item.type === type).reduce((sum, item) => sum + item.amount, 0);

const eventCategoryTotals = (project: ProjectData) =>
  eventCategories(projectEventType(project)).map((definition) =>
    project.expenses
      .filter((expense) => expense.category === definition.id)
      .reduce((sum, expense) => sum + projectExpenseAmountKrw(project, expense), 0),
  );

function updateChristmasReport(document: XmlDocument, project: ProjectData) {
  const { meta } = project;
  const group = meta.groupName && !meta.groupName.endsWith("그룹") ? `${meta.groupName} 그룹` : meta.groupName;
  updateTextCell(document, "A1", `2026 (${meta.community || "        "}) 크리스마스블레싱 회계보고서`);
  updateTextCell(document, "D3", meta.accountantName);
  updateTextCell(document, "E3", meta.pastorName);
  updateTextCell(document, "A5", `▶ 공동체/부서 : ${[meta.community, group].filter(Boolean).join(" / ")}`);
  updateTextCell(document, "A6", `▶ 지역/교회명 : ${meta.destination}`);
  updateTextCell(document, "A7", `▶ 기     간 : ${formatEventPeriod(meta.startDate, meta.endDate)}`);
  updateTextCell(document, "A8", `▶ 사역내용 : ${meta.ministryContent ?? ""}`);
  updateTextCell(document, "A9", `▶ 참여인원 :  ${meta.headcount}명`);
  updateTextCell(document, "A10", `   - 팀  장 : ${meta.leaderName}`);
  updateTextCell(document, "C10", meta.leaderPhone);
  updateTextCell(document, "A11", `   - 회  계 : ${meta.accountantName}`);
  updateTextCell(document, "C11", meta.accountantPhone);

  const incomes = (["dues", "teamSupport", "flowing"] as const).map((type) => incomeByType(project, type));
  const categoryTotals = eventCategoryTotals(project);
  incomes.forEach((amount, index) => updateNumberCell(document, `B${15 + index}`, amount));
  categoryTotals.forEach((amount, index) => updateNumberCell(document, `E${15 + index}`, amount));
  updateFormulaCell(document, "B22", "B15+B16+B17", incomes.reduce((sum, amount) => sum + amount, 0));
  updateFormulaCell(document, "E22", "SUM(E15:E21)", categoryTotals.reduce((sum, amount) => sum + amount, 0));
  // 빈 양식의 수식은 선물구입비만 빼지만, 같은 시트의 안내와 예시(J64)는 사역비와 선물구입비를 함께 뺀다.
  // 지원금을 넘겨 쓴 팀은 환입액이 음수가 되지 않도록 0원으로 둔다.
  updateFormulaCell(document, "E23", "MAX(B16-E18-E19,0)", reconciliationSummary(project).returnAmount);
}

function updateChristmasSummary(document: XmlDocument, project: ProjectData) {
  const { meta } = project;
  const incomes = (["dues", "teamSupport", "flowing"] as const).map((type) => incomeByType(project, type));
  const categoryTotals = eventCategoryTotals(project);
  const totalIncome = incomes.reduce((sum, amount) => sum + amount, 0);
  const totalExpense = categoryTotals.reduce((sum, amount) => sum + amount, 0);
  updateTextCell(document, "A1", `[${meta.community || "       "}]공동체  2026 크리스마스 블레싱 회계보고`);
  updateTextCell(document, "B5", meta.destination || meta.teamName);

  const columns = ["C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P"];
  const formulas: Record<string, string> = { G: "SUM(D5:F5)", O: "SUM(H5:N5)", P: "G5-O5" };
  const values = [meta.headcount, ...incomes, totalIncome, ...categoryTotals, totalExpense, totalIncome - totalExpense];
  columns.forEach((column, index) => {
    if (formulas[column]) updateFormulaCell(document, `${column}5`, formulas[column], values[index]);
    else updateNumberCell(document, `${column}5`, values[index]);
    updateFormulaCell(document, `${column}30`, `SUM(${column}5:${column}29)`, values[index]);
  });
}

const ensureRow = (document: XmlDocument, sheetData: Element, rowIndex: number) => {
  const existing = sheetData.querySelector(`row[r="${rowIndex}"]`) as Element | null;
  if (existing) return existing;
  const row = document.createElementNS(NS, "row");
  row.setAttribute("r", String(rowIndex));
  row.setAttribute("spans", "1:13");
  row.setAttribute("ht", "16.5");
  row.setAttribute("customHeight", "1");
  const next = all<Element>(sheetData, ":scope > row").find(
    (candidate) => Number(candidate.getAttribute("r")) > rowIndex,
  );
  sheetData.insertBefore(row, next ?? null);
  return row;
};

const setRowHeight = (row: Element, height: number) => {
  row.setAttribute("ht", String(height));
  row.setAttribute("customHeight", "1");
};

const appendCellOrdered = (row: Element, cell: Element) => {
  const number = columnNumber(cell.getAttribute("r") ?? "A1");
  const next = all<Element>(row, ":scope > c").find(
    (candidate) => columnNumber(candidate.getAttribute("r") ?? "A1") > number,
  );
  row.insertBefore(cell, next ?? null);
};

const rangeInfo = (range: string) => {
  const [start, end = start] = range.split(":");
  return {
    startColumn: columnNumber(start),
    endColumn: columnNumber(end),
    startRow: rowNumber(start),
    endRow: rowNumber(end),
  };
};

const worksheetColumnWidth = (document: XmlDocument, column: number, fallback: number) => {
  const definition = all<Element>(document, "cols col").find((candidate) => {
    const min = Number(candidate.getAttribute("min"));
    const max = Number(candidate.getAttribute("max"));
    return min <= column && column <= max;
  });
  const width = Number(definition?.getAttribute("width"));
  return Number.isFinite(width) && width > 0 ? width : fallback;
};

function ledgerTitle(project: ProjectData) {
  const { community, teamName } = project.meta;
  return projectEventType(project) === "christmas-blessing-2026"
    ? `▶ 금전출납부( ${community || "○○○"} 공동체 ${teamName || "○○○팀"})`
    : `${community || "○○○"} 공동체 -${accountingRegionLabel(project)} ${teamName || "○○○팀"} - 금전출납부`;
}

function replaceLedger(document: XmlDocument, project: ProjectData, layout: LedgerLayout) {
  const eventType = projectEventType(project);
  const christmas = eventType === "christmas-blessing-2026";
  const noteCategory = supportNoteCategory(eventType);
  const sheetData = document.querySelector("sheetData");
  const mergeCells = document.querySelector("mergeCells");
  if (!sheetData || !mergeCells) throw new Error("금전출납부 시트 구조가 예상과 다릅니다.");
  updateTextCell(document, "A1", ledgerTitle(project));

  const dateStyle = layout.dateStyle ? cellAt(document, layout.dateStyle.row, layout.dateStyle.column) : null;
  const styleSources = layout.ranges.map((range) => ({
    id: range.id,
    first: Object.fromEntries(
      ["A", "B", "C", "D", "E", "F"].map((column) => [
        column,
        cellAt(document, range.start, column),
      ]),
    ),
    middle: Object.fromEntries(
      ["A", "B", "C", "D", "E", "F"].map((column) => [
        column,
        cellAt(document, Math.min(range.start + 1, range.total - 1), column),
      ]),
    ),
    total: Object.fromEntries(
      ["A", "B", "C", "D", "E", "F"].map((column) => [
        column,
        cellAt(document, range.total, column),
      ]),
    ),
  }));
  const standardSubtotalLabelSource = styleSources[0]?.total.B ?? null;
  const grandTotalSources = Object.fromEntries(
    ["A", "B", "C", "D", "E", "F"].map((column) => [column, cellAt(document, layout.grandTotalRow, column)]),
  );
  const footerSources = layout.footers.map(({ row }) =>
    Object.fromEntries(
      ["A", "B", "C", "D", "E", "F"].map((column) => [column, cellAt(document, row, column)]),
    ),
  );
  const teamMinistryAutoNoteStyle = cellAt(document, layout.autoNoteStyle.row, layout.autoNoteStyle.column);
  const dimension = document.querySelector("dimension");
  const templateMaxRow = rangeInfo(dimension?.getAttribute("ref") ?? "A1").endRow;
  const contentColumnWidth = worksheetColumnWidth(document, 3, 74);
  const noteColumnWidth = worksheetColumnWidth(document, 6, 11.33203125);

  for (const row of all<Element>(sheetData, ":scope > row")) {
    for (const cell of all<Element>(row, ":scope > c")) {
      const reference = cell.getAttribute("r") ?? "";
      if (rowNumber(reference) >= layout.firstRow && columnNumber(reference) <= 6) cell.remove();
    }
  }

  for (const merge of all<Element>(mergeCells, ":scope > mergeCell")) {
    const info = rangeInfo(merge.getAttribute("ref") ?? "A1");
    if (info.endColumn <= 6 && info.endRow >= layout.firstRow) merge.remove();
  }

  const addMerge = (reference: string) => {
    const merge = document.createElementNS(NS, "mergeCell");
    merge.setAttribute("ref", reference);
    mergeCells.appendChild(merge);
  };

  let cursor = layout.firstRow;
  const totalRows: number[] = [];
  for (const [index, definition] of layout.ranges.entries()) {
    const sources = styleSources[index];
    const expenses = project.expenses.filter((expense) => expense.category === definition.id);
    // 오른쪽 H:N의 샘플은 설명용일 뿐 제출용 A:F의 행 수를 결정하지 않는다.
    // 각 항목에는 실제 지출(영수증) 건수만큼 거래 행을 만들되,
    // 지출이 없을 때도 수기 작성이 가능한 빈 거래 행 하나는 남긴다.
    const rowCount = Math.max(1, expenses.length);
    const start = cursor;
    const total = start + rowCount;
    totalRows.push(total);

    // 자동 비고는 공식 예시처럼 세로로 병합한다. 여름은 세 행까지, 크리스마스는 항목의 모든 거래 행이다.
    const hasAutoNote = definition.id === noteCategory
      && expenses[0]?.noteMode === "auto"
      && isAutoTeamMinistryNote(expenses[0].note);
    const noteMergeEnd = christmas ? total - 1 : Math.min(start + 2, total - 1);
    const mergeNote = hasAutoNote
      && noteMergeEnd > start
      && !expenses.slice(1, noteMergeEnd - start + 1).some((expense) => expense.note.trim());

    for (let offset = 0; offset < rowCount; offset += 1) {
      const rowIndex = start + offset;
      const row = ensureRow(document, sheetData, rowIndex);
      const style = offset === 0 ? sources.first : sources.middle;
      const expense = expenses[offset];
      setRowHeight(
        row,
        expense
          // 크리스마스 양식은 비고 칸이 좁다. 여러 행에 병합한 비고의 높이는 아래에서 한 번에 확보한다.
          ? ledgerRowHeight(expense, contentColumnWidth, noteColumnWidth, christmas && mergeNote ? "" : expense.note)
          : 16.5,
      );
      for (const column of ["A", "B", "C", "D", "E", "F"]) {
        const useAutoNoteStyle = column === "F"
          && offset === 0
          && expense?.noteMode === "auto"
          && isAutoTeamMinistryNote(expense.note);
        const cell = cloneCell(
          document,
          useAutoNoteStyle ? teamMinistryAutoNoteStyle : column === "B" && dateStyle ? dateStyle : style[column],
          column,
          rowIndex,
        );
        // 구분명은 "1. 교통비", "7. 헌  금", "8, 잡  비"처럼 번호·문장부호·
        // 공백까지 공식 템플릿에 정의되어 있으므로 새 문자열을 만들지 않는다.
        if (column === "A" && offset === 0 && sources.first.A) {
          copyRawCellContent(cell, sources.first.A);
        }
        if (expense) {
          if (column === "B") {
            if (dateStyle && expense.date) setNumber(document, cell, excelDateSerial(expense.date));
            else setText(document, cell, formatLedgerDate(expense.date));
          }
          if (column === "C") setText(document, cell, expenseContent(expense));
          if (column === "D") setNumber(document, cell, projectExpenseAmountKrw(project, expense));
          if (column === "E") setNumber(document, cell, expense.receiptNumber ?? offset + 1);
          if (column === "F" && expense.note) setText(document, cell, expense.note);
        }
        appendCellOrdered(row, cell);
      }
    }

    if (mergeNote) {
      addMerge(`F${start}:F${noteMergeEnd}`);
      if (christmas) {
        const rows = Array.from({ length: noteMergeEnd - start + 1 }, (_, offset) => ensureRow(document, sheetData, start + offset));
        const missing = wrappedLineCount(expenses[0].note, noteColumnWidth) * 16.5 + 2
          - rows.reduce((sum, row) => sum + Number(row.getAttribute("ht")), 0);
        if (missing > 0) for (const row of rows) setRowHeight(row, Number(row.getAttribute("ht")) + Math.ceil(missing / rows.length));
      }
    }

    const totalRow = ensureRow(document, sheetData, total);
    setRowHeight(totalRow, 16.5);
    for (const column of ["A", "B", "C", "D", "E", "F"]) {
      // 크리스마스 양식은 사역비 소계만 굵지 않아 첫 소계의 숫자 서식으로 맞춘다.
      const source = (christmas && columnNumber(column) >= 4 ? styleSources[0] : sources).total[column];
      const cell = cloneCell(document, source, column, total);
      // 각 항목의 셀 서식은 그대로 쓰고, 소계 문구만 첫 소계 셀의 표준 문구로 통일한다.
      if (column === "B" && standardSubtotalLabelSource) {
        copyRawCellContent(cell, standardSubtotalLabelSource);
      }
      if (column === "D") {
        const cached = expenses.reduce((sum, expense) => sum + projectExpenseAmountKrw(project, expense), 0);
        setFormula(document, cell, `SUM(D${start}:D${total - 1})`, cached);
      }
      appendCellOrdered(totalRow, cell);
    }
    addMerge(`A${start}:A${total}`);
    addMerge(`B${total}:C${total}`);
    cursor = total + 1;
  }

  const grandTotalRow = cursor;
  const grandTotal = project.expenses.reduce((sum, expense) => sum + projectExpenseAmountKrw(project, expense), 0);
  const row = ensureRow(document, sheetData, grandTotalRow);
  setRowHeight(row, layout.grandTotalHeight);
  for (const column of ["A", "B", "C", "D", "E", "F"]) {
    const cell = cloneCell(document, grandTotalSources[column], column, grandTotalRow);
    // "총 지 출 액" 문구와 서식을 템플릿 그대로 보존한다.
    if (column === "A" && grandTotalSources.A) {
      copyRawCellContent(cell, grandTotalSources.A);
    }
    if (column === "C") {
      setFormula(
        document,
        cell,
        totalRows.map((totalRow) => `D${totalRow}`).join("+"),
        grandTotal,
      );
    }
    appendCellOrdered(row, cell);
  }
  addMerge(`A${grandTotalRow}:B${grandTotalRow}`);
  addMerge(`C${grandTotalRow}:D${grandTotalRow}`);

  const footerStart = grandTotalRow + layout.footerOffset;
  footerSources.forEach((sources, index) => {
    const footerRowIndex = footerStart + index;
    const footerRow = ensureRow(document, sheetData, footerRowIndex);
    setRowHeight(footerRow, 16.5);
    for (const column of ["A", "B", "C", "D", "E", "F"]) {
      const source = sources[column];
      if (!source) continue;
      appendCellOrdered(footerRow, cloneRawCell(source, column, footerRowIndex));
    }
  });
  layout.footers.forEach(({ mergeTo }, index) => addMerge(`A${footerStart + index}:${mergeTo}${footerStart + index}`));

  mergeCells.setAttribute("count", String(mergeCells.querySelectorAll("mergeCell").length));
  const lastRow = footerStart + layout.footers.length - 1;
  const printMaxRow = layout.blankFooters ? grandTotalRow : lastRow;
  // 오른쪽 샘플은 그대로 보존되므로 시트 dimension은 그 범위를 포함해야 한다.
  // 제출용 인쇄영역의 마지막 행은 별도로 printMaxRow를 사용한다.
  dimension?.setAttribute("ref", `A1:${layout.lastColumn}${Math.max(templateMaxRow, lastRow)}`);
  return { grandTotalRow, printMaxRow };
}

/**
 * 공식 템플릿의 금전출납부는 고정 배율(97%)이라 A:F가 A4 세로 폭을 넘어 E:F가 다음 장으로 잘린다.
 * 폭은 항상 한 페이지에 맞추고, 지출이 많아 길어지면 세로로만 페이지를 나눈다(fitToHeight=0).
 */
function fitLedgerColumnsToOnePage(document: XmlDocument) {
  const pageSetup = document.querySelector("pageSetup");
  if (!pageSetup) throw new Error("금전출납부 인쇄 설정이 예상과 다릅니다.");
  let sheetProperties = document.querySelector("sheetPr");
  if (!sheetProperties) {
    // 크리스마스 양식에는 sheetPr이 없다. 스키마상 worksheet의 첫 자식이어야 한다.
    sheetProperties = document.createElementNS(NS, "sheetPr");
    document.documentElement.insertBefore(sheetProperties, document.documentElement.firstChild);
  }

  let pageSetupProperties = sheetProperties.querySelector(":scope > pageSetUpPr");
  if (!pageSetupProperties) {
    // 스키마상 pageSetUpPr은 sheetPr의 마지막 자식이어야 한다.
    pageSetupProperties = document.createElementNS(NS, "pageSetUpPr");
    sheetProperties.appendChild(pageSetupProperties);
  }
  pageSetupProperties.setAttribute("fitToPage", "1");
  pageSetup.removeAttribute("scale");
  pageSetup.setAttribute("fitToWidth", "1");
  pageSetup.setAttribute("fitToHeight", "0");
}

/** 예시의 "출력되지 않습니다" 말풍선이 G열 맨 왼쪽에 붙어 테두리가 F열과 함께 인쇄되므로 조금 띄운다. */
function moveSampleCalloutOutOfPrint(document: XmlDocument) {
  const gap = 90_000; // 2.5mm(EMU)
  for (const from of [...document.getElementsByTagNameNS("*", "from")]) {
    const column = from.getElementsByTagNameNS("*", "col")[0];
    const offset = from.getElementsByTagNameNS("*", "colOff")[0];
    if (column?.textContent === "6" && offset && Number(offset.textContent) < gap) offset.textContent = String(gap);
  }
}

function updatePrintArea(document: XmlDocument, maxRow: number, ledgerSheetName: string) {
  const names = all<Element>(document, "definedName");
  const ledgerArea = names.find(
    (node) => node.getAttribute("name") === "_xlnm.Print_Area" && node.getAttribute("localSheetId") === "2",
  );
  if (ledgerArea) ledgerArea.textContent = `'${ledgerSheetName}'!$A$1:$F$${maxRow}`;
  const calculation = document.querySelector("calcPr");
  calculation?.setAttribute("fullCalcOnLoad", "1");
  calculation?.setAttribute("forceFullCalc", "1");
}

function updateWorkbookNames(document: XmlDocument, names: string[], printAreas: WorkbookLayout["printAreas"]) {
  const sheets = all<Element>(document, "sheets sheet");
  names.forEach((name, index) => sheets[index]?.setAttribute("name", name));

  for (const definedName of all<Element>(document, "definedName")) {
    const localSheetId = Number(definedName.getAttribute("localSheetId"));
    if (localSheetId >= 0 && localSheetId <= 2 && names[localSheetId]) {
      const range = printAreas[localSheetId] ?? definedName.textContent?.split("!").at(-1) ?? "";
      definedName.textContent = `'${names[localSheetId]}'!${range}`;
    }
  }
  return names[2];
}

/** 소수 원화가 있는 셀만 기존 스타일을 복제해 소수점이 화면에서도 보이게 합니다. */
function applyOptionalDecimalStyles(stylesDocument: XmlDocument, worksheets: XmlDocument[]) {
  const decimalCells = worksheets.flatMap((worksheet) =>
    all<Element>(worksheet, "c").filter((cell) => {
      if (cell.getAttribute("t")) return false;
      const value = Number(cell.querySelector(":scope > v")?.textContent);
      return Number.isFinite(value) && !Number.isInteger(value);
    }),
  );
  if (decimalCells.length === 0) return false;

  const root = stylesDocument.documentElement;
  const cellXfs = stylesDocument.querySelector("cellXfs");
  if (!cellXfs) return false;
  let numberFormats = stylesDocument.querySelector("numFmts");
  if (!numberFormats) {
    numberFormats = stylesDocument.createElementNS(NS, "numFmts");
    numberFormats.setAttribute("count", "0");
    root.insertBefore(numberFormats, cellXfs);
  }
  const usedIds = all<Element>(stylesDocument, "numFmt").map((item) => Number(item.getAttribute("numFmtId")));
  const numberFormatId = Math.max(200, ...usedIds.filter(Number.isFinite)) + 1;
  const numberFormat = stylesDocument.createElementNS(NS, "numFmt");
  numberFormat.setAttribute("numFmtId", String(numberFormatId));
  numberFormat.setAttribute("formatCode", "#,##0.######;[Red]-#,##0.######;0");
  numberFormats.appendChild(numberFormat);
  numberFormats.setAttribute("count", String(numberFormats.querySelectorAll(":scope > numFmt").length));

  const styleMap = new Map<number, number>();
  for (const cell of decimalCells) {
    const sourceStyleIndex = Number(cell.getAttribute("s") ?? 0);
    let decimalStyleIndex = styleMap.get(sourceStyleIndex);
    if (decimalStyleIndex === undefined) {
      const sourceStyle = all<Element>(cellXfs, ":scope > xf")[sourceStyleIndex];
      if (!sourceStyle) continue;
      const decimalStyle = sourceStyle.cloneNode(true) as Element;
      decimalStyle.setAttribute("numFmtId", String(numberFormatId));
      decimalStyle.setAttribute("applyNumberFormat", "1");
      cellXfs.appendChild(decimalStyle);
      decimalStyleIndex = cellXfs.querySelectorAll(":scope > xf").length - 1;
      styleMap.set(sourceStyleIndex, decimalStyleIndex);
    }
    cell.setAttribute("s", String(decimalStyleIndex));
  }
  cellXfs.setAttribute("count", String(cellXfs.querySelectorAll(":scope > xf").length));
  return true;
}

export async function createAccountingWorkbook(projectInput: ProjectData) {
  const project = applyDerivedState(projectInput);
  const layout = WORKBOOK_LAYOUTS[projectEventType(project)];
  const christmas = projectEventType(project) === "christmas-blessing-2026";
  const response = await fetch(layout.templateUrl);
  if (!response.ok) throw new Error("번들된 공식 회계 템플릿을 읽지 못했습니다.");
  const zip = await JSZip.loadAsync(await response.arrayBuffer());
  const sheetFile = zip.file("xl/worksheets/sheet3.xml");
  const workbookFile = zip.file("xl/workbook.xml");
  const sharedStringsFile = zip.file("xl/sharedStrings.xml");
  const stylesFile = zip.file("xl/styles.xml");
  if (!sheetFile || !workbookFile || !sharedStringsFile || !stylesFile) {
    throw new Error("공식 템플릿 구조가 예상과 다릅니다.");
  }

  const ledgerDocument = parseXml(await sheetFile.async("string"));
  const { printMaxRow } = replaceLedger(ledgerDocument, project, layout.ledger);
  fitLedgerColumnsToOnePage(ledgerDocument);

  const reportFile = zip.file("xl/worksheets/sheet2.xml");
  const summaryFile = zip.file("xl/worksheets/sheet1.xml");
  if (!reportFile || !summaryFile) throw new Error("공식 회계보고서 시트를 찾지 못했습니다.");
  const reportDocument = parseXml(await reportFile.async("string"));
  (christmas ? updateChristmasReport : updateAccountingReport)(reportDocument, project);
  const summaryDocument = parseXml(await summaryFile.async("string"));
  (christmas ? updateChristmasSummary : updateCommunitySummary)(summaryDocument, project);

  const receiptSheetPath = `xl/worksheets/sheet${layout.receiptSheet}.xml`;
  const receiptTitle = layout.receiptTitle(project);
  const receiptTemplateFile = receiptTitle ? zip.file(receiptSheetPath) : null;
  const receiptTemplateDocument = receiptTemplateFile
    ? parseXml(await receiptTemplateFile.async("string"))
    : null;
  if (receiptTemplateDocument && receiptTitle) updateTextCell(receiptTemplateDocument, "A1", receiptTitle);

  const sharedStringsDocument = parseXml(await sharedStringsFile.async("string"));
  const changedWorksheets = [
    summaryDocument,
    reportDocument,
    ledgerDocument,
    ...(receiptTemplateDocument ? [receiptTemplateDocument] : []),
  ];
  moveInlineStringsToSharedStrings(sharedStringsDocument, changedWorksheets);

  const stylesDocument = parseXml(await stylesFile.async("string"));
  const stylesChanged = applyOptionalDecimalStyles(stylesDocument, changedWorksheets);

  let sharedStringReferenceCount = changedWorksheets.reduce(
    (sum, document) => sum + countSharedStringReferences(document),
    0,
  );
  for (const sheetNumber of [4, 5, 6]) {
    if (receiptTemplateDocument && sheetNumber === layout.receiptSheet) continue;
    const unchangedSheet = zip.file(`xl/worksheets/sheet${sheetNumber}.xml`);
    if (!unchangedSheet) continue;
    sharedStringReferenceCount += countSharedStringReferences(
      parseXml(await unchangedSheet.async("string")),
    );
  }
  sharedStringsDocument.documentElement.setAttribute("count", String(sharedStringReferenceCount));

  zip.file("xl/worksheets/sheet1.xml", serializeXml(summaryDocument));
  zip.file("xl/worksheets/sheet2.xml", serializeXml(reportDocument));
  zip.file("xl/worksheets/sheet3.xml", serializeXml(ledgerDocument));
  if (receiptTemplateDocument) {
    zip.file(receiptSheetPath, serializeXml(receiptTemplateDocument));
  }
  const ledgerDrawing = christmas ? zip.file("xl/drawings/drawing2.xml") : null;
  if (ledgerDrawing) {
    const drawing = parseXml(await ledgerDrawing.async("string"));
    moveSampleCalloutOutOfPrint(drawing);
    zip.file("xl/drawings/drawing2.xml", serializeXml(drawing));
  }
  zip.file("xl/sharedStrings.xml", serializeXml(sharedStringsDocument));
  if (stylesChanged) zip.file("xl/styles.xml", serializeXml(stylesDocument));

  const workbookDocument = parseXml(await workbookFile.async("string"));
  const ledgerSheetName = updateWorkbookNames(workbookDocument, layout.sheetNames(project), layout.printAreas);
  updatePrintArea(workbookDocument, printMaxRow, ledgerSheetName);
  zip.file("xl/workbook.xml", serializeXml(workbookDocument));

  // 값이 바뀐 파일은 Excel이 전체 수식을 다시 계산하도록 기존 캐시 체인을 제거합니다.
  zip.remove("xl/calcChain.xml");
  const relsFile = zip.file("xl/_rels/workbook.xml.rels");
  if (relsFile) {
    const rels = parseXml(await relsFile.async("string"));
    for (const relationship of all<Element>(rels, "Relationship")) {
      if (relationship.getAttribute("Type")?.endsWith("/calcChain")) relationship.remove();
    }
    zip.file("xl/_rels/workbook.xml.rels", serializeXml(rels));
  }
  const contentTypesFile = zip.file("[Content_Types].xml");
  if (contentTypesFile) {
    const contentTypes = parseXml(await contentTypesFile.async("string"));
    for (const override of all<Element>(contentTypes, "Override")) {
      if (override.getAttribute("PartName") === "/xl/calcChain.xml") override.remove();
    }
    zip.file("[Content_Types].xml", serializeXml(contentTypes));
  }

  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}
