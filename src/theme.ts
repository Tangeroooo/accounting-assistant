/** 라이트·다크 테마. shadcn/ui처럼 <html>의 .dark로 전환하고, 직접 고르기 전에는 기기 설정을 따른다. */
export type Theme = "light" | "dark";

const STORAGE_KEY = "accounting-assistant-theme";
const systemQuery = () => window.matchMedia?.("(prefers-color-scheme: dark)");

function savedTheme(): Theme | null {
  const saved = localStorage.getItem(STORAGE_KEY);
  return saved === "light" || saved === "dark" ? saved : null;
}

export const currentTheme = (): Theme => savedTheme() ?? (systemQuery()?.matches ? "dark" : "light");

export function applyTheme(theme: Theme) {
  const { classList } = document.documentElement;
  classList.toggle("dark", theme === "dark");
  classList.toggle("light", theme === "light");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#0a0a0a" : "#ffffff");
}

export function saveTheme(theme: Theme) {
  localStorage.setItem(STORAGE_KEY, theme);
  applyTheme(theme);
}

/** 직접 고른 테마가 없을 때만 기기 설정 변화를 따라간다. */
export function followSystemTheme(onChange: (theme: Theme) => void) {
  const query = systemQuery();
  const update = () => {
    if (savedTheme()) return;
    applyTheme(currentTheme());
    onChange(currentTheme());
  };
  query?.addEventListener("change", update);
  return () => query?.removeEventListener("change", update);
}
