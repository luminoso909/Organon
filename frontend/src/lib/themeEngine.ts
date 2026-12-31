import type { ITheme } from "@xterm/xterm";
import type { AppearanceSettings, FontTheme, ThemeSeedColors } from "@/types/api";

export interface ThemePreset {
  id: string;
  label: string;
  subtitle: string;
  light: ThemeSeedColors;
  dark: ThemeSeedColors;
  /** 5 swatch dots for visual preset card preview */
  swatches: [string, string, string, string, string];
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: "default",
    label: "Slate Blue",
    subtitle: "现代蓝灰",
    light: { background: "#FAFAFB", foreground: "#1F2328", accent: "#2F6FEB" },
    dark: { background: "#111317", foreground: "#E6EDF3", accent: "#58A6FF" },
    swatches: ["#2F6FEB", "#FAFAFB", "#1F2328", "#111317", "#58A6FF"],
  },
  {
    id: "editorial",
    label: "Claude",
    subtitle: "暖白陶土",
    light: { background: "#FAF8F5", foreground: "#2B2623", accent: "#C96442" },
    dark: { background: "#191715", foreground: "#ECE7E1", accent: "#DA7756" },
    swatches: ["#C96442", "#FAF8F5", "#2B2623", "#191715", "#DA7756"],
  },
  {
    id: "linear",
    label: "Linear",
    subtitle: "极简靛紫",
    light: { background: "#FFFFFF", foreground: "#18181B", accent: "#5E6AD2" },
    dark: { background: "#0E0F12", foreground: "#F4F4F5", accent: "#7C86E8" },
    swatches: ["#5E6AD2", "#FFFFFF", "#18181B", "#0E0F12", "#7C86E8"],
  },
  {
    id: "academic",
    label: "Academic",
    subtitle: "沉静学院蓝",
    light: { background: "#F8FAFC", foreground: "#1E293B", accent: "#2B4C7E" },
    dark: { background: "#0F141D", foreground: "#E2E8F0", accent: "#6B93D6" },
    swatches: ["#2B4C7E", "#F8FAFC", "#1E293B", "#0F141D", "#6B93D6"],
  },
  {
    id: "rosewood",
    label: "Rosewood",
    subtitle: "轻盈莓红",
    light: { background: "#FDFBFB", foreground: "#272124", accent: "#BE3E6A" },
    dark: { background: "#161214", foreground: "#F2EBEF", accent: "#E06C94" },
    swatches: ["#BE3E6A", "#FDFBFB", "#272124", "#161214", "#E06C94"],
  },
  {
    id: "monochrome",
    label: "Monochrome",
    subtitle: "极简黑白",
    light: { background: "#FFFFFF", foreground: "#171717", accent: "#171717" },
    dark: { background: "#0A0A0A", foreground: "#EDEDED", accent: "#EDEDED" },
    swatches: ["#52525B", "#FFFFFF", "#171717", "#0A0A0A", "#A1A1AA"],
  },
];

export const FONT_THEME_STACKS: Record<
  FontTheme,
  { label: string; ui: string; reading: string; mono: string }
> = {
  "modern-sans": {
    label: "Modern Sans (Inter / SF)",
    ui: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'PingFang SC', 'Helvetica Neue', sans-serif",
    reading:
      "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'PingFang SC', 'Hiragino Sans GB', sans-serif",
    mono: "'JetBrains Mono', 'SF Mono', 'Fira Code', ui-monospace, Menlo, monospace",
  },
  "editorial-serif": {
    label: "Editorial Serif (阅读书卷)",
    ui: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'PingFang SC', sans-serif",
    reading:
      "'New York', 'Iowan Old Style', 'Georgia', 'Songti SC', 'Noto Serif SC', serif",
    mono: "'JetBrains Mono', 'SF Mono', ui-monospace, Menlo, monospace",
  },
  "academic-mix": {
    label: "Academic Mix (推导精读)",
    ui: "'SF Pro Text', 'Inter', 'PingFang SC', system-ui, sans-serif",
    reading:
      "'Charter', 'Cambria', 'Georgia', 'PingFang SC', 'Noto Serif SC', serif",
    mono: "'SF Mono', 'Menlo', 'Consolas', ui-monospace, monospace",
  },
  "mono-focus": {
    label: "Mono Focus (工程专注)",
    ui: "'SF Mono', 'JetBrains Mono', ui-monospace, 'PingFang SC', monospace",
    reading: "'SF Mono', 'JetBrains Mono', ui-monospace, 'PingFang SC', monospace",
    mono: "'SF Mono', 'JetBrains Mono', ui-monospace, Menlo, monospace",
  },
};

