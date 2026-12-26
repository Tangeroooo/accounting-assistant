import {
  AlertCircle,
  ArrowRight,
  BadgeCheck,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardPaste,
  Crop,
  Download,
  Eye,
  FileImage,
  FileSpreadsheet,
  FolderOpen,
  Fuel,
  LayoutDashboard,
  LoaderCircle,
  Plus,
  ReceiptText,
  RotateCcw,
  RotateCw,
  Save,
  ScanLine,
  Settings,
  SlidersHorizontal,
  Trash2,
  Users,
  WalletCards,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { confirm as confirmDesktop } from "@tauri-apps/plugin-dialog";

import {
  CURRENCY_DEFINITIONS,
  createEmptyProject,
  getCategory,
  type Attachment,
  type CategoryId,
  type CurrencyCode,
  type EventType,
  type Expense,
  type ForeignCurrencyCode,
  type IncomeType,
  type OfflineReceiptHolder,
  type ProjectData,
} from "./types";
import {
  applyDerivedState,
  assignPayerFromExpense,
  expenseContentForEditor,
  expenseForSaveFromEditor,
  expenseTotals,
  incomeTotals,
  isAutoTeamMinistryNote,
  reconciliationSummary,
  settlementSummaries,
  sortAndNumberExpenses,
  summarizeValidationIssues,
  teamMinistryAutoNote,
  validateProject,
} from "./lib/accounting";
import {
  auditBrowserProjectAssets,
  attachmentAbsolutePath,
  backupProjectPackageForUpdate,
  BROWSER_WORKSPACE,
  chooseProjectFile,
  draftWorkspace,
  clearBrowserRecoveryProject,
  importAttachments,
  importClipboardAttachment,
  isTauri,
  loadBrowserRecoveryProject,
  openProjectDocument,
  readAttachmentBytes,
  saveBinaryWithDialog,
  saveBrowserRecoveryProject,
  saveProjectPackage,
  saveProjectPackageAs,
} from "./lib/desktop";
import { mergeAttachmentMigrationResult } from "./lib/attachment-migration-merge";
import { createAccountingWorkbook } from "./lib/excel-export";
import {
  accountingRegionLabel,
  currencyDefinition,
  expenseAmountKrw,
  expenseCurrency,
  formatExpenseAmount,
  formatKrw,
  hasExchangeRateForCurrency,
  isForeignExpense,
  projectAccountingRegion,
  projectExchangeRates,
} from "./lib/currency";
import { attachmentPreviewAsset, attachmentRenderAsset } from "./lib/attachment-assets";
import { buildReceiptBookItems, centeredColumnResizeOffset, cropPictureFrame, DEFAULT_IMAGE_LAYOUT, DEFAULT_RECEIPT_BOOK_SIDE_MARGIN_MM, layoutReceiptBookItems, MAX_RECEIPT_BOOK_SIDE_MARGIN_MM, MIN_RECEIPT_BOOK_SIDE_MARGIN_MM, normalizeReceiptBookSideMarginMm, OFFLINE_INSET_GUIDE_COLOR, offlineHolderDimensionsLabel, offlineHoldersForExpense, offlinePlaceholderLabel, pictureLayoutGeometry, receiptAmountLabel, receiptBookFlowWidthMm, receiptBookTitle, receiptWatermarkDisplayLabel, resizePictureFrame, watermarkFontSizePx, type ReceiptFlowPlacement } from "./lib/receipt-book";
import { createReceiptBookDocx } from "./lib/receipt-docx";
import { createReceiptBookPdf, renderReceiptBookPageCanvases } from "./lib/receipt-pdf";
import { CURRENT_EVENT_TYPE, EVENT_DEFINITIONS, eventCategories, eventCategory, eventDefinition, projectEventType, supportedCategories, supportNoteCategory } from "./lib/event-type";
import { attachmentNeedsImageNormalization, attachmentNeedsImagePreparation, normalizeAttachmentToImages, normalizeProjectAttachmentsToImages } from "./lib/pdf-to-images";
import AppUpdater from "./components/AppUpdater";
import ThemeToggle from "./components/ThemeToggle";
import MoneyInput from "./components/MoneyInput";
import DialogSurface from "./components/DialogSurface";

type ViewId = "overview" | "accounting" | "receipts" | "settlements" | "settings";
type ReceiptExportFormat = "pdf" | "docx";

const RECEIPT_EDITOR_ZOOM_MIN = 0.25;
const RECEIPT_EDITOR_ZOOM_MAX = 1.6;
const RECEIPT_EDITOR_ZOOM_STEP = 0.1;

function nextReceiptEditorZoom(current: number, delta: number) {
  return Math.min(
    RECEIPT_EDITOR_ZOOM_MAX,
    Math.max(RECEIPT_EDITOR_ZOOM_MIN, Math.round((current + delta) * 10) / 10),
  );
}

const navItems: { id: ViewId; label: string; title: string; mark: typeof LayoutDashboard | number }[] = [
  { id: "overview", label: "진행 현황", title: "진행 현황", mark: LayoutDashboard },
  { id: "accounting", label: "회계 입력·검토", title: "회계 입력·검토", mark: 1 },
  { id: "receipts", label: "영수증철 편집", title: "영수증철 편집", mark: 2 },
  { id: "settlements", label: "정산 확인", title: "정산 확인", mark: 3 },
  { id: "settings", label: "프로젝트 설정", title: "프로젝트 설정", mark: Settings },
];

const money = formatKrw;

const EXPENSE_CONTENT_EXAMPLES: Record<CategoryId, string[]> = {
  transport: [
    "버스대절비(서울 → 태안)",
    "선발대 차량 유류비(서울 ↔ 태안)",
    "선발대 차량 톨비(서울 ↔ 태안)",
  ],
  lodging: [
    "물·전기 등 사용료 포함_○○교회 수양관 또는 ○○마을회관",
    "수련원(5인실·6인실·20인실 등)",
  ],
  meals: [
    "사전답사 간식_음료_카모마일*1잔/아메리카노*6잔/라떼*1잔",
    "아침식사 재료 추가구입_탄산음료(1.5L, 1+1)*4묶음/맛김치1kg*2봉지/미역50g/얼음2.5kg*4봉지",
    "팀전체 점심 식사_돈까스*12개/김밥*24개",
  ],
  ministry: [
    "전도물품_초대장100장/직사각형스티커50매/원형스티커10장 제작",
    "마을잔치용품_포장지10m*1개/스카치캔디*2봉/봉투200매입*1묶음/미니약과400g*2봉 외 3개",
    "마을잔치사역_식재료_배추김치10kg*1박스/라면사리110g*12개/냉동오징어500g*1개/쌀5kg*1봉 외 10개",
  ],
  gifts: [
    "사전답사 선물_목사님_과일*2팩",
    "교회선물_키보드페달*1개/케이블5m*1개/케이블3m*2개",
    "목사님 선물_허니스틱3종*30매",
  ],
  teamMinistry: [
    "전도물품_복음팔찌130매(할인 2,330원 포함)",
    "전도물품_쇼핑백40매*3묶음",
    "전도물품_파스5개입*4개*8팩/파스50개입*2개*1팩/파스5개입*1개*2팩",
  ],
  offering: [
    "태안 온누리교회",
    "○○교회 주일예배 감사헌금",
  ],
  misc: [
    "송금 이체수수료",
    "선물구입 퀵비(양재 → 서빙고)",
    "비상약_밴드*1팩/메디폼*1개/골무*1개/타이레놀*2팩/붕대*1포 외 10개",
    "단체보험료_총27명",
  ],
};

/** 26년도 크리스마스 블레싱 공식 양식의 작성 예시입니다. */
const CHRISTMAS_CONTENT_EXAMPLES: Partial<Record<CategoryId, string[]>> = {
  transport: [
    "주유비 (서울 → 파주 → 서울) (네이버 기준 왕복 17,539원)",
    "9인승 차량 렌트(1박 2일, 서울 ↔ 정읍)-차량대여료 315,500원, 반납일 시간연장 6,000원 포함",
    "톨비1 (서울 → 정읍)",
  ],
  lodging: ["○○마을회관 숙박비", "○○교회 숙박비(전기세, 수도료)"],
  meals: [
    "아침식사_식재료 (대파 3,480원, 계란10입 3,400원, 소불고기 12,950원, 김가루 70g 3,200원, 고기손만두 11,100원 외 6건)",
    "점심식사_황태국 (1인당 15,700원)*10명",
    "팀전체 카페 음료(아이스 아메리카노 4,000원*3, 아이스라떼 4,500원*5)",
  ],
  ministry: [
    "성탄공연 물품_의상 및 소품(망토_8,500원*1개/머리띠_6,000원*1개)",
    "교회 데코 물품_교회장식(LED전구_7,000원*2개/트리세트_6,000원*2개/가랜드_7,000원*3개)",
    "선물포장 물품_포장지, 테이프 등(포장지_1,000원*43개/테이프_1,000원*2개/리본_1,000원*4개)",
  ],
  gifts: [
    "어른성도 선물_수면조끼(1개 11,000원)*30개/할인 10,000원",
    "어린이 선물_비타민(1박스 3,000원)*10박스",
    "마을전도용 선물_핸드워시 15개*2,580원",
  ],
  offering: ["○○교회 헌금"],
  misc: [
    "배송비_사역비 3번 귀마개",
    "상비약_멀미약(2,000원*2개), 소화제(3,000원)",
    "단체 보험료_24명",
    "인쇄비_주보제작 100부",
  ],
};

function clipboardImageFile(event: ClipboardEvent) {
  for (const item of Array.from(event.clipboardData?.items ?? [])) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file && (item.type.startsWith("image/") || /\.(?:heic|heif|heics|heifs)$/i.test(file.name))) return file;
  }
  return undefined;
}

