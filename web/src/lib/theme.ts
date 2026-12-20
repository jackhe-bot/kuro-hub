export type ThemeMode = "light" | "dark";

const STORAGE_KEY = "homenet-theme";

export function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    // ignore storage errors
  }
  return "light";
}

export function applyTheme(theme: ThemeMode): void {
  const isDark = theme === "dark";
  document.documentElement.classList.toggle("dark", isDark);
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent("homenet:theme-change", { detail: { theme } }));
  // Notify any embedded plugin iframes
  document.querySelectorAll<HTMLIFrameElement>("iframe").forEach((iframe) => {
    try {
      iframe.contentWindow?.postMessage({ type: "kuro:theme-change", theme }, "*");
    } catch {
      // ignore cross-origin
    }
  });
}