export function resolveEffectiveMode(mode: AppearanceSettings["mode"]): "light" | "dark" {
  if (mode === "light" || mode === "dark") return mode;
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

function parseHex(hex: string): [number, number, number] {
  const cleaned = hex.replace("#", "").trim();
  const full =
    cleaned.length === 3
      ? cleaned
          .split("")
          .map((c) => c + c)
          .join("")
      : cleaned.padEnd(6, "0").slice(0, 6);
  const num = Number.parseInt(full, 16);
  if (Number.isNaN(num)) return [128, 128, 128];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("")
  );
}

export function mixHex(hexA: string, hexB: string, weightA: number): string {
  const [r1, g1, b1] = parseHex(hexA);
  const [r2, g2, b2] = parseHex(hexB);
  const w = Math.max(0, Math.min(1, weightA));
  return toHex(r1 * w + r2 * (1 - w), g1 * w + g2 * (1 - w), b1 * w + b2 * (1 - w));
}

export function getContrastText(bgHex: string): string {
  const [r, g, b] = parseHex(bgHex);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? "#111317" : "#FFFFFF";
}

export function isValidHex(value: string): boolean {
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value.trim());
}

export function applyThemeToDocument(appearance: AppearanceSettings): "light" | "dark" {
  const effective = resolveEffectiveMode(appearance.mode);
  const seed = effective === "dark" ? appearance.dark : appearance.light;
  const root = document.documentElement;
  const stacks = FONT_THEME_STACKS[appearance.font_theme] ?? FONT_THEME_STACKS["modern-sans"];

  root.dataset.themeMode = effective;
  root.dataset.markdownTinted = appearance.markdown_tinted ? "true" : "false";

  // 3 seed colors
  root.style.setProperty("--org-bg", seed.background);
  root.style.setProperty("--org-fg", seed.foreground);
  root.style.setProperty("--org-accent", seed.accent);
  root.style.setProperty("--org-accent-fg", getContrastText(seed.accent));

  // Derived surface hierarchy (clean, crisp US desktop SaaS feel)
  const isDark = effective === "dark";
  root.style.setProperty(
    "--org-surface",
    isDark ? mixHex(seed.background, "#FFFFFF", 0.96) : "#FFFFFF"
  );
  root.style.setProperty(
    "--org-surface-subtle",
    isDark
      ? mixHex(seed.background, seed.foreground, 0.95)
      : mixHex(seed.background, seed.foreground, 0.97)
  );
  root.style.setProperty(
    "--org-hover",
    mixHex(seed.background, seed.foreground, isDark ? 0.92 : 0.94)
  );
  root.style.setProperty(
    "--org-border",
    mixHex(seed.background, seed.foreground, isDark ? 0.88 : 0.89)
  );
  root.style.setProperty(
    "--org-border-strong",
    mixHex(seed.background, seed.foreground, isDark ? 0.78 : 0.78)
  );
  root.style.setProperty(
    "--org-muted",
    mixHex(seed.foreground, seed.background, isDark ? 0.62 : 0.58)
  );
  root.style.setProperty(
    "--org-accent-soft",
    mixHex(seed.accent, seed.background, isDark ? 0.18 : 0.11)
  );
  root.style.setProperty(
    "--org-accent-ring",
    mixHex(seed.accent, seed.background, isDark ? 0.45 : 0.35)
  );
  root.style.setProperty(
    "--org-idea-bg",
    mixHex(seed.foreground, seed.background, isDark ? 0.14 : 0.08)
  );
  root.style.setProperty(
    "--org-idea-underline",
    mixHex(seed.foreground, seed.background, isDark ? 0.48 : 0.42)
  );

  // Typography, Global UI Scale & Dynamic Content Width (compress margins first, then content)
  const scale = Math.max(85, Math.min(135, Math.round(appearance.ui_scale || 100)));
  root.style.setProperty("--org-ui-scale", String(scale));
  root.style.fontSize = `${(16 * scale) / 100}px`;

  const widthPct = Math.max(50, Math.min(100, Math.round(appearance.content_width_pct ?? 50)));
  const maxWidthCss =
    widthPct >= 100
      ? "100%"
      : `min(100%, ${Math.round(768 + ((widthPct - 50) / 50) * 860)}px)`;
  root.style.setProperty("--org-content-max-width", maxWidthCss);

  root.style.setProperty("--org-font-ui", stacks.ui);
  root.style.setProperty("--org-font-reading", stacks.reading);
  root.style.setProperty("--org-font-mono", stacks.mono);
  root.style.setProperty("--org-size-ui", `${appearance.font_size_ui}px`);
  root.style.setProperty("--org-size-reading", `${appearance.font_size_reading}px`);
  root.style.setProperty("--org-size-terminal", `${appearance.font_size_terminal}px`);

  // Persist resolved theme snapshot for zero-flash first-paint boot in index.html
  try {
    const vars: Record<string, string> = {};
    for (let i = 0; i < root.style.length; i += 1) {
      const prop = root.style[i];
      if (prop.startsWith("--org-")) {
        vars[prop] = root.style.getPropertyValue(prop);
      }
    }
    window.localStorage.setItem(
      "organon.theme.boot.v1",
      JSON.stringify({
        theme: effective,
        mdTinted: root.dataset.mdTinted ?? "true",
        fontSize: root.style.fontSize,
        vars,
      })
    );
  } catch {
    // Ignore storage quota / privacy mode errors
  }

  return effective;
}