function App() {
  const [project, setProject] = useState<ProjectData>(() => {
    if (!isTauri()) return { ...createEmptyProject(CURRENT_EVENT_TYPE), projectDirectory: BROWSER_WORKSPACE };
    const cached = localStorage.getItem("accounting-assistant-project");
    if (!cached) return createEmptyProject(CURRENT_EVENT_TYPE);
    try {
      return applyDerivedState(JSON.parse(cached) as ProjectData);
    } catch {
      return createEmptyProject(CURRENT_EVENT_TYPE);
    }
  });
  const projectRef = useRef(project);
  const persistedSnapshotRef = useRef(JSON.stringify(project));
  const attachmentMigrationRef = useRef("");
  const browserSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [browserReady, setBrowserReady] = useState(isTauri());
  const [projectFilePath, setProjectFilePath] = useState<string | undefined>(() => {
    if (!isTauri()) return undefined;
    return localStorage.getItem("accounting-assistant-project-path") || undefined;
  });
  const [view, setView] = useState<ViewId>("accounting");
  useLayoutEffect(() => {
    if (window.scrollY !== 0) window.scrollTo({ top: 0, behavior: "instant" });
  }, [view]);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [projectOpenBusy, setProjectOpenBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [outputBusy, setOutputBusy] = useState<"excel" | ReceiptExportFormat | null>(null);
  const [receiptExportFormat, setReceiptExportFormat] = useState<ReceiptExportFormat>("pdf");
  const [filesOpen, setFilesOpen] = useState(false);
  const replaceProject = (next: ProjectData) => {
    projectRef.current = next;
    setProject(next);
  };

  useEffect(() => {
    if (!isTauri() || project.projectDirectory) return;
    let active = true;
    void draftWorkspace(project.id).then((directory) => {
      const current = projectRef.current;
      if (active && current.id === project.id && !current.projectDirectory) {
        replaceProject({ ...current, projectDirectory: directory });
      }
    }).catch(() => {
      if (active) setToast("첨부 폴더를 준비하지 못했습니다. 프로젝트 저장 후 첨부해 주세요.");
    });
    return () => { active = false; };
  }, [project.id, project.projectDirectory]);

  const queueBrowserRecoverySave = (next: ProjectData) => {
    const queued = browserSaveQueueRef.current
      .catch(() => undefined)
      .then(() => saveBrowserRecoveryProject(next));
    browserSaveQueueRef.current = queued;
    return queued;
  };

  const persistProjectImmediately = async (next: ProjectData) => {
    const serialized = JSON.stringify(next);
    setSaveState("saving");
    if (!isTauri()) {
      await queueBrowserRecoverySave(next);
    } else if (projectFilePath) {
      await saveProjectPackage(next, projectFilePath);
    } else {
      localStorage.setItem("accounting-assistant-project", serialized);
    }
    persistedSnapshotRef.current = serialized;
    if (JSON.stringify(projectRef.current) === serialized) setSaveState("saved");
  };

  useEffect(() => {
    const serialized = JSON.stringify(project);
    if (!browserReady || projectOpenBusy) return;
    if (isTauri()) localStorage.setItem("accounting-assistant-project", serialized);
    if (!isTauri()) {
      if (serialized === persistedSnapshotRef.current) return;
      setSaveState("saving");
      const timer = window.setTimeout(async () => {
        try {
          await queueBrowserRecoverySave(project);
          persistedSnapshotRef.current = serialized;
          if (JSON.stringify(projectRef.current) === serialized) setSaveState("saved");
        } catch {
          setSaveState("error");
        }
      }, 900);
      return () => window.clearTimeout(timer);
    }
    if (!projectFilePath || serialized === persistedSnapshotRef.current) return;
    setSaveState("saving");
    const timer = window.setTimeout(async () => {
      try {
        await saveProjectPackage(project, projectFilePath);
        persistedSnapshotRef.current = serialized;
        setSaveState("saved");
      } catch {
        setSaveState("error");
      }
    }, 1400);
    return () => window.clearTimeout(timer);
  }, [browserReady, project, projectFilePath, projectOpenBusy]);

  useEffect(() => {
    if (isTauri() || saveState !== "saving") return;
    const warnBeforeReload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeReload);
    return () => window.removeEventListener("beforeunload", warnBeforeReload);
  }, [saveState]);

  useEffect(() => {
    if (isTauri()) return;
    void (async () => {
      try {
        const recovered = await loadBrowserRecoveryProject();
        if (recovered) {
          const next = applyDerivedState(recovered);
          const assetAudit = await auditBrowserProjectAssets(next);
          persistedSnapshotRef.current = JSON.stringify(next);
          replaceProject(next);
          setSaveState("saved");
          if (assetAudit.missingPaths.length > 0) {
            setToast(`자동 복구본에서 첨부 이미지 ${assetAudit.missingPaths.length}개를 찾지 못했습니다. 마지막 .barun 백업을 다시 열어 주세요.`);
          }
        }
      } catch {
        setToast("이전 자동 복구본을 읽지 못했습니다. 새 프로젝트로 시작합니다.");
      } finally {
        setBrowserReady(true);
      }
    })();
  }, []);

  useEffect(() => {
    if (projectFilePath) localStorage.setItem("accounting-assistant-project-path", projectFilePath);
    else localStorage.removeItem("accounting-assistant-project-path");
  }, [projectFilePath]);

  const attachmentMigrationSignature = useMemo(() => [
    ...project.expenses.flatMap((expense) => expense.attachments),
    ...project.categoryEvidence.flatMap((evidence) => evidence.attachments),
  ]
    .filter(attachmentNeedsImagePreparation)
    .map((attachment) => attachment.relativePath)
    .sort()
    .join("|"), [project.expenses, project.categoryEvidence]);

  useEffect(() => {
    if (!browserReady || !project.projectDirectory || !attachmentMigrationSignature) return;
    const migrationKey = `${project.id}:${project.projectDirectory}:${attachmentMigrationSignature}`;
    if (attachmentMigrationRef.current === migrationKey) return;
    attachmentMigrationRef.current = migrationKey;
    setSaveState("saving");
    void (async () => {
      const migrationSource = project;
      const result = await normalizeProjectAttachmentsToImages(migrationSource);
      if (attachmentMigrationRef.current !== migrationKey) return;
      const convertedFileCount = result.convertedPdfCount + result.convertedHeifCount;
      const changedAttachmentCount = result.preparedAttachmentCount;
      const next = applyDerivedState(mergeAttachmentMigrationResult(
        migrationSource,
        result.project,
        projectRef.current,
      ));
      if (changedAttachmentCount > 0) replaceProject(next);
      try {
        if (changedAttachmentCount > 0) await persistProjectImmediately(next);
        else setSaveState("saved");
      } catch {
        setSaveState("error");
      }
      if (result.failures.length > 0) {
        setToast(`첨부 이미지 변환 실패: ${result.failures[0]}`);
      } else if (convertedFileCount > 0) {
        const convertedKinds = [
          result.convertedPdfCount > 0 ? `PDF ${result.convertedPdfCount}개` : "",
          result.convertedHeifCount > 0 ? `HEIF ${result.convertedHeifCount}개` : "",
        ].filter(Boolean).join("·");
        const message = `기존 ${convertedKinds}를 ${result.generatedImageCount}개 이미지로 바꾸고 프로젝트에 다시 저장했습니다.`;
        setToast((current) => current ? `${current} ${message}` : message);
      } else if (result.generatedPreviewCount > 0) {
        // 파일을 연 직후의 행사 안내를 덮어쓰지 않는다.
        setToast((current) => current ?? `대용량 첨부 ${result.generatedPreviewCount}개의 빠른 미리보기를 준비했습니다. 원본은 그대로 보존됩니다.`);
      }
    })();
  }, [attachmentMigrationSignature, browserReady, project.id, project.projectDirectory, projectFilePath]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const issues = useMemo(() => validateProject(project), [project]);
  const totals = useMemo(
    () => expenseTotals(project.expenses, projectExchangeRates(project)),
    [project.expenses, project.exchangeRatesToKrw],
  );
  const incomes = useMemo(() => incomeTotals(project), [project]);
  const settlements = useMemo(() => settlementSummaries(project), [project]);

  const updateProject = (updater: (current: ProjectData) => ProjectData) => {
    const next = applyDerivedState(updater(projectRef.current));
    replaceProject(next);
    setSaveState("idle");
    return next;
  };

  const openExpenseEditor = (expense: Expense) => {
    setToast(null);
    setEditingExpense(expense);
  };

  const handleExpenseSave = async (expense: Expense, payerName?: string) => {
    const current = projectRef.current;
    const assigned = assignPayerFromExpense(current.people, expense, payerName);
    const next = applyDerivedState({
      ...current,
      people: assigned.people,
      expenses: current.expenses.some((item) => item.id === assigned.expense.id)
        ? current.expenses.map((item) => item.id === assigned.expense.id ? assigned.expense : item)
        : [...current.expenses, assigned.expense],
    });
    replaceProject(next);
    try {
      await persistProjectImmediately(next);
      setEditingExpense(null);
      setToast("지출 내역과 첨부 이미지를 이 기기에 저장했습니다.");
      return true;
    } catch (error) {
      setSaveState("error");
      setToast(error instanceof Error ? error.message : "지출 내역을 저장하지 못했습니다. 다시 시도해 주세요.");
      return false;
    }
  };

  const handleSave = async () => {
    setProjectOpenBusy(true);
    setSaveState("saving");
    try {
      if (!projectFilePath) {
        const saved = await saveProjectPackageAs(project, `${project.meta.teamName || "새 회계 프로젝트"}.barun`);
        if (!saved) { setSaveState("idle"); return; }
        const next = applyDerivedState(saved.project);
        persistedSnapshotRef.current = JSON.stringify(next);
        replaceProject(next);
        setProjectFilePath(saved.packagePath);
      } else {
        await saveProjectPackage(project, projectFilePath);
        persistedSnapshotRef.current = JSON.stringify(project);
      }
      setSaveState("saved");
      setToast("이미지를 포함한 .barun 프로젝트를 저장했습니다.");
    } catch (error) {
      setSaveState("error");
      setToast(error instanceof Error ? error.message : "저장하지 못했습니다.");
    } finally {
      setProjectOpenBusy(false);
    }
  };

  const handleOpen = async () => {
    setProjectOpenBusy(true);
    try {
      const path = await chooseProjectFile();
      if (!path) return;
      await flushBeforeSwitch();
      const opened = await openProjectDocument(path);
      const next = applyDerivedState(opened.project);
      persistedSnapshotRef.current = JSON.stringify(next);
      replaceProject(next);
      setProjectFilePath(opened.packagePath);
      if (!isTauri()) await queueBrowserRecoverySave(next);
      setView("accounting");
      setSaveState("saved");
      // 행사 구분이 없던 기존 파일은 활동 기간으로 양식을 정했으므로 무엇으로 열었는지 알려 준다.
      if (!opened.project.meta.eventType) setToast(`${eventDefinition(projectEventType(next)).label} 양식으로 열었습니다. 다르면 프로젝트 설정에서 바꿔 주세요.`);
      else setToast(opened.sourceFormat === "barun" ? "이미지가 포함된 .barun 프로젝트를 열었습니다." : "기존 JSON 프로젝트를 열었습니다. 다음 저장 시 .barun으로 전환됩니다.");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "프로젝트를 열지 못했습니다.");
    } finally {
      setProjectOpenBusy(false);
    }
  };

  async function flushBeforeSwitch() {
    if (isTauri() && projectFilePath) {
      await saveProjectPackage(projectRef.current, projectFilePath);
    } else if (!isTauri()) {
      await browserSaveQueueRef.current.catch(() => undefined);
    }
  }

  const handleNew = async () => {
    const hasEntries = project.expenses.length || project.incomes.length || project.people.length ||
      project.categoryEvidence.length || project.duesPerPerson || Object.entries(project.meta).some(
        ([key, value]) => key === "accountingRegion" ? value === "overseas" : key !== "eventType" && Boolean(value),
      );
    setProjectOpenBusy(true);
    try {
      if (hasEntries) {
        const message = "새 장부를 열까요? 현재 장부를 다시 사용하려면 먼저 .barun 파일로 저장해 두세요.";
        const confirmed = isTauri() ? await confirmDesktop(message, { title: "새 프로젝트" }) : window.confirm(message);
        if (!confirmed) return;
      }
      await flushBeforeSwitch();
      const next = createEmptyProject(CURRENT_EVENT_TYPE);
      if (!isTauri()) {
        await clearBrowserRecoveryProject();
        next.projectDirectory = BROWSER_WORKSPACE;
      }
      attachmentMigrationRef.current = "";
      persistedSnapshotRef.current = JSON.stringify(next);
      replaceProject(next);
      setProjectFilePath(undefined);
      setView("accounting");
      setSaveState("idle");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "새 프로젝트를 열지 못했습니다.");
    } finally {
      setProjectOpenBusy(false);
    }
  };

  const handleExcelExport = async () => {
    setOutputBusy("excel");
    try {
      const bytes = await createAccountingWorkbook(project);
      const name = projectEventType(project) === "christmas-blessing-2026"
        ? `2026 크리스마스블레싱_회계보고서_${project.meta.teamName || "팀"}.xlsx`
        : `26년 ${project.meta.community || "공동체"} ${accountingRegionLabel(project)} 회계보고서-${project.meta.teamName || "팀"}.xlsx`;
      const path = await saveBinaryWithDialog(bytes, name);
      if (path !== null) setToast("원본 템플릿을 보존한 Excel 파일을 만들었습니다.");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Excel 파일을 만들지 못했습니다.");
    } finally { setOutputBusy(null); }
  };

  const handleReceiptExport = async () => {
    const format = receiptExportFormat;
    setOutputBusy(format);
    try {
      const bytes = format === "pdf"
        ? await createReceiptBookPdf(project)
        : await createReceiptBookDocx(project);
      const extension = format === "pdf" ? "pdf" : "docx";
      const name = `${project.meta.community || "공동체"}-${project.meta.teamName || "팀"}-영수증철.${extension}`;
      const path = await saveBinaryWithDialog(bytes, name, format);
      if (path !== null) setToast(`편집한 배치대로 영수증철 ${format === "pdf" ? "PDF" : "Word 문서"}를 저장했습니다.`);
    } catch (error) {
      setToast(error instanceof Error ? error.message : `영수증철 ${format === "pdf" ? "PDF" : "Word 문서"}를 만들지 못했습니다.`);
    } finally { setOutputBusy(null); }
  };

  if (!browserReady) return <div className="web-loading"><LoaderCircle className="spin" size={28} /><strong>불러오는 중</strong></div>;


  return (
    <div className={`app-shell${view === "receipts" ? " receipt-workspace" : ""}${filesOpen ? " files-open" : ""}`} aria-busy={projectOpenBusy} inert={projectOpenBusy}>
      <aside className="sidebar no-print">
        <div className="brand">
          <img className="brand-mark" src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" width={28} height={28} />
          <strong>아웃리치 회계</strong>
        </div>
        <div className="project-status">
          <button className="project-switcher" aria-label={`${project.meta.teamName || "새 회계 프로젝트"} 설정`} title="프로젝트 설정" onClick={() => setView("settings")}>
            <span><strong>{project.meta.teamName || "새 회계 프로젝트"}</strong><small>{[eventDefinition(projectEventType(project)).shortLabel, project.meta.community].filter(Boolean).join(" · ")}</small></span>
            <ChevronRight size={16} />
          </button>
          <BalanceSummary project={project} />
        </div>
        <nav>
          {navItems.map(({ id, label, mark: Mark }) => (
            <button key={id} className={view === id ? "active" : ""} title={typeof Mark === "number" ? `${Mark}. ${label}` : label} aria-current={view === id ? "page" : undefined} onClick={() => setView(id)}>
              {typeof Mark === "number" ? <span><i>{Mark}.</i> {label}</span> : <><Mark size={16} /><span>{label}</span></>}
              {id === "accounting" && issues.length > 0 && <em title={`확인할 항목 ${issues.length}건`}>{issues.length}</em>}
            </button>
          ))}
        </nav>
        <div id="deliverables" className="deliverables" role="group" aria-label="제출 파일">
          <span className="group-label">제출 파일</span>
          <button className="button" onClick={handleExcelExport} disabled={outputBusy !== null} title={issues.some((issue) => issue.severity === "error") ? "검토 중인 상태도 중간 확인용 회계보고서 Excel 파일로 저장할 수 있습니다." : undefined}><FileSpreadsheet size={16} /> {outputBusy === "excel" ? "회계보고서 생성 중" : "회계보고서 저장"}</button>
          <ReceiptExportControl format={receiptExportFormat} onFormatChange={setReceiptExportFormat} onExport={handleReceiptExport} busy={outputBusy} disabled={outputBusy !== null || project.expenses.length === 0} />
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar no-print">
          <h1>{navItems.find((item) => item.id === view)!.title}</h1>
          <button className="button files-toggle" aria-expanded={filesOpen} aria-controls="project-files deliverables" onClick={() => setFilesOpen(!filesOpen)}>저장·제출 <ChevronDown size={16} /></button>
          <div id="project-files" className="top-actions">
            {!isTauri() && <span className={`web-local-badge ${saveState === "error" ? "error" : ""}`}>
              {saveState === "error" ? <AlertCircle size={14} /> : saveState === "saving" ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}
              {saveState === "error" ? "자동 저장 확인 필요" : saveState === "saving" ? "저장 중" : "이 기기에 저장됨"}
            </span>}
            <button className="button ghost" onClick={handleNew} disabled={projectOpenBusy}><Plus size={17} /> 새 프로젝트</button>
            <button className="button ghost" aria-label={projectOpenBusy ? undefined : ".barun 열기"} title=".barun 파일 열기" onClick={handleOpen} disabled={projectOpenBusy}>
              {projectOpenBusy ? <LoaderCircle className="spin" size={17} /> : <FolderOpen size={17} />}
              {projectOpenBusy ? "여는 중" : "열기"}
            </button>
            <button className="button backup" aria-label={isTauri() ? undefined : ".barun 백업 저장"} title={isTauri() ? undefined : ".barun 파일로 백업 저장"} onClick={handleSave} disabled={saveState === "saving" || projectOpenBusy}>
              {saveState === "saving" ? <LoaderCircle className="spin" size={17} /> : saveState === "saved" ? <Check size={17} /> : <Save size={17} />}
              {!isTauri() ? "백업 저장" : !projectFilePath ? "프로젝트 저장" : saveState === "saving" ? "자동 저장 중" : saveState === "saved" ? "자동 저장됨" : saveState === "error" ? "저장 다시 시도" : "지금 저장"}
            </button>
            <ThemeToggle />
            {isTauri() && <AppUpdater beforeInstall={async () => {
              setSaveState("saving");
              let savedProject = project;
              let savedPath = projectFilePath;
              if (!savedPath) {
                const saved = await saveProjectPackageAs(project, `${project.meta.teamName || "새 회계 프로젝트"}.barun`);
                if (!saved) {
                  setSaveState("idle");
                  throw new Error("프로젝트 저장이 취소되었습니다.");
                }
                savedProject = applyDerivedState(saved.project);
                savedPath = saved.packagePath;
                if (!savedPath) throw new Error("업데이트 전 프로젝트 파일 경로를 확인하지 못했습니다.");
                replaceProject(savedProject);
                setProjectFilePath(savedPath);
              } else {
                await saveProjectPackage(project, savedPath);
              }
              await backupProjectPackageForUpdate(savedPath);
              const serialized = JSON.stringify(savedProject);
              localStorage.setItem("accounting-assistant-project", serialized);
              persistedSnapshotRef.current = serialized;
              setSaveState("saved");
            }} />}
          </div>
        </header>

        {view === "overview" && (
          <Overview project={project} totals={totals} issues={issues} setView={setView} setEditingExpense={openExpenseEditor} />
        )}
        {view === "accounting" && <AccountingView key={project.id} project={project} incomes={incomes} totals={totals} issues={issues} updateProject={updateProject} onAdd={() => openExpenseEditor(newExpense(project))} onEdit={openExpenseEditor} onDelete={(id) => updateProject((current) => ({ ...current, expenses: current.expenses.filter((expense) => expense.id !== id) }))} />}
        {view === "receipts" && <ReceiptBookView project={project} updateProject={updateProject} onEditExpense={openExpenseEditor} exportFormat={receiptExportFormat} onExportFormatChange={setReceiptExportFormat} onExport={handleReceiptExport} outputBusy={outputBusy} />}
        {view === "settlements" && <SettlementView project={project} summaries={settlements} updateProject={updateProject} />}
        {view === "settings" && (
          <SettingsView project={project} projectFilePath={projectFilePath} updateProject={updateProject} />
        )}
      </main>

      {editingExpense && (
        <ExpenseEditor
          project={project}
          expense={editingExpense}
          updateProject={updateProject}
          onToast={setToast}
          feedback={toast}
          onClose={() => setEditingExpense(null)}
          onSave={handleExpenseSave}
        />
      )}
      {toast && !editingExpense && <div role="status" className="toast no-print"><BadgeCheck size={18} />{toast}</div>}
    </div>
  );
}

function Overview({ project, totals, issues, setView, setEditingExpense }: {
  project: ProjectData;
  totals: ReturnType<typeof expenseTotals>;
  issues: ReturnType<typeof validateProject>;
  setView: (view: ViewId) => void;
  setEditingExpense: (expense: Expense) => void;
}) {
  const { income, expense, returnAmount, difference } = reconciliationSummary(project);
  const categories = eventCategories(projectEventType(project));
  const largestAmount = Math.max(0, ...categories.map((category) => totals.byCategory[category.id]));
  const reviewIssues = useMemo(() => errorsFirst(summarizeValidationIssues(project, issues)), [project, issues]);
  const incomeRows = [
    { label: "회비", amount: income.dues },
    { label: "팀별사역지원금", amount: income.teamSupport },
    { label: "재정플로잉", amount: income.flowing },
  ];
  return (
    <section className="page page-overview">
      <section className="statement">
        <div className="block-heading"><h2>수입과 지출</h2><div>
          <button className="text-button" onClick={() => setView("accounting")}>전체 내역 <ArrowRight size={16} /></button>
          <button className="button accent" onClick={() => setEditingExpense(newExpense(project))}><Plus size={16} /> 지출 등록</button>
        </div></div>
          <div className="statement-sides">
          <div className="statement-side"><h3>수입</h3>
            <dl className="statement-rows">{incomeRows.map((row, index) => <div key={row.label} className={row.amount ? "" : "zero"}><dt><i>{index + 1}.</i> {row.label}</dt><dd>{money(row.amount)}</dd></div>)}</dl>
            <dl className="statement-total"><div><dt>총수입</dt><dd>{money(income.total)}</dd></div></dl>
          </div>
          <div className="statement-side"><h3>지출</h3>
            <dl className="statement-rows">{categories.map((category) => {
              const amount = totals.byCategory[category.id];
              return <div key={category.id} className={amount ? "" : "zero"}><dt><i>{category.number}.</i> {category.label}</dt><dd><span className="share" aria-hidden="true"><i style={{ width: `${largestAmount ? amount / largestAmount * 100 : 0}%` }} /></span>{money(amount)}</dd></div>;
            })}</dl>
            <dl className="statement-total"><div><dt>총지출</dt><dd>{money(expense.total)}</dd></div><div><dt>환입액</dt><dd>{money(returnAmount)}</dd></div></dl>
          </div>
        </div>
        <div className={`statement-result ${balanceTone(project, difference)}`}><span>차액</span><strong>{money(difference)}</strong><BalanceStatus project={project} difference={difference} /></div>
      </section>
      <section className="checklist">
        <div className="block-heading"><h2>지금 확인할 것 {reviewIssues.length > 0 && <span>{issues.length}건</span>}</h2></div>
        <IssueList issues={reviewIssues.slice(0, 3)} brief />
        {reviewIssues.length === 0 && <div className="empty-state compact"><strong>{project.expenses.length ? "자동 검토를 통과했습니다" : "검토할 지출이 없습니다"}</strong>{project.expenses.length > 0 && <span>출력 전 원본 영수증 순서만 확인하세요.</span>}</div>}
        {reviewIssues.length > 3 && <button className="button full-link" onClick={() => setView("accounting")}>전체 보기</button>}
      </section>
    </section>
  );
}

const hasStarted = (project: ProjectData) => project.expenses.length > 0 || incomeTotals(project).total > 0;
const balanceTone = (project: ProjectData, difference: number) => !hasStarted(project) ? "not-started" : difference === 0 ? "balanced" : "unbalanced";

function BalanceStatus({ project, difference }: { project: ProjectData; difference: number }) {
  if (!hasStarted(project)) return <em className="balance-status">검산 전</em>;
  return <em className="balance-status">{difference === 0 ? <><Check size={16} /> 일치</> : <><AlertCircle size={16} /> 확인 필요</>}</em>;
}

/** 어느 화면에서나 보이는 검산식. 차액이 0원이 되는 것이 이 앱의 목표다. */
function BalanceSummary({ project }: { project: ProjectData }) {
  const { income, expense, returnAmount, difference } = reconciliationSummary(project);
  if (!hasStarted(project)) return null;
  return <section className={`balance ${balanceTone(project, difference)}`} aria-label="검산">
    <dl>
      <div><dt>총수입</dt><dd>{money(income.total)}</dd></div>
      <div><dt><i>−</i> 총지출</dt><dd>{money(expense.total)}</dd></div>
      <div><dt><i>−</i> 환입액</dt><dd>{money(returnAmount)}</dd></div>
    </dl>
    <div className="balance-result"><span>차액</span><strong>{money(difference)}</strong><BalanceStatus project={project} difference={difference} /></div>
  </section>;
}

/** 제출을 막는 오류를 주의보다 먼저 보여 준다. 같은 등급 안에서는 검토 순서를 지킨다. */
const errorsFirst = (issues: ReturnType<typeof summarizeValidationIssues>) => [
  ...issues.filter((issue) => issue.severity === "error"),
  ...issues.filter((issue) => issue.severity !== "error"),
];

function IssueList({ issues, brief = false }: { issues: ReturnType<typeof summarizeValidationIssues>; brief?: boolean }) {
  return <ul className="issue-list">{issues.map((issue) => <li key={issue.id} className={issue.severity}>
    <span className="severity">{issue.severity === "error" ? "오류" : "주의"}</span>
    <div><strong>{issue.title}</strong>{!brief && <p>{issue.detail}</p>}</div>
    {(issue.targetSummary || issue.count > 1) && <p className="issue-target-summary">{issue.targetSummary ?? `${issue.count}건`}</p>}
  </li>)}</ul>;
}

