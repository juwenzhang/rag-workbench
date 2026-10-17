import { Monitor, Moon, Sun } from "lucide-react";
import type { ThemeMode } from "../lib/theme";

/**
 * Three-state theme control. Icons only — the topbar already carries four chips,
 * and the active state is what the eye needs to read, not the label. Labels stay
 * in `title`/`aria-label` for keyboard and screen-reader users.
 */
const OPTIONS: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "浅色主题", icon: Sun },
  { value: "dark", label: "深色主题", icon: Moon },
  { value: "system", label: "跟随系统", icon: Monitor },
];

export function ThemeSwitcher({ mode, onChange }: { mode: ThemeMode; onChange: (mode: ThemeMode) => void }) {
  return (
    <div className="theme-switch" role="group" aria-label="界面主题">
      {OPTIONS.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          className={`theme-switch-option${mode === value ? " is-active" : ""}`}
          aria-pressed={mode === value}
          aria-label={label}
          title={label}
          onClick={() => onChange(value)}
        >
          <Icon size={14} />
        </button>
      ))}
    </div>
  );
}
