import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { applyDerivedState, expenseForSaveFromEditor, reconciliationSummary, validateProject } from "./accounting";
import { eventCategories, eventCategory, projectEventType } from "./event-type";
import { createBarunPackage, parseBarunPackage } from "./project-package";
import { receiptBookTitle } from "./receipt-book";
import { createEmptyProject, type Expense, type ProjectData } from "../types";

const expense = (overrides: Partial<Expense>): Expense => ({
  id: "expense", createdOrder: 1, category: "transport", date: "2026-12-24", content: "지출", amount: 10_000, note: "",
  receiptMode: "offline-original", originalConfirmed: true, attachments: [], itemDetails: "", isFuel: false,
  paymentSource: "team", settlementTargetAmount: 0, settledAmount: 0, settlementStatus: "not-applicable", ...overrides,
});

/** 행사 구분이 생기기 전 앱이 저장한 파일과 같은 모양입니다. */
const legacyProject = (overrides: Partial<ProjectData["meta"]>, expenses: Expense[] = []): ProjectData => {
  const project = createEmptyProject();
  const { eventType: _eventType, ...meta } = project.meta;
  return { ...project, meta: { ...meta, ...overrides }, expenses };
};

const support = (amount: number) => [{ id: "support", type: "teamSupport" as const, amount, receivedAt: "", memo: "" }];

describe("행사 구분", () => {
  it("행사 값이 없는 기존 파일은 활동 기간, 없으면 지출 날짜로 판단한다", () => {
    expect(projectEventType(legacyProject({ startDate: "2026-07-23", endDate: "2026-07-25" }))).toBe("summer-outreach-2026");
    expect(projectEventType(legacyProject({ startDate: "2026-12-24", endDate: "2026-12-25" }))).toBe("christmas-blessing-2026");
    expect(projectEventType(legacyProject({}, [expense({ date: "2026-12-17" })]))).toBe("christmas-blessing-2026");
    expect(projectEventType(legacyProject({}))).toBe("summer-outreach-2026");
    // 활동 기간이 있으면 뒤늦은 지출 날짜보다 우선한다.
    expect(projectEventType(legacyProject({ startDate: "2026-07-23" }, [expense({ date: "2026-12-01" })]))).toBe("summer-outreach-2026");
  });

  it("사용자가 고른 행사는 날짜보다 우선하고 모르는 값은 날짜로 판단한다", () => {
    expect(projectEventType(legacyProject({ eventType: "summer-outreach-2026", startDate: "2026-12-24" }))).toBe("summer-outreach-2026");
    expect(projectEventType(legacyProject({ eventType: "unknown" as never, startDate: "2026-12-24" }))).toBe("christmas-blessing-2026");
  });

  it("크리스마스는 팀별사역비 없이 헌금 6번, 잡비 7번이다", () => {
    expect(eventCategories("christmas-blessing-2026").map((item) => `${item.number}. ${item.label}`))
      .toEqual(["1. 교통비", "2. 숙박비", "3. 식대간식비", "4. 사역비", "5. 선물구입비", "6. 헌금", "7. 잡비"]);
    expect(eventCategory("summer-outreach-2026", "misc").number).toBe(8);
  });

  it("기존 .barun을 열고 다시 저장해도 지출과 금액을 잃지 않는다", async () => {
    const legacy = legacyProject({ startDate: "2026-12-24", teamName: "샘플팀" }, [expense({ category: "teamMinistry", content: "성도 선물_롤케익", amount: 440_000 })]);
    const opened = applyDerivedState((await parseBarunPackage(await createBarunPackage(legacy, async () => new Uint8Array()))).project);
    expect(opened.meta).toMatchObject({ eventType: "christmas-blessing-2026", teamName: "샘플팀", accountingRegion: "domestic" });
    const saved = await createBarunPackage(opened, async () => new Uint8Array());
    expect((await JSZip.loadAsync(saved)).file("manifest.json")).not.toBeNull();
    const reopened = applyDerivedState((await parseBarunPackage(saved)).project);
    expect({ ...reopened, updatedAt: "" }).toEqual(JSON.parse(JSON.stringify({ ...opened, updatedAt: "" })));
    expect(reopened.expenses).toHaveLength(1);
    expect(reopened.expenses[0].amount).toBe(440_000);
  });
});