function AccountingView({ project, incomes, totals, issues, updateProject, onAdd, onEdit, onDelete }: {
  project: ProjectData;
  incomes: ReturnType<typeof incomeTotals>;
  totals: ReturnType<typeof expenseTotals>;
  issues: ReturnType<typeof validateProject>;
  updateProject: (updater: (project: ProjectData) => ProjectData) => void;
  onAdd: () => void;
  onEdit: (expense: Expense) => void;
  onDelete: (id: string) => void;
}) {
  const [filter, setFilter] = useState<CategoryId | "all">("all");
  const [incomeExpanded, setIncomeExpanded] = useState(false);
  const [reviewExpanded, setReviewExpanded] = useState(false);
  const reviewIssues = useMemo(() => errorsFirst(summarizeValidationIssues(project, issues)), [project, issues]);
  const errorIssueCount = issues.filter((item) => item.severity === "error").length;
  const warningIssueCount = issues.filter((item) => item.severity === "warning").length;
  const errorGroupCount = reviewIssues.filter((item) => item.severity === "error").length;
  const warningGroupCount = reviewIssues.filter((item) => item.severity === "warning").length;
  const expenses = project.expenses.filter((expense) => filter === "all" || expense.category === filter);
  const reconciliation = reconciliationSummary(project);
  const eventType = projectEventType(project);
  const categories = eventCategories(eventType);
  const supportedLabel = supportedCategories(eventType).map((id) => {
    const category = eventCategory(eventType, id);
    return `${category.number}. ${category.label}`;
  }).join(" · ");
  const supportExcess = Math.max(
    reconciliation.supportedAmount - reconciliation.income.teamSupport,
    0,
  );
  const setIncomeAmount = (type: Exclude<IncomeType, "dues">, amount: number) => updateProject((current) => {
    const existing = current.incomes.find((item) => item.type === type);
    if (existing) {
      return {
        ...current,
        incomes: current.incomes
          .map((item) => item.id === existing.id ? { ...item, amount } : item)
          .filter((item, index, items) => item.type !== type || items.findIndex((candidate) => candidate.type === type) === index),
      };
    }
    return { ...current, incomes: [...current.incomes, { id: crypto.randomUUID(), type, amount, receivedAt: "", memo: "" }] };
  });
  const otherIncomes = [
    { type: "teamSupport" as const, title: "팀별사역지원금", amount: incomes.teamSupport },
    { type: "flowing" as const, title: "재정플로잉", amount: incomes.flowing },
  ];
  const commonExchangeRates = projectExchangeRates(project);
  const usedForeignCurrencies = (["INR", "JPY"] as ForeignCurrencyCode[]).filter((currency) =>
    project.expenses.some((expense) => expenseCurrency(expense) === currency),
  );
  const setCommonExchangeRate = (currency: ForeignCurrencyCode, rate: number) => updateProject((current) => ({
    ...current,
    exchangeRatesToKrw: {
      ...current.exchangeRatesToKrw,
      [currency]: rate > 0 ? rate : undefined,
    },
  }));
  const showReview = project.expenses.length > 0 || project.incomes.length > 0 || incomes.total > 0;
  const expenseGroups = categories
    .map((category) => ({ category, items: expenses.filter((expense) => expense.category === category.id) }))
    .filter((group) => group.items.length > 0);
  const issuesByExpense = useMemo(() => {
    const grouped = new Map<string, typeof issues>();
    for (const issue of issues) if (issue.expenseId) grouped.set(issue.expenseId, [...(grouped.get(issue.expenseId) ?? []), issue]);
    return grouped;
  }, [issues]);
  const krwOnly = usedForeignCurrencies.length === 0;
  const expenseYears = [...new Set(project.expenses.map((expense) => expense.date.slice(0, 4)).filter(Boolean))];
  const ledgerDate = (date: string) => (expenseYears.length === 1 ? date.slice(5) : date).replaceAll("-", ".");
  return <section className="page accounting-page">
    <div className="ledger-summaries">
      <div className="ledger-summary-toggles">
        <button type="button" className="summary-toggle" aria-label={`수입 관리 ${incomeExpanded ? "접기" : "펼치기"}`} aria-expanded={incomeExpanded} aria-controls="income-management-content" onClick={() => setIncomeExpanded(!incomeExpanded)}>
          <strong>수입 관리</strong><span className="summary-value">총 {money(incomes.total)}</span><ChevronDown className="chevron" size={16} />
        </button>
        {showReview && <button type="button" className="summary-toggle" aria-label={`자동 검토 ${reviewExpanded ? "접기" : "펼치기"}`} aria-expanded={reviewExpanded} aria-controls="automatic-review-content" onClick={() => setReviewExpanded(!reviewExpanded)}>
          <strong>자동 검토</strong>
          <span className="severity-summary">{errorGroupCount === 0 && warningGroupCount === 0 ? <span className="clear">이상 없음</span> : <>
            {errorGroupCount > 0 && <span className="error">오류 {errorIssueCount}</span>}
            {warningGroupCount > 0 && <span className="warning">주의 {warningIssueCount}</span>}
          </>}</span><ChevronDown className="chevron" size={16} />
        </button>}
      </div>
      <section id="income-management-content" aria-label="수입 관리" className="ledger-summary-body" hidden={!incomeExpanded}>
        <div className="income-inputs"><div className="dues-equation"><label><span>1인당 회비</span><div><MoneyInput value={project.duesPerPerson} onChange={(value) => updateProject((current) => ({ ...current, duesPerPerson: value }))} /><em>원</em></div></label><b>×</b><label><span>인원수</span><div><input type="number" min="0" value={project.meta.headcount || ""} onChange={(event) => updateProject((current) => ({ ...current, meta: { ...current.meta, headcount: Math.max(0, Number(event.target.value) || 0) } }))} /><em>명</em></div></label><b>=</b><div className="dues-result"><span>회비 합계</span><strong>{money(incomes.dues)}</strong></div></div>
        <div className="other-income-grid">{otherIncomes.map((source) => <label key={source.type}><span>{source.title}</span><div><MoneyInput value={source.amount} onChange={(value) => setIncomeAmount(source.type, value)} /><em>원</em></div></label>)}</div></div>
        <div className={`support-return-card ${supportExcess > 0 ? "funded" : reconciliation.returnAmount > 0 ? "returning" : "used"}`}><h3>팀별사역지원금 사용 현황</h3><dl>
          <div><dt>팀별사역지원금</dt><dd>{money(reconciliation.income.teamSupport)}</dd></div>
          <div><dt><i>−</i> {supportedLabel}</dt><dd>{money(reconciliation.supportedAmount)}</dd></div>
          <div className="support-return-result"><dt>환입액</dt><dd>{money(reconciliation.returnAmount)}</dd></div>
          {supportExcess > 0 && <div><dt>팀회비 자동 충당</dt><dd>{money(supportExcess)}</dd></div>}
        </dl></div>
      </section>
      {showReview && <section id="automatic-review-content" aria-label="자동 검토" className="ledger-summary-body" hidden={!reviewExpanded}>
        <IssueList issues={reviewIssues} />
        {reviewIssues.length === 0 && <div className="empty-state compact"><strong>자동 검토를 통과했습니다</strong></div>}
      </section>}
    </div>
    {usedForeignCurrencies.length > 0 && <section className="panel common-exchange-panel compact-exchange" aria-label="공통 환율">
      <h2>공통 환율</h2>
      <div className="common-exchange-grid">{usedForeignCurrencies.map((currency) => {
        const definition = currencyDefinition(currency);
        const expenseCount = project.expenses.filter((expense) => expenseCurrency(expense) === currency).length;
        return <label className="common-exchange-rate" key={currency}>
          <span className="currency-mark">{definition.symbol}</span>
          <span className="currency-name"><strong>{definition.label}</strong><small>{currency} · {expenseCount}건</small></span>
          <span className="exchange-equation"><b>1 {definition.unitLabel}</b><i>=</i><MoneyInput aria-label={`${definition.label} 공통 원화 환율`} value={commonExchangeRates[currency] ?? 0} placeholder="환율" onChange={(value) => setCommonExchangeRate(currency, value)} /><em>원</em></span>
        </label>;
      })}</div>
    </section>}
    <div className="ledger-bar">
      <h2>지출 내역</h2>
      <button className="button accent" onClick={onAdd}><Plus size={16} /> 지출 등록</button>
      {project.expenses.length > 0 && <div className="filter-strip no-print">
        <button className={filter === "all" ? "active" : ""} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>전체 <b>{project.expenses.length}</b></button>
        {categories.map((category) => {
          const count = project.expenses.filter((expense) => expense.category === category.id).length;
          return <button key={category.id} className={`${filter === category.id ? "active" : ""}${count ? "" : " zero"}`} aria-pressed={filter === category.id} onClick={() => setFilter(category.id)}>{category.label} <b>{count}</b></button>;
        })}
      </div>}
    </div>
    {project.expenses.length === 0 ? <div className="ledger-welcome">
      <strong>첫 지출을 등록하세요</strong>
      <EventTypeField project={project} updateProject={updateProject} showLabel />
    </div> : <div className="table-panel"><table className={`ledger-table${krwOnly ? " krw-only" : ""}`}>
      <thead><tr>
        <th className="number">번호</th><th className="date">날짜{expenseYears.length === 1 && <small> {expenseYears[0]}</small>}</th><th className="content">내용</th><th className="review">검토</th><th className="evidence">증빙</th><th className="payer">내부 정산</th><th className="amount">결제 금액</th><th className="converted">원화 환산</th>
        <th className="actions"><button className="ledger-table-add no-print" aria-label="표에서 지출 등록" title="지출 등록" onClick={onAdd}><Plus size={16} /></button></th>
      </tr></thead>
      {expenseGroups.map(({ category, items }) => <tbody key={category.id}>
        <tr className="ledger-group">
          <th colSpan={6} scope="rowgroup"><strong>{category.number}. {category.label}</strong> {category.id === "teamMinistry" && <span>팀별사역지원금 사용액</span>}</th>
          <td className="amount">{krwOnly && money(totals.byCategory[category.id])}</td><td className="converted">{money(totals.byCategory[category.id])}</td><td />
        </tr>
        {items.map((expense) => {
          const person = project.people.find((item) => item.id === expense.payerId);
          const currency = expenseCurrency(expense);
          const foreign = isForeignExpense(expense);
          const hasRate = hasExchangeRateForCurrency(currency, commonExchangeRates);
          const rate = currency === "KRW" ? undefined : commonExchangeRates[currency];
          const convertedAmount = expenseAmountKrw(expense, commonExchangeRates);
          const rowIssues = issuesByExpense.get(expense.id) ?? [];
          const rowSeverity = rowIssues.some((issue) => issue.severity === "error") ? "error" : "warning";
          return <tr key={expense.id} className="editable-row" title="클릭하여 지출 수정" onClick={() => onEdit(expense)}>
            <td className="number">{expense.receiptNumber}</td>
            <td className="date">{ledgerDate(expense.date)}</td>
            <td className="content"><strong>{expenseContentForEditor(expense)}</strong>{expense.note && <span>{expense.note}</span>}</td>
            <td className="review">{rowIssues.length > 0 && <span className={rowSeverity} title={rowIssues.map((issue) => issue.title).join("\n")}>{rowSeverity === "error" ? "오류" : "주의"}{rowIssues.length > 1 && ` ${rowIssues.length}`}</span>}</td>
            <td className="evidence">{expense.receiptMode === "offline-original" ? "실물 원본" : `온라인 ${expense.attachments.length}`}</td>
            <td className="payer">{expense.paymentSource === "personal" ? <span className={expense.settlementStatus === "settled" ? "" : "pending"}>{person?.name || "미지정"} · {expense.settlementStatus === "settled" ? "완료" : "정산 전"}</span> : <span className="muted">팀비</span>}</td>
            <td className="amount"><strong>{formatExpenseAmount(expense)}</strong></td>
            <td className="converted">{foreign ? <><strong className={hasRate ? "" : "missing"}>{hasRate ? `= ${money(convertedAmount)}` : "환율 입력 필요"}</strong></> : <strong>{money(convertedAmount)}</strong>}</td>
            <td className="actions"><button aria-label="수정" onClick={(event) => { event.stopPropagation(); onEdit(expense); }}>수정</button><button aria-label="삭제" className="danger" onClick={(event) => { event.stopPropagation(); onDelete(expense.id); }}><Trash2 size={16} /></button></td>
          </tr>;
        })}
      </tbody>)}
      {expenses.length === 0 && <tbody><tr><td colSpan={9}><div className="empty-state"><strong>등록된 지출이 없습니다</strong></div></td></tr></tbody>}
      <tfoot><tr><th colSpan={6}>총지출</th><td className="amount">{krwOnly && money(totals.total)}</td><td className="converted">{money(totals.total)}</td><td /></tr></tfoot>
    </table></div>}
  </section>;
}

