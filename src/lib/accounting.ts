import {
  CATEGORY_DEFINITIONS,
  getCategory,
  type CategoryId,
  type EventType,
  type Expense,
  type Person,
  type ProjectData,
  type SettlementSummary,
  type ValidationIssue,
} from "../types";
import {
  expenseAmountKrw,
  expenseCurrency,
  formatDecimalAmount,
  hasExchangeRateForCurrency,
  projectAccountingRegion,
  projectExchangeRates,
  roundMoney,
} from "./currency";
import { eventCategory, projectEventType, supportedCategories, supportNoteCategory } from "./event-type";

export function assignPayerFromExpense(people: Person[], expense: Expense, payerName?: string) {
  const normalizedName = payerName?.trim();
  if (expense.paymentSource !== "personal" || !normalizedName) return { people, expense };
  const existing = people.find(
    (person) => person.name.trim().toLocaleLowerCase("ko-KR") === normalizedName.toLocaleLowerCase("ko-KR"),
  );
  const payerId = existing?.id ?? crypto.randomUUID();
  return {
    people: existing ? people : [...people, { id: payerId, name: normalizedName, bankMemo: "" }],
    expense: {
      ...expense,
      payerId,
      settlementTargetAmount: expense.settlementTargetAmount || expenseAmountKrw(expense),
      settlementTargetMode: expense.settlementTargetMode ?? "auto",
    },
  };
}

const categoryOrder = new Map<CategoryId, number>(
  CATEGORY_DEFINITIONS.map((category, index) => [category.id, index]),
);

export function sortAndNumberExpenses(expenses: Expense[]): Expense[] {
  const sorted = expenses
    .map((expense) => ({ ...expense }))
    .sort((left, right) => {
      const categoryDifference =
        (categoryOrder.get(left.category) ?? 99) - (categoryOrder.get(right.category) ?? 99);
      if (categoryDifference !== 0) return categoryDifference;
      const dateDifference = left.date.localeCompare(right.date);
      if (dateDifference !== 0) return dateDifference;
      return left.createdOrder - right.createdOrder;
    });

  const nextNumber = new Map<CategoryId, number>();
  return sorted.map((expense) => {
    const receiptNumber = nextNumber.get(expense.category) ?? 1;
    nextNumber.set(expense.category, receiptNumber + 1);
    return { ...expense, receiptNumber };
  });
}

/**
 * 예전 프로젝트의 `content`와 `itemDetails`를 한 개의 내용 입력란에서
 * 빠짐없이 보여준다. 저장 스키마의 레거시 필드는 과거 Excel 출력 호환을 위해 유지한다.
 */
export function expenseContentForEditor(expense: Pick<Expense, "content" | "itemDetails">) {
  const content = expense.content.trim();
  const itemDetails = expense.itemDetails?.trim();
  if (!itemDetails) return content;
  if (!content) return itemDetails;
  return `${content}_${itemDetails}`;
}

export function expenseForSaveFromEditor(
  original: Expense,
  draft: Expense,
  contentEdited: boolean,
) {
  return contentEdited
    // 사용자가 지출을 열어 저장했으면 자동으로 옮긴 항목을 확인한 것으로 봅니다.
    ? { ...draft, movedFromCategory: undefined, content: draft.content.trim(), itemDetails: "" }
    : { ...draft, movedFromCategory: undefined, content: original.content, itemDetails: original.itemDetails };
}

export function expenseTotals(expenses: Expense[], exchangeRatesToKrw?: ProjectData["exchangeRatesToKrw"]) {
  const byCategory = Object.fromEntries(
    CATEGORY_DEFINITIONS.map((category) => [category.id, 0]),
  ) as Record<CategoryId, number>;

  for (const expense of expenses) {
    byCategory[expense.category] = roundMoney(
      byCategory[expense.category] + expenseAmountKrw(expense, exchangeRatesToKrw),
    );
  }
  const total = roundMoney(Object.values(byCategory).reduce((sum, amount) => sum + amount, 0));
  return { byCategory, total };
}

