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

it("설치형 첫 장부도 파일 선택 없이 첨부용 폴더를 준비한다", async () => {
  vi.mocked(desktop.isTauri).mockReturnValue(true);
  render(<App />);
  await waitFor(() => expect(JSON.parse(localStorage.getItem("accounting-assistant-project")!).projectDirectory).toMatch(/^\/drafts\//));
  expect(screen.getByRole("button", { name: "지출 등록" })).toBeTruthy();
});