function ReceiptBookView({ project, updateProject, onEditExpense, exportFormat, onExportFormatChange, onExport, outputBusy }: { project: ProjectData; updateProject: (updater: (project: ProjectData) => ProjectData) => void; onEditExpense: (expense: Expense) => void; exportFormat: ReceiptExportFormat; onExportFormatChange: (format: ReceiptExportFormat) => void; onExport: () => void; outputBusy: "excel" | ReceiptExportFormat | null }) {
  const [selectedAttachmentId, setSelectedAttachmentId] = useState<string | null>(null);
  const [selectedOfflineHolderId, setSelectedOfflineHolderId] = useState<string | null>(null);
  const [croppingAttachmentId, setCroppingAttachmentId] = useState<string | null>(null);
  const [previewFormat, setPreviewFormat] = useState<ReceiptExportFormat | null>(null);
  const [fuelPasteArmed, setFuelPasteArmed] = useState(false);
  const [fuelPasteStatus, setFuelPasteStatus] = useState("");
  const [fuelEvidenceBusy, setFuelEvidenceBusy] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const [fitZoom, setFitZoom] = useState(1);
  const [manualZoom, setManualZoom] = useState<number | null>(null);
  const editorZoom = manualZoom ?? fitZoom;
  const hasExpenses = project.expenses.length > 0;
  useEffect(() => {
    const stage = stageRef.current;
    if (!hasExpenses || !stage) return;
    const resize = () => {
      // CSS millimetres are always based on 96 px/in. Leave room for the sheet's outline.
      const available = stage.clientWidth - 12;
      if (available > 0) setFitZoom(Math.max(RECEIPT_EDITOR_ZOOM_MIN, Math.min(1, available / (210 * 96 / 25.4))));
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [hasExpenses]);
  const [helpOpen, setHelpOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [offlineDimensionUnit, setOfflineDimensionUnit] = useState<MeasurementUnit>("cm");
  const dragRef = useRef<{ attachmentId: string; x: number; y: number } | null>(null);
  const resizeRef = useRef<{
    target: "attachment" | "offline-holder";
    attachmentId?: string;
    expenseId?: string;
    evidenceId?: string;
    holderId?: string;
    handle: string;
    startX: number;
    startY: number;
    widthMm: number;
    heightMm: number;
    pixelsPerMmX: number;
    pixelsPerMmY: number;
    cropMode: boolean;
    singleColumnPage: boolean;
    layout?: NonNullable<Attachment["layout"]>;
  } | null>(null);
  const transportFuelEvidence = project.categoryEvidence.find((evidence) => evidence.category === "transport" && evidence.kind === "fuel-calculation");
  const receiptBookSideMarginMm = normalizeReceiptBookSideMarginMm(project.receiptBookSideMarginMm);
  const receiptFlowWidthMm = receiptBookFlowWidthMm(receiptBookSideMarginMm);
  const receiptItems = buildReceiptBookItems(project);
  const receiptPages = layoutReceiptBookItems(receiptItems, undefined, receiptFlowWidthMm);
  const receiptPageFrameStyle = { width: `${210 * editorZoom}mm`, height: `${297 * editorZoom}mm` };
  const receiptPageContentStyle = { transform: `scale(${editorZoom})` };
  const selectedItem = receiptItems.find((item) => item.attachment?.id === selectedAttachmentId || item.offlineHolder?.id === selectedOfflineHolderId);
  const selectedPlacement = receiptPages.flat().find((placement) => placement.item.attachment?.id === selectedAttachmentId || placement.item.offlineHolder?.id === selectedOfflineHolderId);
  const selectedOfflineHolders = selectedItem?.evidenceId
    ? project.categoryEvidence.find((evidence) => evidence.id === selectedItem.evidenceId)?.offlineHolders ?? []
    : selectedItem ? offlineHoldersForExpense(selectedItem.expense) : [];
  const selectedOfflineItemName = selectedItem?.evidenceId ? "증빙" : "영수증";
  const updateAttachmentLayout = (attachmentId: string, updater: (layout: NonNullable<Attachment["layout"]>) => NonNullable<Attachment["layout"]>) => updateProject((current) => {
    const updateAttachment = (attachment: Attachment) => attachment.id === attachmentId ? { ...attachment, layout: updater({ ...DEFAULT_IMAGE_LAYOUT, ...attachment.layout }) } : attachment;
    return {
      ...current,
      expenses: current.expenses.map((expense) => ({ ...expense, attachments: expense.attachments.map(updateAttachment) })),
      categoryEvidence: current.categoryEvidence.map((evidence) => ({ ...evidence, attachments: evidence.attachments.map(updateAttachment) })),
    };
  });
  const updateOfflineHolder = ({ expenseId, evidenceId }: { expenseId?: string; evidenceId?: string }, holderId: string, updater: (holder: OfflineReceiptHolder) => OfflineReceiptHolder) => updateProject((current) => ({
    ...current,
    expenses: current.expenses.map((expense) => expense.id === expenseId
      ? { ...expense, offlineHolders: offlineHoldersForExpense(expense).map((holder) => holder.id === holderId ? updater(holder) : holder) }
      : expense),
    categoryEvidence: current.categoryEvidence.map((evidence) => evidence.id === evidenceId
      ? { ...evidence, offlineHolders: (evidence.offlineHolders ?? []).map((holder) => holder.id === holderId ? updater(holder) : holder) }
      : evidence),
  }));
  const startDrag = (event: React.PointerEvent<HTMLDivElement>, attachmentId: string) => {
    setSelectedAttachmentId(attachmentId);
    setSelectedOfflineHolderId(null);
    if (croppingAttachmentId !== attachmentId) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { attachmentId, x: event.clientX, y: event.clientY };
  };
  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const deltaX = (event.clientX - drag.x) / bounds.width * 100;
    const deltaY = (event.clientY - drag.y) / bounds.height * 100;
    dragRef.current = { ...drag, x: event.clientX, y: event.clientY };
    updateAttachmentLayout(drag.attachmentId, (layout) => ({ ...layout, offsetX: Math.max(-300, Math.min(300, layout.offsetX + deltaX)), offsetY: Math.max(-300, Math.min(300, layout.offsetY + deltaY)) }));
  };
  const startResize = (event: React.PointerEvent<HTMLButtonElement>, handle: string, placement: ReceiptFlowPlacement) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const bounds = event.currentTarget.closest(".receipt-flow-item")?.getBoundingClientRect();
    const { attachment, offlineHolder, expense, evidenceId } = placement.item;
    if (!bounds || (!attachment && !offlineHolder)) return;
    const singleColumnPage = placement.pageColumnCount === 1;
    resizeRef.current = {
      target: attachment ? "attachment" : "offline-holder",
      attachmentId: attachment?.id,
      expenseId: offlineHolder && !evidenceId ? expense.id : undefined,
      evidenceId: offlineHolder ? evidenceId : undefined,
      holderId: offlineHolder?.id,
      handle,
      startX: event.clientX,
      startY: event.clientY,
      widthMm: placement.widthMm,
      heightMm: placement.heightMm,
      pixelsPerMmX: bounds.width / placement.widthMm,
      pixelsPerMmY: bounds.height / placement.heightMm,
      cropMode: offlineHolder ? true : croppingAttachmentId === attachment?.id,
      singleColumnPage,
      layout: attachment ? { ...DEFAULT_IMAGE_LAYOUT, ...attachment.layout } : undefined,
    };
  };
  const moveResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    const resize = resizeRef.current;
    if (!resize) return;
    event.preventDefault();
    event.stopPropagation();
    const deltaX = (event.clientX - resize.startX) / resize.pixelsPerMmX;
    const deltaY = (event.clientY - resize.startY) / resize.pixelsPerMmY;
    const resizedFrame = resizePictureFrame({
      widthMm: resize.widthMm,
      heightMm: resize.heightMm,
      handle: resize.handle,
      deltaXmm: deltaX,
      deltaYmm: deltaY,
      cropMode: resize.cropMode,
      flowWidthMm: receiptFlowWidthMm,
    });
    if (resize.target === "offline-holder" && (resize.expenseId || resize.evidenceId) && resize.holderId) {
      updateOfflineHolder({ expenseId: resize.expenseId, evidenceId: resize.evidenceId }, resize.holderId, (holder) => ({ ...holder, ...resizedFrame }));
    } else if (resize.attachmentId && resize.layout) {
      const croppedFrame = resize.cropMode
        ? cropPictureFrame({
          widthMm: resize.widthMm,
          heightMm: resize.heightMm,
          handle: resize.handle,
          deltaXmm: deltaX,
          deltaYmm: deltaY,
          layout: resize.layout,
          flowWidthMm: receiptFlowWidthMm,
        })
        : undefined;
      if (croppedFrame && resize.singleColumnPage) {
        croppedFrame.frameOffsetXMm += centeredColumnResizeOffset(
          resize.widthMm,
          croppedFrame.widthMm,
        );
      }
      updateAttachmentLayout(resize.attachmentId, () => ({
        ...resize.layout!,
        ...(croppedFrame ?? resizedFrame),
        fit: resize.cropMode ? "cover" : resize.layout!.fit,
      }));
    }
  };
  const finishPointerEdit = () => {
    dragRef.current = null;
    resizeRef.current = null;
  };
  const finishCropping = (attachmentId: string) => {
    updateAttachmentLayout(attachmentId, (layout) => ({
      ...layout,
      frameOffsetXMm: 0,
      frameOffsetYMm: 0,
    }));
    setCroppingAttachmentId(null);
  };
  const clearSelection = () => {
    if (croppingAttachmentId) finishCropping(croppingAttachmentId);
    setSelectedAttachmentId(null);
    setSelectedOfflineHolderId(null);
  };
  const handleEditorBackgroundPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest(".receipt-flow-item, .receipt-editor-controls, .receipt-output-floating-bar")) return;
    clearSelection();
  };
  const selectAttachment = (attachmentId: string) => {
    setSelectedAttachmentId(attachmentId);
    setSelectedOfflineHolderId(null);
    if (croppingAttachmentId && croppingAttachmentId !== attachmentId) finishCropping(croppingAttachmentId);
  };
  const selectOfflineHolder = (holderId: string) => {
    if (croppingAttachmentId) finishCropping(croppingAttachmentId);
    setSelectedOfflineHolderId(holderId);
    setSelectedAttachmentId(null);
  };
  const toggleCropMode = () => {
    if (!selectedAttachmentId) return;
    if (croppingAttachmentId === selectedAttachmentId) {
      finishCropping(selectedAttachmentId);
      return;
    }
    if (selectedPlacement) {
      updateAttachmentLayout(selectedAttachmentId, (layout) => ({
        ...layout,
        widthMm: selectedPlacement.widthMm,
        heightMm: selectedPlacement.heightMm,
        fit: "cover",
      }));
    }
    setCroppingAttachmentId(selectedAttachmentId);
  };
  const registerAspectRatio = (attachmentId: string, aspectRatio: number) => {
    if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) return;
    updateAttachmentLayout(attachmentId, (layout) => Math.abs((layout.aspectRatio ?? DEFAULT_IMAGE_LAYOUT.aspectRatio) - aspectRatio) < 0.002
      ? layout
      : { ...layout, aspectRatio });
  };
  const addOfflineHolder = () => {
    if (!selectedItem?.offlineHolder) return;
    const holder: OfflineReceiptHolder = {
      id: crypto.randomUUID(),
      widthMm: selectedItem.offlineHolder.widthMm,
      heightMm: selectedItem.offlineHolder.heightMm,
    };
    updateProject((current) => ({
      ...current,
      expenses: current.expenses.map((expense) => expense.id === selectedItem.expense.id
        ? { ...expense, offlineHolders: [...offlineHoldersForExpense(expense), holder] }
        : expense),
      categoryEvidence: current.categoryEvidence.map((evidence) => evidence.id === selectedItem.evidenceId
        ? { ...evidence, offlineHolders: [...(evidence.offlineHolders ?? []), holder] }
        : evidence),
    }));
    setSelectedOfflineHolderId(holder.id);
  };
  const removeOfflineHolder = () => {
    if (!selectedItem?.offlineHolder) return;
    const holders = selectedOfflineHolders;
    if (!selectedItem.evidenceId && holders.length <= 1) return;
    const remaining = holders.filter((holder) => holder.id !== selectedItem.offlineHolder?.id);
    updateProject((current) => ({
      ...current,
      expenses: current.expenses.map((expense) => !selectedItem.evidenceId && expense.id === selectedItem.expense.id ? { ...expense, offlineHolders: remaining } : expense),
      categoryEvidence: current.categoryEvidence.map((evidence) => evidence.id === selectedItem.evidenceId ? { ...evidence, offlineHolders: remaining } : evidence),
    }));
    setSelectedOfflineHolderId(remaining[0]?.id ?? null);
  };
  const appendFuelEvidenceAttachments = (attachments: Attachment[]) => {
    updateProject((current) => {
      const existing = current.categoryEvidence.find((item) => item.category === "transport" && item.kind === "fuel-calculation");
      const evidenceAttachments = attachments.map((item) => ({ ...item, kind: "other" as const }));
      return { ...current, categoryEvidence: existing ? current.categoryEvidence.map((item) => item.id === existing.id ? { ...item, attachments: [...item.attachments, ...evidenceAttachments] } : item) : [...current.categoryEvidence, { id: crypto.randomUUID(), category: "transport", kind: "fuel-calculation", title: "교통비 공통 주유비 산정 증빙", attachments: evidenceAttachments, offlineHolders: [] }] };
    });
  };
  const addFuelEvidence = async () => {
    if (!project.projectDirectory || fuelEvidenceBusy) return;
    setFuelEvidenceBusy(true);
    setFuelPasteStatus("선택한 파일을 불러와 이미지로 변환하고 있습니다.");
    try {
      const imported = await importAttachments(project.projectDirectory);
      if (imported.length === 0) {
        setFuelPasteStatus("");
        return;
      }
      const attachments = (await Promise.all(imported.map((attachment) => normalizeAttachmentToImages(project.projectDirectory!, attachment)))).flat();
      appendFuelEvidenceAttachments(attachments);
      setFuelPasteStatus(`공통 주유비 산정 증빙 ${attachments.length}개를 추가했습니다.`);
    } catch (error) {
      setFuelPasteStatus(error instanceof Error ? error.message : "주유비 산정 증빙을 가져오지 못했습니다.");
    } finally {
      setFuelEvidenceBusy(false);
    }
  };
  useEffect(() => {
    if (!fuelPasteArmed) return;
    const handleFuelPaste = async (event: ClipboardEvent) => {
      const file = clipboardImageFile(event);
      if (!file) {
        setFuelPasteStatus("클립보드에 이미지가 없습니다. 이미지를 복사한 뒤 다시 붙여넣어 주세요.");
        return;
      }
      event.preventDefault();
      if (!project.projectDirectory) {
        setFuelPasteArmed(false);
        setFuelPasteStatus("먼저 .barun 프로젝트를 저장해 주세요.");
        return;
      }
      setFuelPasteArmed(false);
      setFuelEvidenceBusy(true);
      setFuelPasteStatus("클립보드 이미지를 불러와 변환하고 있습니다.");
      try {
        const attachment = await importClipboardAttachment(project.projectDirectory, file);
        appendFuelEvidenceAttachments(await normalizeAttachmentToImages(project.projectDirectory, attachment));
        setFuelPasteStatus("공통 주유비 산정 증빙에 이미지를 붙여넣었습니다.");
      } catch (error) {
        setFuelPasteStatus(error instanceof Error ? error.message : "클립보드 이미지를 붙여넣지 못했습니다.");
      } finally {
        setFuelEvidenceBusy(false);
      }
    };
    window.addEventListener("paste", handleFuelPaste);
    return () => window.removeEventListener("paste", handleFuelPaste);
  }, [fuelPasteArmed, project.projectDirectory]);
  const addFuelOfflineHolder = () => {
    const holder: OfflineReceiptHolder = { id: crypto.randomUUID(), widthMm: 82, heightMm: 62 };
    updateProject((current) => {
      const existing = current.categoryEvidence.find((item) => item.category === "transport" && item.kind === "fuel-calculation");
      return { ...current, categoryEvidence: existing
        ? current.categoryEvidence.map((item) => item.id === existing.id ? { ...item, offlineHolders: [...(item.offlineHolders ?? []), holder] } : item)
        : [...current.categoryEvidence, { id: crypto.randomUUID(), category: "transport", kind: "fuel-calculation", title: "교통비 공통 주유비 산정 증빙", attachments: [], offlineHolders: [holder] }] };
    });
    setSelectedOfflineHolderId(holder.id);
  };
  return <section className="page receipt-page-wrap" onPointerDownCapture={handleEditorBackgroundPointerDown}>
    {project.expenses.length > 0 && <div className="work-heading-actions no-print">
      <button className="text-button" aria-expanded={helpOpen} aria-controls="receipt-placement-help" onClick={() => setHelpOpen(!helpOpen)}>배치 도움말 <ChevronDown className="chevron" size={16} /></button>
      <button className="button mobile-tools-toggle" aria-expanded={toolsOpen} aria-controls="receipt-output-tools" onClick={() => setToolsOpen(!toolsOpen)}><SlidersHorizontal size={16} /> 용지 도구</button>
    </div>}
    {project.expenses.length > 0 && helpOpen && <div id="receipt-placement-help" className="receipt-toolbar receipt-help-content no-print"><div><strong>편집 표시</strong><span>번호 라벨과 회색 실선은 인쇄되지 않고, 부착칸 안쪽 점선은 인쇄됩니다.</span></div><div><span className="legend online" /><strong>선택</strong><span>흰 핸들로 크기 조절</span></div><div><Crop size={14} /><strong>자르기</strong><span>검은 핸들로 영역 조절, 그림을 끌어 이동</span></div><div><strong>큰 영수증</strong><span>접지 말고 잘라 조각 수만큼 부착칸 추가 (1-1, 1-2…)</span></div><div><strong>자동 배치</strong><span>위→아래, 다음 열 순서</span></div><div className="manual-reminder"><AlertCircle size={16} /> 지출 정보와 번호는 인쇄 후 직접 기입하세요</div></div>}
    {selectedItem && <div className="receipt-floating-toolbar-anchor no-print"><div className={`panel receipt-editor-controls active ${selectedItem.offlineHolder ? "holder-controls" : ""}`}>
      <div className="editor-selection">{selectedItem.offlineHolder ? <ReceiptText size={22} /> : <FileImage size={22} />}<div>
        <strong>{selectedItem.attachment?.originalName ?? "실물 부착칸"}</strong>
        <span title={selectedItem.offlineHolder ? `실제 ${selectedOfflineItemName} 크기와 최대한 비슷하게 맞추세요. 큰 ${selectedOfflineItemName}은 접지 말고, 잘라 붙일 조각 수만큼 ${selectedOfflineItemName} 개수를 추가하세요. 같은 영수증은 1-1, 1-2처럼 표시됩니다.` : undefined}>
          {selectedItem.evidenceId ? "공통 주유비 산정 증빙" : `${getCategory(selectedItem.expense.category).label} · ${selectedItem.expense.content}`}
        </span>
      </div></div>
      {!selectedItem.evidenceId && <button className="button secondary expense-detail-button" onClick={() => onEditExpense(selectedItem.expense)}><FileSpreadsheet size={16} /> 지출 명세 보기</button>}
      {selectedItem.offlineHolder ? <>
        <div className="holder-size-controls" aria-label="실물 부착칸 크기">
          <label><span>가로</span><MeasurementInput ariaLabel="실물 부착칸 가로" valueMm={selectedItem.offlineHolder.widthMm} minMm={32} maxMm={receiptFlowWidthMm} unit={offlineDimensionUnit} onUnitChange={setOfflineDimensionUnit} onCommit={(widthMm) => updateOfflineHolder({ expenseId: selectedItem.evidenceId ? undefined : selectedItem.expense.id, evidenceId: selectedItem.evidenceId }, selectedItem.offlineHolder!.id, (holder) => ({ ...holder, widthMm }))} /></label>
          <b>×</b>
          <label><span>세로</span><MeasurementInput ariaLabel="실물 부착칸 세로" valueMm={selectedItem.offlineHolder.heightMm} minMm={20} maxMm={262} unit={offlineDimensionUnit} onUnitChange={setOfflineDimensionUnit} onCommit={(heightMm) => updateOfflineHolder({ expenseId: selectedItem.evidenceId ? undefined : selectedItem.expense.id, evidenceId: selectedItem.evidenceId }, selectedItem.offlineHolder!.id, (holder) => ({ ...holder, heightMm }))} /></label>
        </div>
        <button className="button secondary" onClick={addOfflineHolder}><Plus size={16} /> {selectedItem.evidenceId ? "같은 증빙 부착칸 추가" : "같은 영수증 조각 추가"}</button>
        <button className="button ghost" disabled={!selectedItem.evidenceId && selectedOfflineHolders.length <= 1} onClick={removeOfflineHolder}><Trash2 size={16} /> 홀더 삭제</button>
      </> : <>
        <button className={`button crop-button ${croppingAttachmentId === selectedAttachmentId ? "active" : "secondary"}`} onClick={toggleCropMode}><Crop size={16} /> {croppingAttachmentId === selectedAttachmentId ? "자르기 완료" : "자르기"}</button>
        <button className="button secondary" onClick={() => selectedAttachmentId && updateAttachmentLayout(selectedAttachmentId, (layout) => ({ ...layout, widthMm: layout.heightMm ?? layout.widthMm, heightMm: layout.heightMm ? layout.widthMm : undefined, rotation: (layout.rotation + 90) % 360 }))}><RotateCw size={16} /> 90°</button>
        <button className="button ghost" onClick={() => { setCroppingAttachmentId(null); if (selectedAttachmentId) updateAttachmentLayout(selectedAttachmentId, (layout) => ({ ...DEFAULT_IMAGE_LAYOUT, aspectRatio: layout.aspectRatio ?? DEFAULT_IMAGE_LAYOUT.aspectRatio })); }}><RotateCcw size={16} /> 원본 비율 복원</button>
      </>}
    </div></div>}
    {project.expenses.length > 0 && <div className="receipt-editor-workspace-shell">
      <div ref={stageRef} className="receipt-pages-stage" aria-label={`영수증철 편집 용지 ${Math.round(editorZoom * 100)}%`}>
      {project.expenses.some((expense) => expense.category === "transport" && expense.isFuel) && !((transportFuelEvidence?.attachments.length ?? 0) > 0 || (transportFuelEvidence?.offlineHolders?.length ?? 0) > 0)
        && <div className="receipt-page-zoom-frame" style={receiptPageFrameStyle}><div className="receipt-page-zoom-content" style={receiptPageContentStyle}><div className="receipt-sheet shared-evidence"><ReceiptHeader project={project} /><div className={`attachment-placeholder no-print ${fuelPasteArmed ? "paste-waiting" : ""} ${fuelEvidenceBusy ? "processing" : ""}`} aria-busy={fuelEvidenceBusy}>{fuelEvidenceBusy ? <LoaderCircle className="spin" size={35} /> : <Fuel size={35} />}<strong>{fuelEvidenceBusy ? "증빙 이미지를 변환하고 있습니다" : "주유비 산정 증빙을 추가하세요"}</strong><span>{fuelEvidenceBusy ? "잠시만 기다려 주세요." : "첫 주유비 지출 앞에 배치됩니다."}</span><div className="attachment-placeholder-actions"><button className="button secondary" onClick={addFuelEvidence} disabled={!project.projectDirectory || fuelEvidenceBusy}>{fuelEvidenceBusy ? <LoaderCircle className="spin" size={17} /> : <FileImage size={17} />} {fuelEvidenceBusy ? "변환 중" : "온라인 파일 선택"}</button><button className={`button secondary clipboard-arm-button ${fuelPasteArmed ? "active" : ""}`} aria-pressed={fuelPasteArmed} onClick={() => { const next = !fuelPasteArmed; setFuelPasteArmed(next); setFuelPasteStatus(next ? "이제 ⌘V / Ctrl+V를 눌러 이미지를 붙여넣으세요." : "붙여넣기 대기를 취소했습니다."); }} disabled={!project.projectDirectory || fuelEvidenceBusy}><ClipboardPaste size={17} /> {fuelPasteArmed ? "붙여넣기 대기 중" : "클립보드 붙여넣기"}</button><button className="button secondary" onClick={addFuelOfflineHolder} disabled={fuelEvidenceBusy}><ReceiptText size={17} /> 오프라인 부착칸</button></div>{fuelPasteStatus && <small className={fuelPasteArmed || fuelEvidenceBusy ? "paste-status active" : "paste-status"} role="status" aria-live="polite">{fuelPasteStatus}</small>}{!project.projectDirectory && <small>온라인 파일은 프로젝트를 먼저 저장해야 첨부할 수 있습니다.</small>}</div></div></div></div>}
      {receiptPages.map((placements, pageIndex) => <div className="receipt-page-zoom-frame" style={receiptPageFrameStyle} key={`receipt-page-${pageIndex}`}><div className="receipt-page-zoom-content" style={receiptPageContentStyle}><article className="receipt-sheet receipt-flow-sheet" style={{ "--receipt-side-margin": `${receiptBookSideMarginMm}mm` } as React.CSSProperties}>
        <ReceiptHeader project={project} />
        <div className="receipt-flow-canvas"><div className="receipt-placement-guide no-print" aria-hidden="true"><span title="사선은 좌우 여백, 옅은 회색 실선은 영수증의 실제 크기입니다."><strong>영수증 배치 영역</strong><small>{receiptFlowWidthMm} × 262mm</small></span></div>{placements.map((placement) => <ReceiptTile key={placement.item.id} project={project} placement={placement} selected={placement.item.attachment?.id === selectedAttachmentId || placement.item.offlineHolder?.id === selectedOfflineHolderId} cropMode={placement.item.attachment?.id === croppingAttachmentId} onSelectAttachment={selectAttachment} onSelectOfflineHolder={selectOfflineHolder} onAspectRatio={registerAspectRatio} onPointerDown={startDrag} onPointerMove={moveDrag} onResizeStart={startResize} onResizeMove={moveResize} onPointerUp={finishPointerEdit} />)}</div>
        <div className="receipt-page-count no-print">{pageIndex + 1} / {receiptPages.length}</div>
      </article></div></div>)}
      </div>
      <div id="receipt-output-tools" className={`receipt-output-floating-anchor no-print${toolsOpen ? " tools-open" : ""}`}>
        <div className="receipt-output-floating-bar">
          <div className="receipt-zoom-tools" role="group" aria-label="영수증철 용지 확대 및 축소">
            <div className="receipt-zoom-heading"><strong>용지 보기</strong><output aria-live="polite">{Math.round(editorZoom * 100)}%</output></div>
            <div className="receipt-zoom-buttons">
              <button className="icon-button" aria-label="영수증철 용지 축소" title="용지 축소" onClick={() => setManualZoom(nextReceiptEditorZoom(editorZoom, -RECEIPT_EDITOR_ZOOM_STEP))} disabled={editorZoom <= RECEIPT_EDITOR_ZOOM_MIN}><ZoomOut size={18} /></button>
              <button className="receipt-zoom-reset" aria-label="영수증철 용지 배율 100%로 복원" title="100%로 복원" onClick={() => setManualZoom(1)}>100%</button>
              <button className="icon-button" aria-label="영수증철 용지 확대" title="용지 확대" onClick={() => setManualZoom(nextReceiptEditorZoom(editorZoom, RECEIPT_EDITOR_ZOOM_STEP))} disabled={editorZoom >= RECEIPT_EDITOR_ZOOM_MAX}><ZoomIn size={18} /></button>
            </div>
            <button className="receipt-zoom-fit" aria-pressed={manualZoom === null} title="용지 전체 너비가 보이도록 100% 이내에서 자동 조절" onClick={() => setManualZoom(null)}>너비 자동 맞춤</button>
          </div>
          <span className="receipt-floating-divider" aria-hidden="true" />
          <div className="receipt-margin-tools" role="group" aria-label="영수증철 좌우 여백 조절">
            <div className="receipt-zoom-heading"><strong>좌우 여백</strong><output aria-live="polite">각 {receiptBookSideMarginMm}mm</output></div>
            <input type="range" min={MIN_RECEIPT_BOOK_SIDE_MARGIN_MM} max={MAX_RECEIPT_BOOK_SIDE_MARGIN_MM} step={1} value={receiptBookSideMarginMm} aria-label="영수증철 한쪽 좌우 여백" onChange={(event) => updateProject((current) => ({ ...current, receiptBookSideMarginMm: Number(event.currentTarget.value) }))} />
            <div className="receipt-margin-actions">
              <label><DeferredNumberInput ariaLabel="영수증철 한쪽 좌우 여백 직접 입력" value={receiptBookSideMarginMm} min={MIN_RECEIPT_BOOK_SIDE_MARGIN_MM} max={MAX_RECEIPT_BOOK_SIDE_MARGIN_MM} step={1} onCommit={(receiptBookSideMarginMm) => updateProject((current) => ({ ...current, receiptBookSideMarginMm }))} /><span>mm</span></label>
              <button type="button" onClick={() => updateProject((current) => ({ ...current, receiptBookSideMarginMm: DEFAULT_RECEIPT_BOOK_SIDE_MARGIN_MM }))} disabled={receiptBookSideMarginMm === DEFAULT_RECEIPT_BOOK_SIDE_MARGIN_MM}>기본</button>
            </div>
          </div>
          <span className="receipt-floating-divider" aria-hidden="true" />
          <button className="button secondary receipt-preview-button" onClick={() => { clearSelection(); setPreviewFormat(exportFormat); }} disabled={outputBusy !== null || project.expenses.length === 0}><Eye size={17} /> 미리보기</button>
          <ReceiptExportControl format={exportFormat} onFormatChange={onExportFormatChange} onExport={onExport} busy={outputBusy} disabled={outputBusy !== null || project.expenses.length === 0} />
        </div>
      </div>
    </div>}
    {project.expenses.length === 0 && <div className="panel empty-state"><ReceiptText size={40} /><strong>배치할 지출이 없습니다</strong></div>}
    {previewFormat && <ReceiptBookPreviewModal project={project} format={previewFormat} onClose={() => setPreviewFormat(null)} />}
  </section>;
}