/** 팀별사역지원금으로 쓴 금액입니다. 여름은 팀별사역비, 크리스마스는 사역비와 선물구입비를 더합니다. */
function supportedExpenseTotal(project: ProjectData, exchangeRatesToKrw?: ProjectData["exchangeRatesToKrw"]) {
  const categories = supportedCategories(projectEventType(project));
  return project.expenses
    .filter((expense) => categories.includes(expense.category))
    .reduce((sum, expense) => roundMoney(sum + expenseAmountKrw(expense, exchangeRatesToKrw)), 0);
}

export function incomeTotals(project: ProjectData) {
  const storedDues = project.incomes
    .filter((income) => income.type === "dues")
    .reduce((sum, income) => sum + income.amount, 0);
  const dues = Number.isFinite(project.duesPerPerson)
    ? roundMoney(Math.max(0, project.duesPerPerson) * Math.max(0, project.meta.headcount))
    : storedDues;
  const teamSupport = project.incomes
    .filter((income) => income.type === "teamSupport")
    .reduce((sum, income) => sum + income.amount, 0);
  const flowing = project.incomes
    .filter((income) => income.type === "flowing")
    .reduce((sum, income) => sum + income.amount, 0);
  return { dues, teamSupport, flowing, total: roundMoney(dues + teamSupport + flowing) };
}

export function reconciliationSummary(project: ProjectData) {
  const income = incomeTotals(project);
  const exchangeRatesToKrw = projectExchangeRates(project);
  const expense = expenseTotals(project.expenses, exchangeRatesToKrw);
  const supportedAmount = supportedExpenseTotal(project, exchangeRatesToKrw);
  const returnAmount = Math.max(income.teamSupport - supportedAmount, 0);
  const difference = roundMoney(income.total - expense.total - returnAmount);
  return { income, expense, supportedAmount, returnAmount, difference };
}

const AUTO_TEAM_MINISTRY_NOTE = /^팀별사역지원금 [\d.,]+원(?:\n팀회비\n[\d.,]+원 사용)?$/;
const AUTO_CHRISTMAS_NOTE = /^팀별사역지원금\n[\d.,]+원(?:\n\+\n팀비\n[\d.,]+원)?$/;

const formatTemplateAmount = (amount: number) =>
  formatDecimalAmount(Math.max(0, amount)).replaceAll(",", ".");

export function isAutoTeamMinistryNote(note: string) {
  return AUTO_TEAM_MINISTRY_NOTE.test(note.trim()) || AUTO_CHRISTMAS_NOTE.test(note.trim());
}

/** 공식 양식의 예시대로 지원금과 회비 충당액을 적습니다. 적을 내용이 없으면 빈 문자열입니다. */
export function teamMinistryAutoNote(project: ProjectData) {
  const { income, expense, supportedAmount } = reconciliationSummary(project);
  if (projectEventType(project) === "christmas-blessing-2026") {
    const gifts = expense.byCategory.gifts;
    const support = Math.min(income.teamSupport, gifts);
    if (support <= 0) return "";
    const supportLines = `팀별사역지원금\n${formatDecimalAmount(support)}원`;
    return gifts > support ? `${supportLines}\n+\n팀비\n${formatDecimalAmount(roundMoney(gifts - support))}원` : supportLines;
  }
  const duesUsed = Math.max(supportedAmount - income.teamSupport, 0);
  const supportLine = `팀별사역지원금 ${formatTemplateAmount(income.teamSupport)}원`;
  return duesUsed > 0
    ? `${supportLine}\n팀회비\n${formatTemplateAmount(duesUsed)}원 사용`
    : supportLine;
}

export function settlementSummaries(project: ProjectData): SettlementSummary[] {
  const exchangeRatesToKrw = projectExchangeRates(project);
  return project.people
    .map((person) => {
      const personalExpenses = project.expenses.filter(
        (expense) => expense.paymentSource === "personal" && expense.payerId === person.id,
      );
      const paidPersonally = personalExpenses.reduce(
        (sum, expense) => roundMoney(sum + expenseAmountKrw(expense, exchangeRatesToKrw)),
        0,
      );
      const targetAmount = personalExpenses.reduce(
        (sum, expense) => sum + expense.settlementTargetAmount,
        0,
      );
      const settledAmount = personalExpenses.reduce(
        (sum, expense) => sum + expense.settledAmount,
        0,
      );
      return {
        personId: person.id,
        personName: person.name,
        expenseCount: personalExpenses.length,
        paidPersonally,
        targetAmount,
        settledAmount,
        outstandingAmount: targetAmount - settledAmount,
      };
    })
    .filter((summary) => summary.expenseCount > 0)
    .sort((left, right) => right.outstandingAmount - left.outstandingAmount);
}

