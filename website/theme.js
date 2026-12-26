/* 앱(src/theme.ts)과 같은 저장 키를 쓴다. 앱과 이 페이지 중 어디서 고르든 같은 테마로 보인다. */
(() => {
  const storageKey = "accounting-assistant-theme";
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

  const savedTheme = () => {
    try {
      const saved = localStorage.getItem(storageKey);
      return saved === "light" || saved === "dark" ? saved : null;
    } catch {
      return null;
    }
  };
  const currentTheme = () => savedTheme() ?? (systemDark.matches ? "dark" : "light");

  const applyTheme = () => {
    const dark = currentTheme() === "dark";
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.classList.toggle("light", !dark);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0a0a0a" : "#ffffff");
    const toggle = document.querySelector(".theme-toggle");
    if (toggle) {
      toggle.title = dark ? "라이트 모드" : "다크 모드";
      toggle.setAttribute("aria-label", toggle.title);
    }
  };

  // 화면이 그려지기 전에 테마를 정한다.
  applyTheme();
  systemDark.addEventListener("change", applyTheme);
  window.addEventListener("storage", (event) => { if (event.key === storageKey) applyTheme(); });
  document.addEventListener("DOMContentLoaded", () => {
    applyTheme();
    document.querySelector(".theme-toggle")?.addEventListener("click", () => {
      const next = currentTheme() === "dark" ? "light" : "dark";
      try { localStorage.setItem(storageKey, next); } catch { /* 저장이 막힌 브라우저에서는 바꾸지 않는다. */ }
      applyTheme();
    });
  });
})();