function ReceiptHeader({ project }: { project: ProjectData }) {
  return <div className="official-receipt-header"><h2>{receiptBookTitle(project)}</h2></div>;
}

function ReceiptBookPreviewModal({ project, format, onClose }: { project: ProjectData; format: ReceiptExportFormat; onClose: () => void }) {
  const [preview, setPreview] = useState<{ pages: string[]; loading: boolean; error: string }>({ pages: [], loading: true, error: "" });
  useEffect(() => {
    let active = true;
    setPreview({ pages: [], loading: true, error: "" });
    void renderReceiptBookPageCanvases(project)
      .then((canvases) => {
        if (active) setPreview({ pages: canvases.map((canvas) => canvas.toDataURL("image/jpeg", 0.9)), loading: false, error: "" });
      })
      .catch((error) => {
        if (active) setPreview({ pages: [], loading: false, error: error instanceof Error ? error.message : "미리보기를 만들지 못했습니다." });
      });
    return () => { active = false; };
  }, [format, project]);
  const formatName = format === "pdf" ? "PDF" : "Word";
  return <DialogSurface className="receipt-preview-backdrop no-print" label={`${formatName} 영수증철 미리보기`} onClose={onClose}>
    <div className="receipt-preview-modal">
      <div className="receipt-preview-header"><div><Eye size={20} /><span><strong>{formatName} 영수증철 미리보기</strong>{format === "docx" && <small>제목은 텍스트, 영수증은 개별 그림으로 저장됩니다.</small>}</span></div><button className="icon-button" aria-label="영수증철 미리보기 닫기" onClick={onClose}><X size={19} /></button></div>
      <div className="receipt-preview-body">{preview.loading
        ? <div className="receipt-preview-status"><LoaderCircle className="spin" size={28} /><strong>미리보기 만드는 중</strong></div>
        : preview.error
          ? <div className="receipt-preview-status error"><AlertCircle size={28} /><strong>{preview.error}</strong></div>
          : preview.pages.map((source, index) => <figure className="receipt-preview-page" key={`${format}-${index}`}><img src={source} alt={`${formatName} 미리보기 ${index + 1}쪽`} /><figcaption>{index + 1} / {preview.pages.length}</figcaption></figure>)}</div>
      <div className="receipt-preview-footer"><span>번호 라벨과 치수는 저장 파일에 들어가지 않습니다.</span><button className="button primary" onClick={onClose}>닫기</button></div>
    </div>
  </DialogSurface>;
}

function ReceiptTile({ project, placement, selected, cropMode, onSelectAttachment, onSelectOfflineHolder, onAspectRatio, onPointerDown, onPointerMove, onResizeStart, onResizeMove, onPointerUp }: { project: ProjectData; placement: ReceiptFlowPlacement; selected: boolean; cropMode: boolean; onSelectAttachment: (id: string) => void; onSelectOfflineHolder: (id: string) => void; onAspectRatio: (id: string, aspectRatio: number) => void; onPointerDown: (event: React.PointerEvent<HTMLDivElement>, id: string) => void; onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => void; onResizeStart: (event: React.PointerEvent<HTMLButtonElement>, handle: string, placement: ReceiptFlowPlacement) => void; onResizeMove: (event: React.PointerEvent<HTMLButtonElement>) => void; onPointerUp: () => void }) {
  const { item } = placement;
  const { expense, attachment, offlineHolder, evidenceId, supporting } = item;
  const category = eventCategory(projectEventType(project), expense.category);
  const receiptNumber = expense.receiptNumber ?? "?";
  const offlineHolders = evidenceId
    ? project.categoryEvidence.find((evidence) => evidence.id === evidenceId)?.offlineHolders ?? []
    : offlineHoldersForExpense(expense);
  const holderIndex = offlineHolder ? offlineHolders.findIndex((holder) => holder.id === offlineHolder.id) : -1;
  const watermarkLabel = receiptWatermarkDisplayLabel(item);
  const amountLabel = receiptAmountLabel(item);
  const watermarkLabelSize = watermarkFontSizePx(watermarkLabel, placement.widthMm, placement.heightMm);
  const watermarkStyle = {
    "--watermark-label-size": `${watermarkLabelSize}px`,
    "--watermark-note-size": `${Math.max(4.5, Math.min(8, watermarkLabelSize * 0.52))}px`,
    "--watermark-pad-x": `${Math.max(1, Math.min(4, placement.widthMm / 22))}mm`,
    "--watermark-pad-y": `${Math.max(0.6, Math.min(2.2, placement.heightMm / 28))}mm`,
  } as React.CSSProperties;
  const holderDimensionsLabel = offlineHolder ? offlineHolderDimensionsLabel(placement) : "";
  const offlineGuideItemName = evidenceId ? "증빙" : "영수증";
  const compactOfflineGuide = Boolean(offlineHolder && (placement.widthMm < 60 || placement.heightMm < 45));
  const holderGuideFontSize = Math.max(5.5, Math.min(11, placement.widthMm / 6, placement.heightMm / 4.5));
  const holderDimensionsStyle = offlineHolder ? {
    fontSize: `${Math.min(14, watermarkFontSizePx(holderDimensionsLabel, placement.widthMm, placement.heightMm))}px`,
  } as React.CSSProperties : undefined;
  const holderGuideStyle = offlineHolder ? {
    "--offline-guide-size": `${holderGuideFontSize}px`,
    "--offline-guide-pad-y": `${Math.max(0.5, Math.min(1.4, placement.heightMm / 50))}mm`,
    "--offline-guide-pad-x": `${Math.max(0.8, Math.min(2, placement.widthMm / 50))}mm`,
  } as React.CSSProperties : undefined;
  const offlineInsetGuideWidthMm = placement.widthMm - 20;
  const offlineInsetGuideHeightMm = placement.heightMm - 20;
  const receiptCode = evidenceId
    ? `주유비 산정 증빙${offlineHolder ? ` · 오프라인 ${holderIndex + 1}/${offlineHolders.length}` : " · 온라인"}`
    : `${category.number}-${receiptNumber}${offlineHolder && offlineHolders.length > 1 ? ` · 실물 ${holderIndex + 1}/${offlineHolders.length}` : supporting ? " · 추가" : ""}`;
  const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
  return <section className={`receipt-tile receipt-flow-item ${selected ? "selected" : ""} ${cropMode ? "crop-mode" : ""} ${offlineHolder ? "offline" : "online"}`} style={{ left: `${placement.xMm}mm`, top: `${placement.yMm}mm`, width: `${placement.widthMm}mm`, height: `${placement.heightMm}mm` }}>
    {cropMode && attachment && <PrintableAttachment project={project} attachment={attachment} alt="자르기 중인 원본 그림" frameWidthMm={placement.widthMm} frameHeightMm={placement.heightMm} ghost />}
    <div className="receipt-tile-body" onPointerDown={(event) => attachment && onPointerDown(event, attachment.id)} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onClick={() => attachment ? onSelectAttachment(attachment.id) : offlineHolder && onSelectOfflineHolder(offlineHolder.id)}>
      {(attachment || offlineHolder) && <div className="receipt-screen-tag no-print" style={watermarkStyle}><strong>{watermarkLabel}</strong></div>}
      {offlineHolder && offlineInsetGuideWidthMm > 0 && offlineInsetGuideHeightMm > 0 && <svg className="offline-inset-guide" aria-hidden="true" style={{ left: "10mm", top: "10mm", width: `${offlineInsetGuideWidthMm}mm`, height: `${offlineInsetGuideHeightMm}mm` }} viewBox={`0 0 ${offlineInsetGuideWidthMm} ${offlineInsetGuideHeightMm}`} preserveAspectRatio="none"><rect stroke={OFFLINE_INSET_GUIDE_COLOR} x="0.3" y="0.3" width={Math.max(0, offlineInsetGuideWidthMm - 0.6)} height={Math.max(0, offlineInsetGuideHeightMm - 0.6)} /></svg>}
      {offlineHolder && <span className="offline-holder-dimensions no-print" style={holderDimensionsStyle}>{holderDimensionsLabel}</span>}
      {offlineHolder && <div className={`offline-holder-guide no-print ${compactOfflineGuide ? "compact" : ""}`} style={holderGuideStyle}>
        <AlertCircle size={compactOfflineGuide ? 12 : 16} />
        <span>
          <strong>{compactOfflineGuide ? "실물 크기에 맞추세요" : `실제 ${offlineGuideItemName} 크기에 맞추세요`}</strong>
        </span>
      </div>}
      {offlineHolder
        ? <div className="physical-placeholder"><strong>{offlinePlaceholderLabel(item)}</strong>{amountLabel && <span className="physical-placeholder-amount">{amountLabel}</span>}<small>{evidenceId ? "산정 증빙을 중앙에 붙이세요" : "실물 영수증을 중앙에 붙이세요"}</small></div>
        : attachment
          ? <PrintableAttachment project={project} attachment={attachment} alt={`${receiptCode} ${expense.content}${supporting ? " 추가 증빙" : " 영수증"}`} frameWidthMm={placement.widthMm} frameHeightMm={placement.heightMm} editable onAspectRatio={(aspectRatio) => onAspectRatio(attachment.id, aspectRatio)} />
          : <div className="missing-receipt-placeholder"><FileImage size={25} /><strong>영수증 {category.number}-{receiptNumber} · 온라인 영수증 없음</strong><span>{amountLabel} · 내보내기 전에 첨부해 주세요.</span></div>}
    </div>
    {selected && (attachment || offlineHolder) && <div className={`picture-selection no-print ${cropMode ? "cropping" : "resizing"}`}>
      {handles.map((handle) => <button key={handle} type="button" className={`picture-handle handle-${handle}`} aria-label={`${cropMode ? "자르기" : offlineHolder ? "홀더 크기 조절" : "그림 크기 조절"} ${handle}`} onPointerDown={(event) => onResizeStart(event, handle, placement)} onPointerMove={onResizeMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} />)}
      {cropMode && <span className="crop-mode-label"><Crop size={12} /> 그림을 드래그해 위치 조정</span>}
    </div>}
  </section>;
}

function PrintableAttachment({ project, attachment, alt, frameWidthMm, frameHeightMm, editable = false, ghost = false, onAspectRatio }: { project: ProjectData; attachment: Attachment; alt: string; frameWidthMm: number; frameHeightMm: number; editable?: boolean; ghost?: boolean; onAspectRatio?: (aspectRatio: number) => void }) {
  const { source, failed } = useAttachmentPreviewSource(project, attachment);
  if (!source) return <div className="missing-receipt-placeholder"><FileImage size={25} /><strong>{failed ? "첨부파일을 불러올 수 없습니다" : "첨부파일 불러오는 중"}</strong></div>;
  if (attachmentNeedsImageNormalization(attachment)) return <div className="missing-receipt-placeholder pdf-conversion-needed"><FileImage size={25} /><strong>PDF·HEIF 이미지 변환 필요</strong><span>프로젝트를 다시 열면 자동으로 변환합니다.</span></div>;
  const layout = { ...DEFAULT_IMAGE_LAYOUT, ...attachment.layout };
  const geometry = pictureLayoutGeometry(frameWidthMm, frameHeightMm, layout);
  const contentStyle: React.CSSProperties = {
    position: "absolute",
    left: `${50 + layout.offsetX}%`,
    top: `${50 + layout.offsetY}%`,
    width: `${geometry.contentWidthMm / frameWidthMm * 100}%`,
    height: `${geometry.contentHeightMm / frameHeightMm * 100}%`,
    maxWidth: "none",
    maxHeight: "none",
    objectFit: "fill",
    transform: `translate(-50%, -50%) rotate(${layout.rotation}deg)`,
    transformOrigin: "center",
  };
  return <div className={`online-receipt ${editable ? "editable" : ""} ${ghost ? "crop-original-ghost" : ""}`}><img src={source} alt={alt} draggable={false} style={contentStyle} onLoad={(event) => onAspectRatio?.(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight)} /></div>;
}