const hasAttachment = (expense: Expense, kinds: Expense["attachments"][number]["kind"][]) =>
  expense.attachments.some((attachment) => kinds.includes(attachment.kind));

export interface ValidationIssueSummary extends Omit<ValidationIssue, "id" | "expenseId"> {
  id: string;
  count: number;
  issueIds: string[];
  expenseIds: string[];
  targetSummary?: string;
}

/**
 * 같은 검토 규칙이 여러 영수증에서 반복될 때 화면에는 한 항목으로 묶는다.
 * 대상은 앞의 세 건만 보여 주고 나머지는 건수로 줄여 긴 경고 목록을 방지한다.
 */
export function summarizeValidationIssues(
  project: ProjectData,
  issues: ValidationIssue[],
): ValidationIssueSummary[] {
  const numberedExpenses = new Map(
    sortAndNumberExpenses(project.expenses).map((expense) => [expense.id, expense]),
  );
  const groups = new Map<string, ValidationIssueSummary>();

  for (const issue of issues) {
    const key = [issue.severity, issue.scope, issue.title, issue.detail].join("\u0000");
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      existing.issueIds.push(issue.id);
      if (issue.expenseId && !existing.expenseIds.includes(issue.expenseId)) {
        existing.expenseIds.push(issue.expenseId);
      }
      continue;
    }
    groups.set(key, {
      id: issue.id,
      severity: issue.severity,
      scope: issue.scope,
      title: issue.title,
      detail: issue.detail,
      count: 1,
      issueIds: [issue.id],
      expenseIds: issue.expenseId ? [issue.expenseId] : [],
    });
  }

  return [...groups.values()].map((summary) => {
    if (summary.expenseIds.length === 0) return summary;
    const labels = summary.expenseIds.flatMap((expenseId) => {
      const expense = numberedExpenses.get(expenseId);
      if (!expense) return [];
      return [`${getCategory(expense.category).label} ${expense.receiptNumber ?? "?"}번`];
    });
    const visibleLabels = labels.slice(0, 3).join(", ");
    const remainingCount = Math.max(0, labels.length - 3);
    return {
      ...summary,
      targetSummary: `대상 ${labels.length}건 · ${visibleLabels}${remainingCount > 0 ? ` 외 ${remainingCount}건` : ""}`,
    };
  });
}