export function deriveXtermTheme(appearance: AppearanceSettings): ITheme {
  const effective = resolveEffectiveMode(appearance.mode);
  const seed = effective === "dark" ? appearance.dark : appearance.light;
  const isDark = effective === "dark";

  return {
    background: isDark ? mixHex(seed.background, "#FFFFFF", 0.97) : "#FFFFFF",
    foreground: seed.foreground,
    cursor: seed.accent,
    cursorAccent: seed.background,
    selectionBackground: mixHex(seed.accent, seed.background, isDark ? 0.34 : 0.22),
    black: isDark ? "#27272A" : "#1F2328",
    red: isDark ? "#F87171" : "#CF222E",
    green: isDark ? "#4ADE80" : "#1A7F37",
    yellow: isDark ? "#FACC15" : "#9A6700",
    blue: seed.accent,
    magenta: isDark ? "#C084FC" : "#8250DF",
    cyan: isDark ? "#22D3EE" : "#0E7490",
    white: isDark ? "#E4E4E7" : "#6E7781",
    brightBlack: isDark ? "#71717A" : "#57606A",
    brightRed: isDark ? "#FCA5A5" : "#A40E26",
    brightGreen: isDark ? "#86EFAC" : "#116329",
    brightYellow: isDark ? "#FDE047" : "#7D4E00",
    brightBlue: mixHex(seed.accent, isDark ? "#FFFFFF" : "#000000", 0.78),
    brightMagenta: isDark ? "#D8B4FE" : "#6639BA",
    brightCyan: isDark ? "#67E8F9" : "#155E75",
    brightWhite: isDark ? "#FFFFFF" : "#24292F",
  };
}