function useAttachmentPreviewSource(project: ProjectData, attachment: Attachment, quality: "preview" | "render" = "preview") {
  const [preview, setPreview] = useState({ source: "", failed: false });
  const asset = quality === "render" ? attachmentRenderAsset(attachment) : attachmentPreviewAsset(attachment);
  useEffect(() => {
    if (!project.projectDirectory) {
      setPreview({ source: "", failed: true });
      return;
    }
    let active = true;
    let objectUrl = "";
    setPreview({ source: "", failed: false });
    void readAttachmentBytes(
      attachmentAbsolutePath(project.projectDirectory, asset.relativePath),
      quality === "preview",
    )
      .then((bytes) => {
        objectUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: asset.mimeType || "image/png" }));
        if (active) setPreview({ source: objectUrl, failed: false });
        else URL.revokeObjectURL(objectUrl);
      })
      .catch(() => active && setPreview({ source: "", failed: true }));
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [asset.mimeType, asset.relativePath, project.projectDirectory]);
  return preview;
}

function SettlementView({ project, summaries, updateProject }: { project: ProjectData; summaries: ReturnType<typeof settlementSummaries>; updateProject: (updater: (project: ProjectData) => ProjectData) => void }) {
  const outstanding = summaries.reduce((sum, item) => sum + item.outstandingAmount, 0);
  const settled = summaries.reduce((sum, item) => sum + item.settledAmount, 0);
  return <section className="page settlement-page">
    {summaries.length > 0 && <dl className="settlement-figures">
      <div className={outstanding > 0 ? "due" : "done"}><dt>정산할 금액</dt><dd>{money(outstanding)}</dd></div>
      <div><dt>정산 완료</dt><dd>{money(settled)}</dd></div>
      <div><dt>정산 대상자</dt><dd>{summaries.length}명</dd></div>
    </dl>}
    {summaries.length > 0 && <table className="settlement-table">
      <thead><tr><th>이름</th><th className="numeric">선결제</th><th className="numeric">돌려준 / 돌려줄 금액</th><th className="numeric">남은 금액</th><th /></tr></thead>
      <tbody>{summaries.map((summary) => {
        const bankMemo = project.people.find((person) => person.id === summary.personId)?.bankMemo.trim();
        return <tr key={summary.personId}>
          <td className="name"><strong>{summary.personName}</strong>{bankMemo && <span>{bankMemo}</span>}</td>
          <td className="numeric paid">{money(summary.paidPersonally)}<span>{summary.expenseCount}건</span></td>
          <td className="numeric progress">{money(summary.settledAmount)} / {money(summary.targetAmount)}<span className="progress-track" aria-hidden="true"><i style={{ width: `${summary.targetAmount ? Math.min(100, summary.settledAmount / summary.targetAmount * 100) : 0}%` }} /></span></td>
          <td className={`numeric outstanding${summary.outstandingAmount > 0 ? "" : " done"}`}><strong>{money(summary.outstandingAmount)}</strong>{summary.outstandingAmount === 0 && summary.targetAmount > 0 && <span><Check size={14} /> 완료</span>}</td>
          <td className="actions"><button className="button" onClick={() => updateProject((current) => ({ ...current, expenses: current.expenses.map((expense) => expense.payerId === summary.personId && expense.paymentSource === "personal" ? { ...expense, settledAmount: expense.settlementTargetAmount, settledAt: new Date().toISOString().slice(0, 10) } : expense) }))}>전액 정산</button></td>
        </tr>;
      })}</tbody>
    </table>}
    {summaries.length === 0 && <div className="empty-state"><strong>개인 선결제 내역이 없습니다</strong><span>지출의 결제자를 지정하면 표시됩니다.</span></div>}
    <div className="privacy-note">이름, 계좌, 정산 상태는 제출 파일에 들어가지 않습니다.</div>
  </section>;
}

/** 행사에 따라 Excel 양식, 지출 항목, 환입 계산이 바뀐다. */
function EventTypeField({ project, updateProject, showLabel = false }: { project: ProjectData; showLabel?: boolean; updateProject: (updater: (project: ProjectData) => ProjectData) => void }) {
  return <label className="field full event-type-field">{showLabel && <span>행사</span>}
    <select aria-label="행사" value={projectEventType(project)} onChange={(event) => { const eventType = event.currentTarget.value as EventType; updateProject((current) => ({ ...current, meta: { ...current.meta, eventType } })); }}>
      {EVENT_DEFINITIONS.map((definition) => <option key={definition.id} value={definition.id}>{definition.label}</option>)}
    </select>
    <small>회계보고서 양식과 지출 항목이 행사에 맞게 바뀝니다.</small>
  </label>;
}

function SettingsView({ project, projectFilePath, updateProject }: { project: ProjectData; projectFilePath?: string; updateProject: (updater: (project: ProjectData) => ProjectData) => void }) {
  const meta = project.meta;
  const setMeta = (key: keyof ProjectData["meta"], value: string | number) => updateProject((current) => ({ ...current, meta: { ...current.meta, [key]: value } }));
  return <section className="page settings-page">
    <section className="form-section"><h2>행사</h2><div className="field-grid"><EventTypeField project={project} updateProject={updateProject} /></div></section>
    <section className="form-section"><h2>회계 구분</h2><div className="field-grid">
      <label className="field full accounting-region-setting"><select aria-label="회계 구분" value={projectAccountingRegion(project)} onChange={(event) => setMeta("accountingRegion", event.currentTarget.value)}><option value="domestic">국내 회계</option><option value="overseas">해외 회계</option></select><small>해외 회계에서는 루피·엔 지출을 입력할 수 있습니다.</small></label>
    </div></section>
    <section className="form-section"><h2>팀</h2><div className="field-grid">
        <Field label="공동체" value={meta.community} onChange={(value) => setMeta("community", value)} />
        <Field label="그룹" value={meta.groupName} onChange={(value) => setMeta("groupName", value)} />
        <Field label="팀 이름" value={meta.teamName} onChange={(value) => setMeta("teamName", value)} />
        <Field label="사역지" value={meta.destination} onChange={(value) => setMeta("destination", value)} />
        {projectEventType(project) === "christmas-blessing-2026" && <Field label="사역 내용" value={meta.ministryContent ?? ""} placeholder="성탄예배, 새벽송, 공연" onChange={(value) => setMeta("ministryContent", value)} />}
    </div></section>
    <section className="form-section"><h2>일정과 인원</h2><div className="field-grid">
        <Field label="출발일" type="date" value={meta.startDate} onChange={(value) => setMeta("startDate", value)} />
        <Field label="도착일" type="date" value={meta.endDate} onChange={(value) => setMeta("endDate", value)} />
        <Field label="인원" type="number" value={String(meta.headcount)} onChange={(value) => setMeta("headcount", Number(value))} />
        <Field label="제출일" type="date" value={meta.submissionDate} onChange={(value) => setMeta("submissionDate", value)} />
    </div></section>
    <details className="form-section disclosure"><summary>제출용 담당자 · 연락처</summary><div className="field-grid">
        <Field label="담당 교역자" value={meta.pastorName} onChange={(value) => setMeta("pastorName", value)} />
        <span className="field-gap" aria-hidden="true" />
        <Field label="팀장" value={meta.leaderName} onChange={(value) => setMeta("leaderName", value)} />
        <Field label="팀장 연락처" value={meta.leaderPhone} onChange={(value) => setMeta("leaderPhone", value)} />
        <Field label="회계" value={meta.accountantName} onChange={(value) => setMeta("accountantName", value)} />
        <Field label="회계 연락처" value={meta.accountantPhone} onChange={(value) => setMeta("accountantPhone", value)} />
    </div></details>
    <details className="form-section people-panel disclosure"><summary>정산 이름 관리 · {project.people.length}명</summary><div>
      <div className="people-rows">{project.people.map((person) => <div className="person-edit-row" key={person.id}><input value={person.name} onChange={(event) => updateProject((current) => ({ ...current, people: current.people.map((item) => item.id === person.id ? { ...item, name: event.target.value } : item) }))} placeholder="이름" /><input value={person.bankMemo} onChange={(event) => updateProject((current) => ({ ...current, people: current.people.map((item) => item.id === person.id ? { ...item, bankMemo: event.target.value } : item) }))} placeholder="은행·계좌 메모 (선택)" /><button className="icon-button" aria-label="정산 대상자 삭제" onClick={() => updateProject((current) => ({ ...current, people: current.people.filter((item) => item.id !== person.id), expenses: current.expenses.map((expense) => expense.payerId === person.id ? { ...expense, payerId: undefined } : expense) }))}><Trash2 size={15} /></button></div>)}{project.people.length === 0 && <div className="empty-state compact"><strong>개인 선결제자가 없습니다</strong><span>지출에 이름을 적으면 자동으로 추가됩니다.</span></div>}</div>
    </div></details>
    <section className="form-section storage"><h2>저장 위치</h2><p>{projectFilePath || (!isTauri() ? "이 브라우저. 다른 기기로 옮기려면 .barun으로 백업하세요." : "아직 저장하지 않음")}</p></section>
  </section>;
}

