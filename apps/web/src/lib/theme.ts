/**
 * Theme preference handling.
 *
 * Three modes are offered, but the DOM only ever sees two: `system` is resolved
 * against the OS preference before it is written, so CSS needs no third branch
 * and no `@media` duplication. The resolved value is stored on <html data-theme>,
 * which the token layer keys off.
 */
export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "rag-workbench.theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Read the user's choice, defaulting to the OS like every other app. */
export function readThemeMode(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") return stored;
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the default
    // still works, it just will not be remembered.
  }
  return "system";
}

export function storeThemeMode(mode: ThemeMode): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Same as above: remembering the choice is a convenience, not a requirement.
  }
}

export function systemTheme(): ResolvedTheme {
  return window.matchMedia?.(DARK_QUERY).matches ? "dark" : "light";
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  return mode === "system" ? systemTheme() : mode;
}

/** Applying the theme also keeps the browser chrome colour in step. */
export function applyTheme(resolved: ResolvedTheme): void {
  document.documentElement.dataset.theme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", resolved === "dark" ? "#0f1014" : "#f7f8fa");
}

/**
 * Notifies when the OS switches between light and dark. Only meaningful while
 * the mode is `system`; returns an unsubscribe for the effect cleanup.
 */
export function watchSystemTheme(onChange: (resolved: ResolvedTheme) => void): () => void {
  const media = window.matchMedia?.(DARK_QUERY);
  if (!media) return () => undefined;
  const listener = (event: MediaQueryListEvent) => onChange(event.matches ? "dark" : "light");
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