export function validateProject(project: ProjectData): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const expenses = sortAndNumberExpenses(project.expenses);
  const reconciliation = reconciliationSummary({ ...project, expenses });
  const { difference: reconciledDifference } = reconciliation;
  const exchangeRatesToKrw = projectExchangeRates(project);

  if (reconciledDifference !== 0) {
    issues.push({
      id: "income-expense-mismatch",
      severity: "error",
      scope: "project",
      title: "수입·지출이 일치하지 않습니다",
      detail: `총수입 - 총지출 - 환입액 차이가 ${reconciledDifference.toLocaleString("ko-KR")}원입니다.`,
    });
  }

  const hasFuel = expenses.some((item) => item.category === "transport" && item.isFuel);
  const hasFuelEvidence = project.categoryEvidence.some(
    (evidence) =>
      evidence.category === "transport" &&
      evidence.kind === "fuel-calculation" &&
      (evidence.attachments.length > 0 || (evidence.offlineHolders?.length ?? 0) > 0),
  );
  if (hasFuel && !hasFuelEvidence) {
    issues.push({
      id: "missing-shared-fuel-evidence",
      severity: "error",
      scope: "evidence",
      title: "교통비 공통 주유비 증빙이 없습니다",
      detail: "주유비 지출이 있으므로 거리·유류비 산정 증빙을 하나 이상 등록해 주세요. 온라인 파일이나 인쇄 후 붙일 오프라인 부착칸을 여러 개 추가할 수 있습니다.",
    });
  }

  for (const currency of ["INR", "JPY"] as const) {
    const affectedExpenses = expenses.filter((item) => expenseCurrency(item) === currency);
    if (affectedExpenses.length === 0 || hasExchangeRateForCurrency(currency, exchangeRatesToKrw)) continue;
    const currencyName = currency === "INR" ? "인도 루피" : "일본 엔";
    issues.push({
      id: `missing-common-exchange-rate-${currency}`,
      severity: "error",
      scope: "project",
      title: `${currencyName} 공통 환율이 필요합니다`,
      detail: `${currency} 지출 ${affectedExpenses.length}건에 공통 적용할 1 ${currencyName === "인도 루피" ? "루피" : "엔"}당 원화 환율을 한 번 입력해 주세요.`,
    });
  }

  for (const item of expenses) {
    const prefix = `expense-${item.id}`;
    if (!item.date || !item.content.trim() || item.amount <= 0) {
      issues.push({
        id: `${prefix}-required`,
        severity: "error",
        scope: "expense",
        expenseId: item.id,
        title: "필수 지출 정보가 비어 있습니다",
        detail: "날짜, 내용, 0원보다 큰 금액이 모두 필요합니다.",
      });
    }
    if (item.receiptMode === "offline-original" && !item.originalConfirmed) {
      issues.push({
        id: `${prefix}-original`,
        severity: "error",
        scope: "evidence",
        expenseId: item.id,
        title: "실물 영수증 보유 확인이 필요합니다",
        detail: "오프라인 영수증은 최종 출력 전에 원본 보유 여부를 확인해야 합니다.",
      });
    }
    if (item.isFuel && item.receiptMode !== "offline-original") {
      issues.push({
        id: `${prefix}-fuel-original`,
        severity: "error",
        scope: "evidence",
        expenseId: item.id,
        title: "주유비는 실물 영수증 원본이 필요합니다",
        detail: "주유비 산정 증빙과 별도로 주유소에서 받은 실물 영수증 원본을 제출해야 합니다.",
      });
    }
    if (item.receiptMode === "online-printable" && item.attachments.length === 0) {
      issues.push({
        id: `${prefix}-online-file`,
        severity: "error",
        scope: "evidence",
        expenseId: item.id,
        title: "온라인 영수증 파일이 없습니다",
        detail: "영수증철에 넣을 이미지 또는 PDF를 등록해 주세요.",
      });
    }
    if (item.category === "meals" && !item.mealHeadcount) {
      issues.push({
        id: `${prefix}-headcount`,
        severity: "warning",
        scope: "expense",
        expenseId: item.id,
        title: "식사 인원이 입력되지 않았습니다",
        detail: "식대간식비는 먹은 인원을 내용에 포함해야 합니다.",
      });
    }
    const description = `${item.content} ${item.itemDetails}`;
    if (item.movedFromCategory) {
      issues.push({
        id: `${prefix}-moved-category`,
        severity: "warning",
        scope: "expense",
        expenseId: item.id,
        title: "팀별사역비에서 옮긴 항목을 확인해 주세요",
        detail: `크리스마스 블레싱 양식에는 팀별사역비가 없어 ${eventCategory(projectEventType(project), item.category).label}로 옮겼습니다. 지출을 열어 항목을 확인하고 저장하면 이 안내가 사라집니다.`,
      });
    }
    if (
      item.category === "teamMinistry" &&
      /(목사|목회자|교역자|선교사)/.test(description) &&
      /선물/.test(description)
    ) {
      issues.push({
        id: `${prefix}-team-ministry-gift`,
        severity: "error",
        scope: "expense",
        expenseId: item.id,
        title: "교역자·선교사 선물은 선물구입비로 분류합니다",
        detail: "교육자료 기준에 따라 이 지출의 항목을 5. 선물구입비로 변경해 주세요.",
      });
    }
    if (/여행자\s*보험|단체\s*보험/.test(description)) {
      if (!hasAttachment(item, ["insurance-certificate"])) {
        issues.push({
          id: `${prefix}-insurance-certificate`,
          severity: "warning",
          scope: "evidence",
          expenseId: item.id,
          title: "보험증권이 필요합니다",
          detail: "여행자·단체보험은 결제 증빙과 보험가입증명서(보험증권)를 함께 준비했는지 최종 제출 전에 확인해 주세요.",
        });
      }
      if (
        item.receiptMode === "online-printable" &&
        !hasAttachment(item, ["online-receipt", "card-slip", "transfer-proof"])
      ) {
        issues.push({
          id: `${prefix}-insurance-payment`,
          severity: "error",
          scope: "evidence",
          expenseId: item.id,
          title: "보험료 결제 증빙이 필요합니다",
          detail: "카드전표 또는 이체확인증을 첨부해 주세요.",
        });
      }
    }
    if (item.paymentSource === "personal" && !item.payerId) {
      issues.push({
        id: `${prefix}-payer`,
        severity: "error",
        scope: "settlement",
        expenseId: item.id,
        title: "선결제자가 지정되지 않았습니다",
        detail: "개인 선결제는 정산받을 사람을 앱 내부 정보로 지정해야 합니다.",
      });
    }
    if (item.settledAmount > item.settlementTargetAmount) {
      issues.push({
        id: `${prefix}-over-settled`,
        severity: "error",
        scope: "settlement",
        expenseId: item.id,
        title: "정산 완료액이 정산 대상액보다 큽니다",
        detail: "정산 금액을 다시 확인해 주세요.",
      });
    }
    const isOnlineStore = item.receiptMode === "online-printable";
    if (
      isOnlineStore &&
      !hasAttachment(item, ["transaction-statement", "order-detail", "tax-invoice"])
    ) {
      issues.push({
        id: `${prefix}-transaction-statement`,
        severity: "warning",
        scope: "evidence",
        expenseId: item.id,
        title: "온라인 거래 상세내역을 확인해 주세요",
        detail: "카드전표만으로 품목이 확인되지 않으면 거래명세서 또는 주문상세정보가 필요합니다.",
      });
    }
  }

  const domesticOffering = expenses
    .filter((item) => item.category === "offering")
    .reduce((sum, item) => sum + expenseAmountKrw(item, exchangeRatesToKrw), 0);
  if (projectAccountingRegion(project) === "domestic" && domesticOffering > 300_000) {
    issues.push({
      id: "offering-over-domestic-guideline",
      severity: "warning",
      scope: "project",
      title: "국내 헌금이 30만원을 초과합니다",
      detail: "교육자료의 국내 헌금 기준을 넘으므로 담당 교역자와 협의했는지 확인해 주세요.",
    });
  }

  return issues;
}

