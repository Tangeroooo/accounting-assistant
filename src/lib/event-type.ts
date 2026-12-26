import { CATEGORY_DEFINITIONS, getCategory, type CategoryId, type EventType, type ProjectData } from "../types";

/** 행사마다 교회에서 받는 공식 Excel 양식과 지출 항목이 다릅니다. */
export const EVENT_DEFINITIONS: ReadonlyArray<{ id: EventType; label: string; shortLabel: string }> = [
  { id: "summer-outreach-2026", label: "26년도 여름 아웃리치", shortLabel: "여름 아웃리치" },
  { id: "christmas-blessing-2026", label: "26년도 크리스마스 블레싱", shortLabel: "크리스마스 블레싱" },
];

/** 새 프로젝트의 기본 행사입니다. */
export const CURRENT_EVENT_TYPE: EventType = "christmas-blessing-2026";

/** 행사 구분이 생기기 전 파일은 이 날짜부터 크리스마스 블레싱으로 읽습니다. */
const CHRISTMAS_PROJECTS_FROM = "2026-11-01";

export interface EventCategory {
  id: CategoryId;
  number: number;
  label: string;
}

const CHRISTMAS_CATEGORIES: ReadonlyArray<EventCategory> = CATEGORY_DEFINITIONS
  .filter((category) => category.id !== "teamMinistry")
  .map((category, index) => ({ ...category, number: index + 1 }));

/**
 * 사용자가 고른 행사를 우선합니다. 행사 값이 없는 기존 .barun은 활동 기간으로,
 * 기간도 비어 있으면 지출 날짜로 판단합니다.
 */
export function projectEventType(project: Pick<ProjectData, "meta" | "expenses">): EventType {
  const { eventType, startDate, endDate } = project.meta;
  if (EVENT_DEFINITIONS.some((definition) => definition.id === eventType)) return eventType!;
  const period = [startDate, endDate].filter(Boolean);
  const dates = period.length > 0 ? period : project.expenses.map((expense) => expense.date).filter(Boolean);
  return dates.some((date) => date >= CHRISTMAS_PROJECTS_FROM) ? "christmas-blessing-2026" : "summer-outreach-2026";
}

export function eventDefinition(eventType: EventType) {
  return EVENT_DEFINITIONS.find((definition) => definition.id === eventType)!;
}

export function eventCategories(eventType: EventType): ReadonlyArray<EventCategory> {
  return eventType === "christmas-blessing-2026" ? CHRISTMAS_CATEGORIES : CATEGORY_DEFINITIONS;
}

/** 헌금·잡비처럼 행사에 따라 번호가 달라지는 항목까지 맞춘 정의입니다. */
export function eventCategory(eventType: EventType, id: CategoryId): EventCategory {
  return eventCategories(eventType).find((category) => category.id === id) ?? getCategory(id);
}

/** 팀별사역지원금으로 쓴 것으로 계산하는 항목입니다. 남은 지원금은 환입합니다. */
export function supportedCategories(eventType: EventType): CategoryId[] {
  return eventType === "christmas-blessing-2026" ? ["ministry", "gifts"] : ["teamMinistry"];
}

/** 지원금·회비 비고를 첫 행에 자동으로 적는 항목입니다. */
export function supportNoteCategory(eventType: EventType): CategoryId {
  return eventType === "christmas-blessing-2026" ? "gifts" : "teamMinistry";
}
