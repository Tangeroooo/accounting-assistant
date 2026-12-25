import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { currentTheme, followSystemTheme, saveTheme } from "../theme";

export default function ThemeToggle() {
  const [theme, setTheme] = useState(currentTheme);
  useEffect(() => followSystemTheme(setTheme), []);
  const next = theme === "dark" ? "light" : "dark";
  const label = next === "dark" ? "다크 모드" : "라이트 모드";
  return <button type="button" className="button ghost theme-toggle" aria-label={label} title={label} onClick={() => { saveTheme(next); setTheme(next); }}>
    {next === "dark" ? <Moon size={16} /> : <Sun size={16} />}<span>{label}</span>
  </button>;
}