/**
 * 크리스마스 블레싱 양식에는 팀별사역비가 없습니다. 선물은 선물구입비, 나머지는 사역비로 옮기고
 * 표시를 남겨, 여름 아웃리치로 바꾸면 원래 항목으로 되돌립니다.
 */
function expenseForEvent(expense: Expense, eventType: EventType): Expense {
  if (eventType === "christmas-blessing-2026" && expense.category === "teamMinistry") {
    const gift = /선물/.test(`${expense.content} ${expense.itemDetails ?? ""}`);
    return { ...expense, category: gift ? "gifts" : "ministry", movedFromCategory: "teamMinistry" };
  }
  if (eventType === "summer-outreach-2026" && expense.movedFromCategory) {
    const { movedFromCategory, ...original } = expense;
    return { ...original, category: movedFromCategory };
  }
  return expense;
}

export function applyDerivedState(project: ProjectData): ProjectData {
  const eventType = projectEventType(project);
  const existingDues = project.incomes
    .filter((income) => income.type === "dues")
    .reduce((sum, income) => sum + income.amount, 0);
  const duesPerPerson = Number.isFinite(project.duesPerPerson)
    ? Math.max(0, project.duesPerPerson)
    : project.meta.headcount > 0
      ? Math.round(existingDues / project.meta.headcount)
      : 0;
  const duesAmount = roundMoney(duesPerPerson * Math.max(0, project.meta.headcount));
  const firstDues = project.incomes.find((income) => income.type === "dues");
  const incomes = firstDues
    ? project.incomes
      .map((income) => income.id === firstDues.id ? { ...income, amount: duesAmount } : income)
      .filter((income, index, items) => income.type !== "dues" || items.findIndex((candidate) => candidate.type === "dues") === index)
    : duesAmount > 0
      ? [...project.incomes, { id: crypto.randomUUID(), type: "dues" as const, amount: duesAmount, receivedAt: "", memo: "팀 회비" }]
      : project.incomes;
  const migratedExpenses = project.expenses.map((expense) => {
    const legacy = expense as Expense & { teamSupportApplied?: boolean };
    const { teamSupportApplied, ...cleanExpense } = legacy;
    const currency = expenseCurrency(cleanExpense);
    const exchangeRateToKrw = currency === "KRW"
      ? undefined
      : Number.isFinite(cleanExpense.exchangeRateToKrw) && (cleanExpense.exchangeRateToKrw ?? 0) > 0
        ? cleanExpense.exchangeRateToKrw
        : undefined;
    const migrated = {
      ...cleanExpense,
      currency,
      exchangeRateToKrw,
    };
    return expenseForEvent(teamSupportApplied === true
      ? { ...migrated, category: "teamMinistry" as const }
      : migrated, eventType);
  });
  const exchangeRatesToKrw = projectExchangeRates({ ...project, expenses: migratedExpenses });
  const commonRateExpenses = migratedExpenses.map((expense) => {
    const { exchangeRateToKrw: _legacyExpenseRate, ...commonRateExpense } = expense;
    return commonRateExpense;
  });
  let expenses = sortAndNumberExpenses(commonRateExpenses).map((expense) => {
    if (expense.paymentSource === "team") {
      return {
        ...expense,
        payerId: undefined,
        settlementTargetAmount: 0,
        settledAmount: 0,
        settlementStatus: "not-applicable" as const,
      };
    }
    const convertedAmount = expenseAmountKrw(expense, exchangeRatesToKrw);
    const inferredTargetMode = expense.settlementTargetMode
      ?? (expenseCurrency(expense) === "KRW"
        && expense.settlementTargetAmount > 0
        && Math.abs(expense.settlementTargetAmount - expense.amount) > 0.000001
        ? "manual"
        : "auto");
    const target = inferredTargetMode === "manual"
      ? expense.settlementTargetAmount
      : convertedAmount;
    const status: Expense["settlementStatus"] =
      expense.settledAmount <= 0
        ? "pending"
        : expense.settledAmount >= target
          ? "settled"
          : "partial";
    return {
      ...expense,
      settlementTargetAmount: target,
      settlementTargetMode: inferredTargetMode,
      settlementStatus: status,
    };
  });
  const meta = { ...project.meta, eventType, accountingRegion: projectAccountingRegion(project) };
  const noteCategory = supportNoteCategory(eventType);
  const firstTeamMinistryId = expenses.find((expense) => expense.category === noteCategory)?.id;
  const automaticNote = firstTeamMinistryId ? teamMinistryAutoNote({ ...project, meta, incomes, expenses }) : "";
  if (automaticNote) {
    expenses = expenses.map((expense) => {
      if (expense.id !== firstTeamMinistryId) {
        return expense.noteMode === "auto" && isAutoTeamMinistryNote(expense.note)
          ? { ...expense, note: "", noteMode: undefined }
          : expense;
      }
      const shouldUpdate = expense.noteMode === "auto"
        || (expense.noteMode !== "manual" && (!expense.note.trim() || isAutoTeamMinistryNote(expense.note)));
      return shouldUpdate ? { ...expense, note: automaticNote, noteMode: "auto" as const } : expense;
    });
  } else {
    expenses = expenses.map((expense) => expense.noteMode === "auto" && isAutoTeamMinistryNote(expense.note)
      ? { ...expense, note: "", noteMode: undefined }
      : expense);
  }
  return {
    ...project,
    meta,
    duesPerPerson,
    incomes,
    expenses,
    exchangeRatesToKrw,
    updatedAt: new Date().toISOString(),
  };
}
