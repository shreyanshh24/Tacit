export const THEME_KEY = "tacit-theme";

// Apply the saved preference before the first paint. CSS handles System mode.
export const themeScript = `try {
  const theme = localStorage.getItem(${JSON.stringify(THEME_KEY)});
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch {}`;