describe("크리스마스 블레싱의 팀별사역비 이전", () => {
  const legacy = () => ({
    ...legacyProject({ startDate: "2026-12-24" }, [
      expense({ id: "gift", category: "teamMinistry", content: "팀별사역 선물_롤케익*44개", amount: 440_000, note: "팀별사역지원금 350.000원\n팀회비\n90.000원 사용", noteMode: "auto" }),
      expense({ id: "tool", category: "teamMinistry", content: "전도물품_초대장", amount: 20_000 }),
    ]),
    incomes: support(350_000),
  });

  it("선물은 선물구입비, 나머지는 사역비로 옮기고 확인 안내를 남긴다", () => {
    const project = applyDerivedState(legacy());
    expect(project.expenses.map(({ id, category, receiptNumber }) => ({ id, category, receiptNumber }))).toEqual([
      { id: "tool", category: "ministry", receiptNumber: 1 },
      { id: "gift", category: "gifts", receiptNumber: 1 },
    ]);
    expect(project.expenses[1]).toMatchObject({ note: "팀별사역지원금\n350,000원\n+\n팀비\n90,000원", noteMode: "auto" });
    expect(validateProject(project).filter((issue) => issue.id.endsWith("-moved-category")).map((issue) => issue.severity)).toEqual(["warning", "warning"]);
  });

  it("여름으로 바꾸면 원래 항목과 비고로 되돌린다", () => {
    const christmas = applyDerivedState(legacy());
    const summer = applyDerivedState({ ...christmas, meta: { ...christmas.meta, eventType: "summer-outreach-2026" } });
    expect(summer.expenses.map((item) => item.category)).toEqual(["teamMinistry", "teamMinistry"]);
    expect(summer.expenses.some((item) => "movedFromCategory" in item)).toBe(false);
    expect(summer.expenses[0].note).toBe("팀별사역지원금 350.000원\n팀회비\n110.000원 사용");
  });

  it("지출을 열어 저장하면 확인한 항목으로 남고 안내가 사라진다", () => {
    const project = applyDerivedState(legacy());
    const checked = applyDerivedState({ ...project, expenses: project.expenses.map((item) => expenseForSaveFromEditor(item, item, false)) });
    expect(validateProject(checked).some((issue) => issue.id.endsWith("-moved-category"))).toBe(false);
    const summer = applyDerivedState({ ...checked, meta: { ...checked.meta, eventType: "summer-outreach-2026" } });
    expect(summer.expenses.map((item) => item.category)).toEqual(["ministry", "gifts"]);
  });
});

describe("크리스마스 블레싱의 환입과 비고", () => {
  const christmas = (ministry: number, gifts: number, amount: number) => applyDerivedState({
    ...createEmptyProject("christmas-blessing-2026"),
    incomes: support(amount),
    expenses: [expense({ id: "m", category: "ministry", amount: ministry }), expense({ id: "g", category: "gifts", amount: gifts })],
  });

  it("공식 양식의 두 예시와 환입액이 같다", () => {
    expect(reconciliationSummary(christmas(60_000, 500_000, 650_000)).returnAmount).toBe(90_000);
    expect(reconciliationSummary(christmas(58_460, 754_800, 650_000)).returnAmount).toBe(0);
  });

  it("지원금이 없으면 비고를 만들지 않고 직접 쓴 비고는 지키며 지원금이 남으면 지원금만 적는다", () => {
    const note = (project: ProjectData) => project.expenses.find((item) => item.id === "g")!.note;
    expect(note(christmas(0, 100_000, 0))).toBe("");
    expect(note(christmas(0, 100_000, 300_000))).toBe("팀별사역지원금\n100,000원");
    const manual = christmas(0, 500_000, 300_000);
    manual.expenses = manual.expenses.map((item) => item.id === "g" ? { ...item, note: "", noteMode: "manual" as const } : item);
    expect(note(applyDerivedState(manual))).toBe("");
  });

  it("영수증철 제목은 행사 양식을 따른다", () => {
    const meta = { community: "샘플", teamName: "포천팀" };
    const project = (event: "summer-outreach-2026" | "christmas-blessing-2026") => { const next = createEmptyProject(event); return { ...next, meta: { ...next.meta, ...meta } }; };
    expect(receiptBookTitle(project("christmas-blessing-2026"))).toBe("샘플 공동체 포천팀 - 영수증 철");
    expect(receiptBookTitle(project("summer-outreach-2026"))).toBe("샘플 공동체 - 국내 포천팀 - 영수증철");
  });
});
