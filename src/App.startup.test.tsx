// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import * as desktop from "./lib/desktop";
import { createEmptyProject } from "./types";

vi.mock("./lib/receipt-pdf", () => ({}));
vi.mock("./lib/pdf-to-images", () => ({
  attachmentNeedsImagePreparation: () => false,
  attachmentNeedsImageNormalization: () => false,
}));
vi.mock("./lib/desktop", async (original) => ({
  ...await original<typeof desktop>(),
  isTauri: vi.fn(() => false),
  draftWorkspace: vi.fn(async (id: string) => "/drafts/" + id),
  loadBrowserRecoveryProject: vi.fn(async () => null),
  saveBrowserRecoveryProject: vi.fn(async () => undefined),
  clearBrowserRecoveryProject: vi.fn(async () => undefined),
  auditBrowserProjectAssets: vi.fn(async () => ({ missingPaths: [] })),
}));

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value() { this.setAttribute("open", ""); } },
    close: { configurable: true, value() { this.removeAttribute("open"); } },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.mocked(desktop.isTauri).mockReturnValue(false);
});

it("빈 장부에서 바로 지출을 입력하고 증빙·결제자를 열어도 작성 중인 값이 유지된다", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "회계 입력·검토" });
  expect(screen.getByRole("button", { name: "수입 관리 펼치기" }).getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "지출 등록" }));
  const editor = within(screen.getByRole("dialog", { name: "새 지출 등록" }));
  fireEvent.change(editor.getByLabelText("내용"), { target: { value: "버스 승차권" } });
  fireEvent.click(editor.getByRole("button", { name: "영수증 · 실물" }));
  expect(editor.getByText("실물 부착칸 1개")).toBeTruthy();
  fireEvent.click(editor.getByRole("button", { name: "결제자 · 팀비" }));
  fireEvent.click(editor.getByRole("button", { name: "지출 정보" }));
  expect((editor.getByLabelText("내용") as HTMLTextAreaElement).value).toBe("버스 승차권");
  fireEvent.click(editor.getByRole("button", { name: "지출 편집 닫기" }));
  fireEvent.click(screen.getByRole("button", { name: "계속 작성" }));
  expect((editor.getByLabelText("내용") as HTMLTextAreaElement).value).toBe("버스 승차권");
});

it("팀 이름과 지출이 없는 수입 전용 장부도 복구하고 새 장부로 바꾸기 전에 확인한다", async () => {
  const project = createEmptyProject();
  project.duesPerPerson = 3000;
  project.meta.headcount = 2;
  vi.mocked(desktop.loadBrowserRecoveryProject).mockResolvedValueOnce(project);
  render(<App />);
  await screen.findByText("총 6,000원");
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    fireEvent.click(screen.getByRole("button", { name: "새 프로젝트" }));
    expect(desktop.clearBrowserRecoveryProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "새 프로젝트" }));
    await screen.findByText("총 0원");
    expect(desktop.clearBrowserRecoveryProject).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "지출 등록" })).toBeTruthy();
  } finally {
    confirm.mockRestore();
  }
});

it("다섯 화면 모두 메뉴와 이어지는 한글 제목 하나만 있는 공통 머리글을 표시한다", async () => {
  render(<App />);
  const nav = within(await screen.findByRole("navigation"));
  for (const [menu, title] of [
    ["진행 현황", "진행 현황"], ["1. 회계 입력·검토", "회계 입력·검토"],
    ["2. 영수증철 편집", "영수증철 편집"], ["3. 정산 확인", "정산 확인"],
    ["프로젝트 설정", "프로젝트 설정"],
  ]) {
    fireEvent.click(nav.getByRole("button", { name: menu, exact: false }));
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent?.trim()).toBe(title);
    expect(heading.closest("header")!.querySelector("p, .eyebrow")).toBeNull();
  }
});

it("설치형 첫 장부도 파일 선택 없이 첨부용 폴더를 준비한다", async () => {
  vi.mocked(desktop.isTauri).mockReturnValue(true);
  render(<App />);
  await waitFor(() => expect(JSON.parse(localStorage.getItem("accounting-assistant-project")!).projectDirectory).toMatch(/^\/drafts\//));
  expect(screen.getByRole("button", { name: "지출 등록" })).toBeTruthy();
});

it("수입과 검토를 독립적으로 접어도 지출표와 공통 환율, 검산 결과가 남는다", async () => {
  const project = createEmptyProject();
  project.meta.accountingRegion = "overseas";
  project.duesPerPerson = 300;
  project.meta.headcount = 1;
  project.expenses.push({
    id: "train", category: "transport", createdOrder: 1, date: "2026-12-09", content: "기차표",
    amount: 10, currency: "JPY", note: "", itemDetails: "", isFuel: false,
    receiptMode: "offline-original", originalConfirmed: false, attachments: [],
    paymentSource: "team", settlementStatus: "not-applicable", settlementTargetAmount: 0, settledAmount: 0,
  });
  vi.mocked(desktop.loadBrowserRecoveryProject).mockResolvedValueOnce(project);
  render(<App />);
  const ledger = within(await screen.findByRole("table"));
  const toggle = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  toggle("수입 관리 펼치기");
  toggle("자동 검토 펼치기");
  expect(screen.getByRole("region", { name: "수입 관리" })).toBeTruthy();
  toggle("수입 관리 접기");
  expect(screen.queryByRole("region", { name: "수입 관리" })).toBeNull();
  expect(screen.getByRole("region", { name: "자동 검토" })).toBeTruthy();
  toggle("자동 검토 접기");
  expect(screen.queryByRole("region", { name: "자동 검토" })).toBeNull();
  const rates = within(screen.getByRole("region", { name: "공통 환율" }));
  const [input] = rates.getAllByRole("textbox");
  expect(rates.getAllByRole("textbox")).toHaveLength(1);
  fireEvent.change(input, { target: { value: "30" } });
  expect(ledger.getByText("= 300원")).toBeTruthy();
  expect(screen.getByText("차액").parentElement?.textContent).toContain("0원");
});

it("테마 버튼으로 라이트와 다크를 바꾸고 다음 실행에도 유지한다", async () => {
  localStorage.removeItem("accounting-assistant-theme");
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "다크 모드" }));
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  expect(localStorage.getItem("accounting-assistant-theme")).toBe("dark");
  fireEvent.click(screen.getByRole("button", { name: "라이트 모드" }));
  expect(document.documentElement.classList.contains("dark")).toBe(false);
  expect(localStorage.getItem("accounting-assistant-theme")).toBe("light");
});