function ExpenseEditor({ project, expense, updateProject, onToast, onClose, onSave, feedback }: { feedback: string | null; project: ProjectData; expense: Expense; updateProject: (updater: (project: ProjectData) => ProjectData) => void; onToast: (message: string) => void; onClose: () => void; onSave: (expense: Expense, payerName?: string) => Promise<boolean> }) {
  const receiptFlowWidthMm = receiptBookFlowWidthMm(project.receiptBookSideMarginMm);
  const initialDraftRef = useRef<Expense>({
    ...expense,
    content: expenseContentForEditor(expense),
    itemDetails: "",
  });
  const [draft, setDraft] = useState<Expense>(initialDraftRef.current);
  const [discardPrompt, setDiscardPrompt] = useState(false);
  const [editorSection, setEditorSection] = useState<"entry" | "receipt" | "payer">("entry");
  const [contentEdited, setContentEdited] = useState(false);
  const initialPayerNameRef = useRef(project.people.find((person) => person.id === expense.payerId)?.name ?? "");
  const [payerName, setPayerName] = useState(initialPayerNameRef.current);
  const [previewAttachment, setPreviewAttachment] = useState<Attachment | null>(null);
  const [inlineAttachmentId, setInlineAttachmentId] = useState<string | null>(expense.attachments[0]?.id ?? null);
  const [clipboardTarget, setClipboardTarget] = useState<"receipt" | "fuel" | null>(null);
  const [attachmentProcessingTarget, setAttachmentProcessingTarget] = useState<"receipt" | "fuel" | null>(null);
  const [submitBusy, setSubmitBusy] = useState(false);
  const [offlineDimensionUnit, setOfflineDimensionUnit] = useState<MeasurementUnit>("cm");
  const hasUnsavedDraft = contentEdited
    || payerName !== initialPayerNameRef.current
    || JSON.stringify(draft) !== JSON.stringify(initialDraftRef.current);
  useEffect(() => {
    if (isTauri() || (!hasUnsavedDraft && !attachmentProcessingTarget && !submitBusy)) return;
    const warnBeforeReload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeReload);
    return () => window.removeEventListener("beforeunload", warnBeforeReload);
  }, [attachmentProcessingTarget, hasUnsavedDraft, submitBusy]);
  const update = <K extends keyof Expense>(key: K, value: Expense[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const moveAttachment = (attachmentId: string, offset: -1 | 1) => setDraft((current) => {
    const currentIndex = current.attachments.findIndex((attachment) => attachment.id === attachmentId);
    const nextIndex = currentIndex + offset;
    if (currentIndex < 0 || nextIndex < 0 || nextIndex >= current.attachments.length) return current;
    const attachments = [...current.attachments];
    [attachments[currentIndex], attachments[nextIndex]] = [attachments[nextIndex], attachments[currentIndex]];
    return { ...current, attachments };
  });
  const addAttachments = (attachments: Attachment[]) => {
    setDraft((current) => ({
      ...current,
      attachments: [...current.attachments, ...attachments.map((attachment) => ({ ...attachment, kind: current.receiptMode === "online-printable" ? "online-receipt" as const : "offline-preview" as const }))],
    }));
    setInlineAttachmentId((current) => current ?? attachments[0]?.id ?? null);
  };
  useEffect(() => {
    if (draft.receiptMode !== "online-printable") return;
    if (!draft.attachments.some((attachment) => attachment.id === inlineAttachmentId)) {
      setInlineAttachmentId(draft.attachments[0]?.id ?? null);
    }
  }, [draft.attachments, draft.receiptMode, inlineAttachmentId]);
  const attach = async () => {
    if (!project.projectDirectory) { onToast("먼저 .barun 프로젝트를 저장해 주세요."); return; }
    if (attachmentProcessingTarget) return;
    setAttachmentProcessingTarget("receipt");
    try {
      const imported = await importAttachments(project.projectDirectory);
      if (imported.length === 0) return;
      const attachments = (await Promise.all(imported.map((attachment) => normalizeAttachmentToImages(project.projectDirectory!, attachment)))).flat();
      addAttachments(attachments);
      const conversionCount = imported.filter(attachmentNeedsImageNormalization).length;
      onToast(conversionCount > 0
        ? `${imported.length}개 파일을 가져오고 PDF·HEIF를 포함한 ${attachments.length}개 이미지를 만들었습니다.`
        : `${attachments.length}개 이미지를 첨부했습니다.`);
    } catch (error) {
      onToast(error instanceof Error ? error.message : "첨부파일을 가져오지 못했습니다.");
    } finally {
      setAttachmentProcessingTarget(null);
    }
  };
  const projectedExpenses = project.expenses.some((item) => item.id === draft.id)
    ? project.expenses.map((item) => item.id === draft.id ? draft : item)
    : [...project.expenses, draft];
  const liveReconciliation = reconciliationSummary({ ...project, expenses: projectedExpenses });
  const commonExchangeRates = projectExchangeRates(project);
  const eventType = projectEventType(project);
  const noteCategory = supportNoteCategory(eventType);
  const firstTeamMinistryId = sortAndNumberExpenses(projectedExpenses).find((item) => item.category === noteCategory)?.id;
  const automaticTeamMinistryNote = teamMinistryAutoNote({ ...project, expenses: projectedExpenses });
  useEffect(() => {
    const isAutomaticTarget = Boolean(automaticTeamMinistryNote) && draft.category === noteCategory && draft.id === firstTeamMinistryId;
    if (!isAutomaticTarget && draft.noteMode === "auto" && isAutoTeamMinistryNote(draft.note)) {
      setDraft((current) => ({ ...current, note: "", noteMode: undefined }));
      return;
    }
    const shouldWrite = isAutomaticTarget
      && draft.noteMode !== "manual"
      && (draft.noteMode === "auto" || !draft.note.trim() || isAutoTeamMinistryNote(draft.note));
    if (!shouldWrite || draft.note === automaticTeamMinistryNote) return;
    setDraft((current) => ({ ...current, note: automaticTeamMinistryNote, noteMode: "auto" }));
  }, [automaticTeamMinistryNote, draft.category, draft.id, draft.note, draft.noteMode, firstTeamMinistryId, noteCategory]);
  const offlineHolders = offlineHoldersForExpense(draft);
  const addDraftOfflineHolder = () => {
    const previous = offlineHolders.at(-1);
    update("offlineHolders", [...offlineHolders, {
      id: crypto.randomUUID(),
      widthMm: previous?.widthMm ?? 82,
      heightMm: previous?.heightMm ?? 62,
    }]);
  };
  const updateDraftOfflineHolder = (holderId: string, values: Partial<OfflineReceiptHolder>) => update(
    "offlineHolders",
    offlineHolders.map((holder) => holder.id === holderId ? { ...holder, ...values } : holder),
  );
  const removeDraftOfflineHolder = (holderId: string) => {
    if (offlineHolders.length <= 1) return;
    update("offlineHolders", offlineHolders.filter((holder) => holder.id !== holderId));
  };
  const fuelEvidence = project.categoryEvidence.find((evidence) => evidence.category === "transport" && evidence.kind === "fuel-calculation");
  const appendFuelEvidenceAttachments = (attachments: Attachment[]) => updateProject((current) => {
    const existing = current.categoryEvidence.find((evidence) => evidence.category === "transport" && evidence.kind === "fuel-calculation");
    const fuelAttachments = attachments.map((attachment) => ({ ...attachment, kind: "other" as const }));
    const categoryEvidence = existing
      ? current.categoryEvidence.map((evidence) => evidence.id === existing.id ? { ...evidence, attachments: [...evidence.attachments, ...fuelAttachments] } : evidence)
      : [...current.categoryEvidence, { id: crypto.randomUUID(), category: "transport" as const, kind: "fuel-calculation" as const, title: "교통비 공통 주유비 산정 증빙", attachments: fuelAttachments, offlineHolders: [] }];
    return { ...current, categoryEvidence };
  });
  const addFuelEvidence = async () => {
    if (!project.projectDirectory) { onToast("먼저 .barun 프로젝트를 저장해 주세요."); return; }
    if (attachmentProcessingTarget) return;
    setAttachmentProcessingTarget("fuel");
    try {
      const imported = await importAttachments(project.projectDirectory);
      if (imported.length === 0) return;
      const attachments = (await Promise.all(imported.map((attachment) => normalizeAttachmentToImages(project.projectDirectory!, attachment))))
        .flat()
        .map((attachment) => ({ ...attachment, kind: "other" as const }));
      appendFuelEvidenceAttachments(attachments);
      onToast(`공통 주유비 산정 증빙 ${attachments.length}개를 추가했습니다.`);
    } catch (error) {
      onToast(error instanceof Error ? error.message : "주유비 산정 증빙을 가져오지 못했습니다.");
    } finally {
      setAttachmentProcessingTarget(null);
    }
  };
  const armClipboardPaste = (target: "receipt" | "fuel") => {
    if (!project.projectDirectory) {
      onToast("클립보드 이미지를 넣으려면 먼저 .barun 프로젝트를 저장해 주세요.");
      return;
    }
    if (attachmentProcessingTarget) return;
    const next = clipboardTarget === target ? null : target;
    setClipboardTarget(next);
    onToast(next
      ? `${target === "fuel" ? "공통 주유비 산정 증빙" : "이 영수증"}에 붙여넣을 준비가 됐습니다. 이제 ⌘V / Ctrl+V를 누르세요.`
      : "클립보드 붙여넣기 대기를 취소했습니다.");
  };
  useEffect(() => {
    const fuelTargetAvailable = draft.category === "transport" && draft.isFuel;
    if ((clipboardTarget === "fuel" && !fuelTargetAvailable) || (clipboardTarget === "receipt" && draft.receiptMode !== "online-printable")) {
      setClipboardTarget(null);
    }
  }, [clipboardTarget, draft.category, draft.isFuel, draft.receiptMode]);
  useEffect(() => {
    if (!clipboardTarget) return;
    const handlePaste = async (event: ClipboardEvent) => {
      const file = clipboardImageFile(event);
      if (!file) {
        onToast("클립보드에 이미지가 없습니다. 이미지를 복사한 뒤 다시 붙여넣어 주세요.");
        return;
      }
      event.preventDefault();
      if (!project.projectDirectory) {
        setClipboardTarget(null);
        onToast("클립보드 이미지를 넣으려면 먼저 .barun 프로젝트를 저장해 주세요.");
        return;
      }
      const target = clipboardTarget;
      setClipboardTarget(null);
      setAttachmentProcessingTarget(target);
      try {
        const attachment = await importClipboardAttachment(project.projectDirectory, file);
        const normalized = await normalizeAttachmentToImages(project.projectDirectory, attachment);
        if (target === "fuel") {
          appendFuelEvidenceAttachments(normalized);
          onToast("클립보드 이미지를 공통 주유비 산정 증빙에 붙여넣었습니다.");
        } else {
          addAttachments(normalized);
          onToast("클립보드 이미지를 이 영수증에 붙여넣었습니다.");
        }
      } catch (error) {
        onToast(error instanceof Error ? error.message : "클립보드 이미지를 붙여넣지 못했습니다.");
      } finally {
        setAttachmentProcessingTarget(null);
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [clipboardTarget, project.projectDirectory, onToast]);
  const removeFuelEvidence = (attachmentId: string) => updateProject((current) => ({
    ...current,
    categoryEvidence: current.categoryEvidence.map((evidence) => evidence.id === fuelEvidence?.id
      ? { ...evidence, attachments: evidence.attachments.filter((attachment) => attachment.id !== attachmentId) }
      : evidence),
  }));
  const addFuelOfflineHolder = () => {
    const holder: OfflineReceiptHolder = { id: crypto.randomUUID(), widthMm: 82, heightMm: 62 };
    updateProject((current) => {
      const existing = current.categoryEvidence.find((evidence) => evidence.category === "transport" && evidence.kind === "fuel-calculation");
      const categoryEvidence = existing
        ? current.categoryEvidence.map((evidence) => evidence.id === existing.id ? { ...evidence, offlineHolders: [...(evidence.offlineHolders ?? []), holder] } : evidence)
        : [...current.categoryEvidence, { id: crypto.randomUUID(), category: "transport" as const, kind: "fuel-calculation" as const, title: "교통비 공통 주유비 산정 증빙", attachments: [], offlineHolders: [holder] }];
      return { ...current, categoryEvidence };
    });
    onToast("인쇄 후 산정 자료를 붙일 오프라인 부착칸을 추가했습니다.");
  };
  const updateFuelOfflineHolder = (holderId: string, values: Partial<OfflineReceiptHolder>) => updateProject((current) => ({
    ...current,
    categoryEvidence: current.categoryEvidence.map((evidence) => evidence.id === fuelEvidence?.id
      ? { ...evidence, offlineHolders: (evidence.offlineHolders ?? []).map((holder) => holder.id === holderId ? { ...holder, ...values } : holder) }
      : evidence),
  }));
  const removeFuelOfflineHolder = (holderId: string) => updateProject((current) => ({
    ...current,
    categoryEvidence: current.categoryEvidence.map((evidence) => evidence.id === fuelEvidence?.id
      ? { ...evidence, offlineHolders: (evidence.offlineHolders ?? []).filter((holder) => holder.id !== holderId) }
      : evidence),
  }));
  const inlineAttachment = draft.receiptMode === "online-printable"
    ? draft.attachments.find((attachment) => attachment.id === inlineAttachmentId) ?? draft.attachments[0]
    : undefined;
  const contentExamples = (eventType === "christmas-blessing-2026" ? CHRISTMAS_CONTENT_EXAMPLES[draft.category] : undefined) ?? EXPENSE_CONTENT_EXAMPLES[draft.category];
  const saveDraft = expenseForSaveFromEditor(expense, draft, contentEdited);
  const missingRequiredFields = [
    !draft.date ? "날짜" : "",
    !draft.content.trim() ? "내용" : "",
    draft.amount <= 0 ? "금액" : "",
    draft.paymentSource === "personal" && !payerName.trim() ? "먼저 결제한 사람" : "",
  ].filter(Boolean);
  const canSaveExpense = missingRequiredFields.length === 0;
  const receiptAttachmentBusy = attachmentProcessingTarget === "receipt";
  const fuelAttachmentBusy = attachmentProcessingTarget === "fuel";
  const canSubmitExpense = canSaveExpense && attachmentProcessingTarget === null && !submitBusy;
  const submitExpense = async () => {
    if (!canSubmitExpense) return;
    setSubmitBusy(true);
    const saved = await onSave(saveDraft, payerName);
    if (!saved) setSubmitBusy(false);
  };
  const editorTitle = project.expenses.some((item) => item.id === expense.id) ? "지출 수정" : "새 지출 등록";
  const isOnline = draft.receiptMode === "online-printable";
  const closeEditor = () => {
    if (submitBusy || attachmentProcessingTarget) return;
    if (hasUnsavedDraft) setDiscardPrompt(true);
    else onClose();
  };
  const sections = [
    { id: "entry", label: "지출 정보" },
    { id: "receipt", label: isOnline ? `온라인 증빙 · ${draft.attachments.length}` : "영수증 · 실물" },
    { id: "payer", label: draft.paymentSource === "personal" ? "개인 정산" : "결제자 · 팀비" },
  ] as const;
  return <><DialogSurface label={editorTitle} className="modal-backdrop no-print" onClose={closeEditor}>
    <div className={`expense-drawer ${isOnline ? "with-preview" : "entry-only"}`}>
      <div className="drawer-header"><h2>{editorTitle}</h2>
        <button className="icon-button" aria-label="지출 편집 닫기" onClick={closeEditor} disabled={submitBusy || Boolean(attachmentProcessingTarget)}><X size={20} /></button>
      </div>
      <div className="expense-editor-workspace">
        {isOnline && <ExpenseEvidencePane project={project} expense={draft} attachment={inlineAttachment}
          clipboardPasteArmed={clipboardTarget === "receipt"} attachmentBusy={receiptAttachmentBusy}
          onSelectAttachment={setInlineAttachmentId} onExpandAttachment={setPreviewAttachment}
          onAttach={attach} onArmClipboardPaste={() => armClipboardPaste("receipt")} />}
        <div className="editor-form">
          <div className="editor-sections" role="group" aria-label="지출 편집 항목">
            {sections.map((section) => <button type="button" key={section.id}
              aria-pressed={editorSection === section.id} onClick={() => { setEditorSection(section.id); setClipboardTarget(null); }}>
              {section.label}
            </button>)}
          </div>
          <div className="drawer-body" key={editorSection}>
            {editorSection === "entry" && <>
    <div className="field-grid editor-grid"><label className="field"><span>항목</span><select value={draft.category} onChange={(event) => update("category", event.target.value as CategoryId)}>{eventCategories(eventType).map((category) => <option key={category.id} value={category.id}>{category.number}. {category.label}</option>)}</select></label><Field label="날짜" type="date" value={draft.date} onChange={(value) => update("date", value)} /><ExpenseAmountField project={project} expense={draft} onAmountChange={(value) => update("amount", value)} onCurrencyChange={(currency) => setDraft((current) => ({ ...current, currency, exchangeRateToKrw: undefined, settlementTargetMode: "auto" }))} /><div className="field full expense-content-field"><label htmlFor="expense-content">내용</label><textarea id="expense-content" value={draft.content} onChange={(event) => { setContentEdited(true); update("content", event.target.value); }} placeholder="지출 목적, 품목·규격·수량, 대상" /><details className="expense-content-examples disclosure"><summary>작성 예시 · {contentExamples[0]}</summary><ol>{contentExamples.map((example, index) => <li key={example}><span>{index + 1}</span><code>{example}</code></li>)}</ol></details><small>항목명{draft.category === "meals" && "과 식사 인원"}은 Excel에 자동으로 붙습니다.</small></div>{draft.category === "meals" && <Field label="식사 인원" type="number" value={String(draft.mealHeadcount || "")} onChange={(value) => update("mealHeadcount", Number(value))} />}{draft.category === "transport" && <label className="check-field"><input type="checkbox" checked={draft.isFuel} onChange={(event) => update("isFuel", event.target.checked)} /><Fuel size={17} /><span><strong>주유비 지출</strong><small>산정 증빙 필요</small></span></label>}<label className="field full note-field"><span>비고</span><textarea value={draft.note} onChange={(event) => setDraft((current) => ({ ...current, note: event.target.value, noteMode: "manual" }))} placeholder="금전출납부 비고란에 표시됩니다" />{automaticTeamMinistryNote && draft.category === noteCategory && draft.id === firstTeamMinistryId && <button type="button" className="note-auto-button" onClick={() => setDraft((current) => ({ ...current, note: automaticTeamMinistryNote, noteMode: "auto" }))}><RotateCcw size={13} /> 지원금·회비 비고 자동 작성</button>}</label></div>
    {supportedCategories(eventType).includes(draft.category) && <div className="support-allocation-field selected automatic"><span className="support-allocation-check"><Check size={14} /></span><span><strong>팀별사역지원금 사용액으로 자동 계산</strong><small>남으면 환입, 넘으면 팀회비로 충당합니다.</small></span></div>}
    </>}
    {editorSection === "receipt" && <>
    {draft.category === "transport" && draft.isFuel && <div className={`fuel-evidence-panel ${clipboardTarget === "fuel" ? "paste-waiting" : ""} ${fuelAttachmentBusy ? "processing" : ""}`} aria-busy={fuelAttachmentBusy}>
      <div className="fuel-evidence-heading"><div>{fuelAttachmentBusy ? <LoaderCircle className="spin" size={19} /> : <Fuel size={19} />}<span><strong>{fuelAttachmentBusy ? "증빙 이미지를 변환하고 있습니다" : "공통 주유비 산정 증빙"}</strong><small>{fuelAttachmentBusy ? "잠시만 기다려 주세요." : "첫 주유비 지출 앞에 배치됩니다."}</small></span></div><div className="fuel-evidence-actions"><button type="button" className="button secondary" onClick={addFuelEvidence} disabled={!project.projectDirectory || attachmentProcessingTarget !== null}>{fuelAttachmentBusy ? <LoaderCircle className="spin" size={15} /> : <FileImage size={15} />} {fuelAttachmentBusy ? "변환 중" : "온라인 파일"}</button><button type="button" className={`button secondary clipboard-arm-button ${clipboardTarget === "fuel" ? "active" : ""}`} aria-pressed={clipboardTarget === "fuel"} onClick={() => armClipboardPaste("fuel")} disabled={!project.projectDirectory || attachmentProcessingTarget !== null}><ClipboardPaste size={15} /> {clipboardTarget === "fuel" ? "붙여넣기 대기 중" : "클립보드"}</button><button type="button" className="button secondary" onClick={addFuelOfflineHolder} disabled={attachmentProcessingTarget !== null}><ReceiptText size={15} /> 오프라인 칸</button></div></div>
      {fuelAttachmentBusy && <div className="attachment-processing-message" role="status" aria-live="polite"><LoaderCircle className="spin" size={16} /><span><strong>파일을 처리하는 중입니다</strong><small>완료되면 목록에 자동으로 나타납니다.</small></span></div>}
      {clipboardTarget === "fuel" && <div className="clipboard-waiting-message"><ClipboardPaste size={15} /><span><strong>공통 주유비 증빙에 붙여넣습니다</strong><small>이제 ⌘V / Ctrl+V를 누르세요. 한 장을 붙이면 대기 상태가 자동으로 끝납니다.</small></span></div>}
      {(fuelEvidence?.attachments.length ?? 0) > 0 && <div className="fuel-evidence-subheading">온라인 산정 자료 {fuelEvidence!.attachments.length}개</div>}
      {fuelEvidence?.attachments.map((attachment, index) => <div className="fuel-evidence-row" key={attachment.id}><span>{index + 1}</span><button type="button" className="attachment-preview-trigger" onClick={() => setPreviewAttachment(attachment)} title="클릭하여 확대 보기">{attachment.originalName}</button><button type="button" className="icon-button" aria-label="온라인 주유비 산정 증빙 삭제" onClick={() => removeFuelEvidence(attachment.id)}><X size={14} /></button></div>)}
      {(fuelEvidence?.offlineHolders?.length ?? 0) > 0 && <div className="fuel-evidence-subheading">오프라인 부착칸 {fuelEvidence!.offlineHolders!.length}개</div>}
      {fuelEvidence?.offlineHolders?.map((holder, index) => <div className="offline-holder-row fuel-offline-holder-row" key={holder.id}><span className="holder-index">{index + 1}</span><strong>산정 자료 {index + 1}</strong><label><span>가로</span><MeasurementInput ariaLabel={`산정 자료 ${index + 1} 가로`} valueMm={holder.widthMm} minMm={32} maxMm={receiptFlowWidthMm} unit={offlineDimensionUnit} onUnitChange={setOfflineDimensionUnit} onCommit={(widthMm) => updateFuelOfflineHolder(holder.id, { widthMm })} /></label><b>×</b><label><span>세로</span><MeasurementInput ariaLabel={`산정 자료 ${index + 1} 세로`} valueMm={holder.heightMm} minMm={20} maxMm={262} unit={offlineDimensionUnit} onUnitChange={setOfflineDimensionUnit} onCommit={(heightMm) => updateFuelOfflineHolder(holder.id, { heightMm })} /></label><button type="button" className="icon-button" aria-label={`오프라인 주유비 산정 증빙 ${index + 1} 삭제`} onClick={() => removeFuelOfflineHolder(holder.id)}><Trash2 size={14} /></button></div>)}
      {!fuelEvidence?.attachments.length && !fuelEvidence?.offlineHolders?.length && <div className="fuel-evidence-empty"><AlertCircle size={15} /> 파일이나 오프라인 칸을 하나 이상 추가하세요.</div>}
    </div>}
    <div className="editor-section"><div className="section-title"><div><span>영수증 형태</span></div></div><div className="choice-cards"><button className={draft.receiptMode === "offline-original" ? "selected" : ""} onClick={() => setDraft((current) => ({ ...current, receiptMode: "offline-original", offlineHolders: offlineHoldersForExpense(current), attachments: current.attachments.map((attachment) => ({ ...attachment, kind: "offline-preview" })) }))}><ReceiptText size={22} /><strong>오프라인 실물</strong><span>출력 후 원본 부착</span></button><button className={draft.receiptMode === "online-printable" ? "selected" : ""} onClick={() => setDraft((current) => ({ ...current, receiptMode: "online-printable", attachments: current.attachments.map((attachment, index) => attachment.kind === "offline-preview" ? { ...attachment, kind: index === 0 ? "online-receipt" : "other" } : attachment) }))}><FileImage size={22} /><strong>온라인 자료</strong><span>이미지 함께 출력</span></button></div>{draft.receiptMode === "offline-original" && <><label className="original-confirm"><input type="checkbox" checked={draft.originalConfirmed} onChange={(event) => update("originalConfirmed", event.target.checked)} /><Check size={15} /><span>제출할 실물 영수증 원본을 보관 중입니다.</span></label><div className="offline-holder-setup"><div className="offline-holder-heading"><span><strong>실물 부착칸 {offlineHolders.length}개</strong><small>큰 영수증은 접지 말고 잘라 조각 수만큼 추가하세요.</small></span><button type="button" className="button secondary" onClick={addDraftOfflineHolder}><Plus size={15} /> 영수증 추가</button></div>{offlineHolders.map((holder, index) => <div className="offline-holder-row" key={holder.id}><span className="holder-index">{index + 1}</span><strong>실물 조각 {index + 1}</strong><label><span>가로</span><MeasurementInput ariaLabel={`실물 조각 ${index + 1} 가로`} valueMm={holder.widthMm} minMm={32} maxMm={receiptFlowWidthMm} unit={offlineDimensionUnit} onUnitChange={setOfflineDimensionUnit} onCommit={(widthMm) => updateDraftOfflineHolder(holder.id, { widthMm })} /></label><b>×</b><label><span>세로</span><MeasurementInput ariaLabel={`실물 조각 ${index + 1} 세로`} valueMm={holder.heightMm} minMm={20} maxMm={262} unit={offlineDimensionUnit} onUnitChange={setOfflineDimensionUnit} onCommit={(heightMm) => updateDraftOfflineHolder(holder.id, { heightMm })} /></label><button type="button" className="icon-button" aria-label={`실물 부착칸 ${index + 1} 삭제`} disabled={offlineHolders.length <= 1} onClick={() => removeDraftOfflineHolder(holder.id)}><Trash2 size={14} /></button></div>)}</div></>}
      {draft.receiptMode === "online-printable" && <><div className={`attachment-box ${clipboardTarget === "receipt" ? "paste-waiting" : ""} ${receiptAttachmentBusy ? "processing" : ""}`} aria-busy={receiptAttachmentBusy}><div>{receiptAttachmentBusy ? <LoaderCircle className="spin" size={23} /> : <ScanLine size={23} />}<span><strong>{receiptAttachmentBusy ? "영수증 이미지를 변환하고 있습니다" : draft.attachments.length ? `${draft.attachments.length}개 첨부됨` : "영수증 사진·PDF·아이폰 HEIF"}</strong><small>{receiptAttachmentBusy ? "잠시만 기다려 주세요." : project.projectDirectory ? "" : "프로젝트를 먼저 저장하면 첨부할 수 있습니다."}</small></span></div><button type="button" className={`button secondary attachment-action-button clipboard-arm-button ${clipboardTarget === "receipt" ? "active" : ""}`} aria-pressed={clipboardTarget === "receipt"} onClick={() => armClipboardPaste("receipt")} disabled={!project.projectDirectory || attachmentProcessingTarget !== null}><ClipboardPaste size={16} /> {clipboardTarget === "receipt" ? "붙여넣기 대기 중 · ⌘V / Ctrl+V" : "클립보드 붙여넣기"}</button><button className="button secondary attachment-action-button" onClick={attach} disabled={!project.projectDirectory || attachmentProcessingTarget !== null}>{receiptAttachmentBusy ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />} {receiptAttachmentBusy ? "변환 중" : "파일 여러 개 선택"}</button></div>{receiptAttachmentBusy && <div className="attachment-processing-message receipt" role="status" aria-live="polite"><LoaderCircle className="spin" size={16} /><span><strong>파일을 처리하는 중입니다</strong><small>완료될 때까지 이 화면을 그대로 두세요.</small></span></div>}{clipboardTarget === "receipt" && <div className="clipboard-waiting-message receipt"><ClipboardPaste size={15} /><span><strong>이 영수증에 붙여넣습니다</strong><small>이제 ⌘V / Ctrl+V를 누르세요. 한 장을 붙이면 대기 상태가 자동으로 끝납니다.</small></span></div>}{draft.attachments.map((attachment, index) => <div className="attachment-row" key={attachment.id}><span className="attachment-sequence" aria-label={`첨부 순서 ${index + 1}`}>{index + 1}</span><button type="button" className="attachment-preview-trigger" onClick={() => { setInlineAttachmentId(attachment.id); setPreviewAttachment(attachment); }} title="클릭하여 확대 보기"><span className="attachment-file-icon"><FileImage size={15} /></span><span className="attachment-file-copy"><strong>{attachment.originalName}</strong></span></button><label className="attachment-kind-field"><span>자료 유형</span><select aria-label={`${attachment.originalName} 자료 유형`} value={attachment.kind} onChange={(event) => update("attachments", draft.attachments.map((item) => item.id === attachment.id ? { ...item, kind: event.target.value as Attachment["kind"] } : item))}><option value="online-receipt">영수증</option><option value="card-slip">카드전표</option><option value="transaction-statement">거래명세서</option><option value="order-detail">주문상세</option><option value="insurance-certificate">보험증권</option><option value="transfer-proof">이체확인</option><option value="other">기타</option></select></label><div className="attachment-row-actions"><div className="attachment-order-controls" role="group" aria-label={`${attachment.originalName} 순서 변경`}><button type="button" title="위로 이동" aria-label={`${attachment.originalName} 위로 이동`} disabled={index === 0} onClick={() => moveAttachment(attachment.id, -1)}><ChevronUp size={14} /></button><button type="button" title="아래로 이동" aria-label={`${attachment.originalName} 아래로 이동`} disabled={index === draft.attachments.length - 1} onClick={() => moveAttachment(attachment.id, 1)}><ChevronDown size={14} /></button></div><button type="button" className="attachment-delete-button" title="첨부 삭제" aria-label={`${attachment.originalName} 첨부파일 삭제`} onClick={() => update("attachments", draft.attachments.filter((item) => item.id !== attachment.id))}><Trash2 size={14} /></button></div></div>)}</>}
    </div>
    </>}
    {editorSection === "payer" && <div className="editor-section internal-section"><div className="section-title"><div><span>누가 결제했나요?</span></div></div><div className="choice-cards payment"><button className={draft.paymentSource === "team" ? "selected" : ""} onClick={() => update("paymentSource", "team")}><WalletCards size={20} /><span><strong>팀비로 결제</strong></span></button><button className={draft.paymentSource === "personal" ? "selected" : ""} onClick={() => update("paymentSource", "personal")}><Users size={20} /><span><strong>개인이 먼저 결제</strong></span></button></div>{draft.paymentSource === "personal" && <div className="payer-inline"><label className="field"><span>먼저 결제한 사람</span><input list="known-payers" value={payerName} onChange={(event) => { const name = event.target.value; setPayerName(name); const existing = project.people.find((person) => person.name === name); update("payerId", existing?.id); }} placeholder="이름" /><datalist id="known-payers">{project.people.filter((person) => person.name.trim()).map((person) => <option value={person.name} key={person.id} />)}</datalist>{payerName.trim() && !project.people.some((person) => person.name === payerName) && <small>새 이름으로 등록됩니다.</small>}</label><div className="field-grid settlement-fields"><MoneyField label="돌려줄 금액 (원화)" value={draft.settlementTargetMode === "manual" ? draft.settlementTargetAmount : expenseAmountKrw(draft, commonExchangeRates)} onChange={(value) => setDraft((current) => ({ ...current, settlementTargetAmount: value, settlementTargetMode: "manual" }))} /><MoneyField label="이미 돌려준 금액 (원화)" value={draft.settledAmount} onChange={(value) => update("settledAmount", value)} /></div>{isForeignExpense(draft) && !hasExchangeRateForCurrency(expenseCurrency(draft), commonExchangeRates) && <small className="settlement-rate-hint">공통 환율을 입력하기 전에는 0원으로 계산됩니다.</small>}</div>}<div className="internal-caption"><BadgeCheck size={15} /> 제출 파일에는 표시되지 않습니다.</div></div>}
    </div></div></div>{feedback && <p role="status" className="editor-feedback">{feedback}</p>}<div className="drawer-footer">
    <span className={`editor-balance ${liveReconciliation.difference === 0 ? "balanced" : "unbalanced"}`}>차액 <strong>{money(liveReconciliation.difference)}</strong></span>
    <div className="drawer-footer-actions">
      <button className="button ghost" onClick={closeEditor} disabled={submitBusy || Boolean(attachmentProcessingTarget)}>취소</button>
      <div id="expense-save-requirements" className={`expense-save-requirements ${canSubmitExpense ? "complete" : "incomplete"}`} role="status" aria-live="polite">
        {attachmentProcessingTarget || submitBusy ? <LoaderCircle className="spin" size={18} /> : canSaveExpense ? <BadgeCheck size={18} /> : <AlertCircle size={18} />}
        <span><strong>{submitBusy ? "저장 중" : attachmentProcessingTarget ? "첨부 처리 중" : canSaveExpense ? "입력 완료" : `${missingRequiredFields.join(" · ")} 필요`}</strong></span>
      </div>
      <button className="button accent" onClick={() => void submitExpense()} disabled={!canSubmitExpense} aria-describedby="expense-save-requirements">{attachmentProcessingTarget || submitBusy ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />} {submitBusy ? "저장 중" : attachmentProcessingTarget ? "첨부 처리 중" : "내역 반영"}</button>
    </div>
  </div></div></DialogSurface>
    {discardPrompt && <DialogSurface className="discard-backdrop" label="변경 사항 확인" onClose={() => setDiscardPrompt(false)}>
      <section className="discard-card"><h2>입력 중인 지출을 닫을까요?</h2>
        <p>반영하지 않은 변경 사항은 사라집니다.</p>
        <div><button className="button primary" onClick={() => setDiscardPrompt(false)}>계속 작성</button>
          <button className="button ghost" onClick={onClose}>저장하지 않고 닫기</button></div>
      </section>
    </DialogSurface>}
    {previewAttachment && <AttachmentPreviewModal project={project} attachment={previewAttachment} onClose={() => setPreviewAttachment(null)} />}</>;
}

function ExpenseEvidencePane({ project, expense, attachment, clipboardPasteArmed, attachmentBusy, onSelectAttachment, onExpandAttachment, onAttach, onArmClipboardPaste }: { project: ProjectData; expense: Expense; attachment?: Attachment; clipboardPasteArmed: boolean; attachmentBusy: boolean; onSelectAttachment: (id: string) => void; onExpandAttachment: (attachment: Attachment) => void; onAttach: () => void; onArmClipboardPaste: () => void }) {
  return <aside className={`expense-evidence-pane online ${clipboardPasteArmed ? "paste-waiting" : ""} ${attachmentBusy ? "processing" : ""}`} aria-busy={attachmentBusy}><div className="expense-evidence-heading"><span>{attachmentBusy ? <LoaderCircle className="spin" size={20} /> : <FileImage size={20} />}</span><div><strong>{attachmentBusy ? "이미지 변환 중" : "영수증"}</strong></div><em className={attachmentBusy ? "processing" : ""}>{attachmentBusy ? <><LoaderCircle className="spin" size={11} /> 변환 중</> : `${expense.attachments.length}개`}</em></div><div className="inline-evidence-stage">{attachmentBusy
    ? <div className="inline-evidence-processing" role="status" aria-live="polite"><LoaderCircle className="spin" size={42} /><strong>이미지로 변환하고 있습니다</strong></div>
    : attachment
      ? <InlineExpenseAttachmentPreview project={project} attachment={attachment} onExpand={() => onExpandAttachment(attachment)} />
      : <div className="inline-evidence-empty"><ScanLine size={42} /><strong>첨부된 영수증이 없습니다</strong><div className="inline-evidence-actions"><button className="button secondary" onClick={onAttach} disabled={!project.projectDirectory}><Plus size={16} /> 파일 선택</button><button className={`button secondary clipboard-arm-button ${clipboardPasteArmed ? "active" : ""}`} aria-pressed={clipboardPasteArmed} onClick={onArmClipboardPaste} disabled={!project.projectDirectory}><ClipboardPaste size={16} /> {clipboardPasteArmed ? "이제 ⌘V / Ctrl+V" : "클립보드 붙여넣기"}</button></div></div>}</div>{expense.attachments.length > 0 && <div className="inline-evidence-tabs">{expense.attachments.map((item, index) => <button type="button" className={item.id === attachment?.id ? "active" : ""} onClick={() => onSelectAttachment(item.id)} key={item.id}><span>{index + 1}</span><strong>{item.originalName}</strong></button>)}</div>}</aside>;
}

function InlineExpenseAttachmentPreview({ project, attachment, onExpand }: { project: ProjectData; attachment: Attachment; onExpand: () => void }) {
  const { source, failed } = useAttachmentPreviewSource(project, attachment);
  const needsConversion = attachmentNeedsImageNormalization(attachment);
  return <>{source && !needsConversion
    ? <button type="button" className="inline-evidence-image" onClick={onExpand} title="클릭하여 크게 보기"><img src={source} alt={attachment.originalName} /><span><Eye size={15} /> 크게 보기</span></button>
    : <div className="inline-evidence-loading">{failed || needsConversion ? <AlertCircle size={30} /> : <LoaderCircle className="spin" size={30} />}<strong>{needsConversion ? "PDF·HEIF 이미지 변환이 필요합니다" : failed ? "첨부 이미지를 읽지 못했습니다" : "영수증 이미지를 불러오는 중입니다"}</strong><span>{needsConversion ? "프로젝트를 다시 열면 이미지 변환을 다시 시도합니다." : failed ? "프로젝트 파일에서 첨부 경로를 확인해 주세요." : attachment.originalName}</span></div>}</>;
}

function AttachmentPreviewModal({ project, attachment, onClose }: { project: ProjectData; attachment: Attachment; onClose: () => void }) {
  const { source, failed } = useAttachmentPreviewSource(project, attachment, "render");
  return <DialogSurface className="attachment-preview-backdrop no-print" label={`${attachment.originalName} 미리보기`} onClose={onClose}>
    <div className="attachment-preview-modal">
      <div className="attachment-preview-header"><div><FileImage size={19} /><span><strong>{attachment.originalName}</strong></span></div><button className="icon-button" aria-label="미리보기 닫기" onClick={onClose}><X size={19} /></button></div>
      <div className="attachment-preview-body">{source ? attachmentNeedsImageNormalization(attachment) ? <div className="preview-conversion-needed"><FileImage size={36} /><strong>PDF·HEIF를 이미지로 변환하는 중이거나 변환에 실패했습니다.</strong><span>프로젝트를 다시 열면 자동 변환을 다시 시도합니다.</span></div> : <img src={source} alt={attachment.originalName} /> : <span>{failed ? "첨부 이미지를 읽지 못했습니다. 프로젝트 파일을 다시 열어 주세요." : "첨부 이미지를 불러오는 중입니다."}</span>}</div>
    </div>
  </DialogSurface>;
}

function ReceiptExportControl({ format, onFormatChange, onExport, busy, disabled }: { format: ReceiptExportFormat; onFormatChange: (format: ReceiptExportFormat) => void; onExport: () => void; busy: "excel" | ReceiptExportFormat | boolean | null; disabled: boolean }) {
  const isBusy = busy === "pdf" || busy === "docx" || busy === true;
  const formatName = format === "pdf" ? "PDF" : "Word";
  return <div className="receipt-export-control no-print" role="group" aria-label="영수증철 저장">
    <span className="receipt-export-label"><ReceiptText size={15} /><strong>영수증철</strong></span>
    <span className="receipt-export-divider" aria-hidden="true" />
    <select aria-label="영수증철 저장 형식" value={format} onChange={(event) => onFormatChange(event.target.value as ReceiptExportFormat)} disabled={isBusy}>
      <option value="pdf">PDF</option>
      <option value="docx">Word</option>
    </select>
    <button className="button" aria-label={`영수증철 ${formatName} 저장`} onClick={onExport} disabled={disabled}><Download size={15} /> {isBusy ? `${formatName} 생성 중` : "저장"}</button>
  </div>;
}
type MeasurementUnit = "cm" | "mm";

const formatEditableNumber = (value: number) => Number(value.toFixed(2)).toString();

function DeferredNumberInput({ ariaLabel, value, min, max, step, onCommit }: { ariaLabel: string; value: number; min: number; max: number; step: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState(formatEditableNumber(value));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(formatEditableNumber(value));
  }, [editing, value]);
  const commit = () => {
    const parsed = Number(draft.replace(",", "."));
    if (!Number.isFinite(parsed)) {
      setDraft(formatEditableNumber(value));
      return;
    }
    const normalized = Math.min(max, Math.max(min, parsed));
    setDraft(formatEditableNumber(normalized));
    onCommit(normalized);
  };
  return <input
    type="number"
    inputMode="decimal"
    aria-label={ariaLabel}
    min={min}
    max={max}
    step={step}
    value={draft}
    onFocus={() => setEditing(true)}
    onChange={(event) => {
      const next = event.currentTarget.value.replace(",", ".");
      if (!/^\d*(?:\.\d*)?$/.test(next)) return;
      setDraft(next);
      const parsed = Number(next);
      if (next !== "" && Number.isFinite(parsed) && parsed >= min && parsed <= max) onCommit(parsed);
    }}
    onBlur={() => { setEditing(false); commit(); }}
    onKeyDown={(event) => {
      if (event.key === "Enter") event.currentTarget.blur();
      if (event.key === "Escape") {
        setDraft(formatEditableNumber(value));
        event.currentTarget.blur();
      }
    }}
  />;
}

function MeasurementInput({ ariaLabel, valueMm, minMm, maxMm, unit, onUnitChange, onCommit }: { ariaLabel: string; valueMm: number; minMm: number; maxMm: number; unit: MeasurementUnit; onUnitChange: (unit: MeasurementUnit) => void; onCommit: (valueMm: number) => void }) {
  const unitScale = unit === "cm" ? 10 : 1;
  return <>
    <DeferredNumberInput ariaLabel={`${ariaLabel} (${unit})`} value={valueMm / unitScale} min={minMm / unitScale} max={maxMm / unitScale} step={unit === "cm" ? 0.1 : 1} onCommit={(value) => onCommit(Math.round(value * unitScale * 10) / 10)} />
    <select aria-label={`${ariaLabel} 단위`} value={unit} onChange={(event) => onUnitChange(event.currentTarget.value as MeasurementUnit)}><option value="cm">cm</option><option value="mm">mm</option></select>
  </>;
}

function Field({ label, value, onChange, type = "text", placeholder, helper }: { label: string; value: string; onChange: (value: string) => void; type?: string; placeholder?: string; helper?: string }) { return <label className="field"><span>{label}</span><input type={type} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />{helper && <small>{helper}</small>}</label>; }
function MoneyField({ label, value, onChange, placeholder, helper, full = false }: { label: string; value: number; onChange: (value: number) => void; placeholder?: string; helper?: string; full?: boolean }) { return <label className={`field ${full ? "full" : ""}`}><span>{label}</span><MoneyInput value={value} placeholder={placeholder} onChange={onChange} />{helper && <small>{helper}</small>}</label>; }

function ExpenseAmountField({ project, expense, onAmountChange, onCurrencyChange }: {
  project: ProjectData;
  expense: Expense;
  onAmountChange: (value: number) => void;
  onCurrencyChange: (currency: CurrencyCode) => void;
}) {
  const currency = expenseCurrency(expense);
  const canChooseCurrency = projectAccountingRegion(project) === "overseas" || currency !== "KRW";
  return <label className={`field expense-amount-field${canChooseCurrency ? " full" : ""}`}>
    <span>결제 금액</span>
    <div className="expense-amount-control">
      {canChooseCurrency && <select aria-label="결제 통화" value={currency} onChange={(event) => onCurrencyChange(event.currentTarget.value as CurrencyCode)}>
        {CURRENCY_DEFINITIONS.map((definition) => <option value={definition.code} key={definition.code}>{definition.code} · {definition.label}</option>)}
      </select>}
      <MoneyInput aria-label={`${currencyDefinition(currency).label} 금액`} value={expense.amount} placeholder="0" onChange={onAmountChange} />
      {!canChooseCurrency && <em>원</em>}
    </div>
    {isForeignExpense(expense) && <small>환율은 회계 입력·검토에서 통화별로 한 번만 입력합니다.</small>}
  </label>;
}

function newExpense(project: ProjectData): Expense {
  const id = crypto.randomUUID();
  return { id, createdOrder: Math.max(0, ...project.expenses.map((expense) => expense.createdOrder)) + 1, category: "transport", date: "", content: "", amount: 0, currency: "KRW", note: "", receiptMode: "offline-original", originalConfirmed: false, attachments: [], offlineHolders: [{ id: crypto.randomUUID(), widthMm: 82, heightMm: 62 }], itemDetails: "", isFuel: false, paymentSource: "team", settlementTargetAmount: 0, settlementTargetMode: "auto", settledAmount: 0, settlementStatus: "not-applicable" };
}

export default App;
