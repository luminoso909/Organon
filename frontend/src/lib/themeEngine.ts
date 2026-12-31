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

function paintTheme(root: HTMLElement, appearance: AppearanceSettings, effective: "light" | "dark") {
  const seed = effective === "dark" ? appearance.dark : appearance.light;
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

  // Controlled 4-color semantic palette for charts, vectors & interactive visuals
  const p1 = seed.accent;
  const p2 = isDark ? "#6BB89F" : "#3B7A68";
  const p3 = isDark ? "#DFAA68" : "#B57634";
  const p4 = isDark ? "#9E8FD8" : "#6B5CA5";
  const softWeight = isDark ? 0.2 : 0.12;
  root.style.setProperty("--org-palette-1", p1);
  root.style.setProperty("--org-palette-2", p2);
  root.style.setProperty("--org-palette-3", p3);
  root.style.setProperty("--org-palette-4", p4);
  root.style.setProperty("--org-palette-1-soft", mixHex(p1, seed.background, softWeight));
  root.style.setProperty("--org-palette-2-soft", mixHex(p2, seed.background, softWeight));
  root.style.setProperty("--org-palette-3-soft", mixHex(p3, seed.background, softWeight));
  root.style.setProperty("--org-palette-4-soft", mixHex(p4, seed.background, softWeight));
  root.style.setProperty("--org-line-height", "1.75");
  root.style.setProperty("--org-radius", "10px");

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

}

export function applyThemeToDocument(appearance: AppearanceSettings): "light" | "dark" {
  const effective = resolveEffectiveMode(appearance.mode);
  const root = document.documentElement;
  paintTheme(root, appearance, effective);
  try {
    const alt = document.createElement("div");
    if (appearance.mode === "system") {
      paintTheme(alt, appearance, effective === "light" ? "dark" : "light");
    }
    const snapshot = (el: HTMLElement) => Object.fromEntries(
      Array.from(el.style).filter(k => k.startsWith("--org-")).map(k => [k, el.style.getPropertyValue(k)])
    );
    window.localStorage.setItem("organon.theme.boot.v1", JSON.stringify({
      mode: appearance.mode,
      theme: effective,
      mdTinted: root.dataset.markdownTinted,
      fontSize: root.style.fontSize,
      vars: snapshot(root),
      alternate: snapshot(alt),
    }));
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

export const INTERACTIVE_THEME_SYNC_MSG = "organon-theme-sync";

export interface InteractiveThemePayload {
  mode: "light" | "dark";
  vars: Record<string, string>;
}

/**
 * Compute the complete controlled CSS variable contract injected into
 * interactive HTML iframes so they always match Organon's active theme,
 * typography, line-height, and 4-color semantic palette.
 */
export function collectInteractiveThemePayload(
  appearance: AppearanceSettings
): InteractiveThemePayload {
  const effective = resolveEffectiveMode(appearance.mode);
  const seed = effective === "dark" ? appearance.dark : appearance.light;
  const stacks = FONT_THEME_STACKS[appearance.font_theme] ?? FONT_THEME_STACKS["modern-sans"];
  const isDark = effective === "dark";

  const p1 = seed.accent;
  const p2 = isDark ? "#6BB89F" : "#3B7A68";
  const p3 = isDark ? "#DFAA68" : "#B57634";
  const p4 = isDark ? "#9E8FD8" : "#6B5CA5";
  const softWeight = isDark ? 0.2 : 0.12;

  return {
    mode: effective,
    vars: {
      "--org-bg": seed.background,
      "--org-surface": isDark ? mixHex(seed.background, "#FFFFFF", 0.96) : "#FFFFFF",
      "--org-surface-subtle": isDark
        ? mixHex(seed.background, seed.foreground, 0.95)
        : mixHex(seed.background, seed.foreground, 0.97),
      "--org-hover": mixHex(seed.background, seed.foreground, isDark ? 0.92 : 0.94),
      "--org-fg": seed.foreground,
      "--org-muted": mixHex(seed.foreground, seed.background, isDark ? 0.62 : 0.58),
      "--org-border": mixHex(seed.background, seed.foreground, isDark ? 0.88 : 0.89),
      "--org-border-strong": mixHex(seed.background, seed.foreground, 0.78),
      "--org-accent": seed.accent,
      "--org-accent-fg": getContrastText(seed.accent),
      "--org-accent-soft": mixHex(seed.accent, seed.background, isDark ? 0.18 : 0.11),
      "--org-accent-ring": mixHex(seed.accent, seed.background, isDark ? 0.45 : 0.35),
      "--org-palette-1": p1,
      "--org-palette-2": p2,
      "--org-palette-3": p3,
      "--org-palette-4": p4,
      "--org-palette-1-soft": mixHex(p1, seed.background, softWeight),
      "--org-palette-2-soft": mixHex(p2, seed.background, softWeight),
      "--org-palette-3-soft": mixHex(p3, seed.background, softWeight),
      "--org-palette-4-soft": mixHex(p4, seed.background, softWeight),
      "--org-font-ui": stacks.ui,
      "--org-font-reading": stacks.reading,
      "--org-font-mono": stacks.mono,
      "--org-size-ui": `${appearance.font_size_ui}px`,
      "--org-size-reading": `${appearance.font_size_reading}px`,
      "--org-line-height": "1.75",
      "--org-radius": "10px",
    },
  };
}

/**
 * Harmonize common hardcoded default-blue UI chrome colors inside <style> blocks
 * (leaving <script> canvas data-series colors intact) so both newly generated
 * and existing interactive HTML widgets seamlessly follow Organon's active theme.
 */
function harmonizeStyleChromeColors(rawHtml: string): string {
  return rawHtml.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, open, css, close) => {
    const mapped = String(css)
      .replace(/#(?:2563eb|3b82f6|1d4ed8|1e40af|0284c7|0ea5e9|2f6feb)\b/gi, "var(--org-accent)")
      .replace(/#(?:eff6ff|dbeafe|e0f2fe|f0f9ff)\b/gi, "var(--org-accent-soft)")
      .replace(/#(?:bfdbfe|93c5fd|7dd3fc)\b/gi, "var(--org-accent-ring)")
      .replace(/rgba\(\s*37\s*,\s*99\s*,\s*235\s*,\s*0?\.[012]\d*\s*\)/gi, "var(--org-accent-soft)")
      .replace(/rgba\(\s*59\s*,\s*130\s*,\s*246\s*,\s*0?\.[012]\d*\s*\)/gi, "var(--org-accent-soft)");
    return `${open}${mapped}${close}`;
  });
}

/**
 * Inject Organon's theme CSS variables, base typography/surface rules, and
 * live `postMessage` theme-sync bridge into an interactive HTML document.
 */
export function injectInteractiveThemeBridge(
  rawHtml: string,
  payload: InteractiveThemePayload
): string {
  const varDecls = Object.entries(payload.vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");

  const themeHeadSnippet = `<style data-organon-theme>
:root {
${varDecls}
  --primary: var(--org-accent);
  --accent: var(--org-accent);
  --accent-color: var(--org-accent);
  --brand: var(--org-accent);
  color-scheme: ${payload.mode};
}
html, body {
  background: var(--org-surface) !important;
  color: var(--org-fg) !important;
  font-family: var(--org-font-reading) !important;
  font-size: var(--org-size-reading) !important;
  line-height: var(--org-line-height, 1.75) !important;
  -webkit-font-smoothing: antialiased;
  box-sizing: border-box;
}
*, *::before, *::after {
  box-sizing: border-box;
}
code, pre, kbd, samp {
  font-family: var(--org-font-mono) !important;
}
button, input, select, textarea {
  font-family: var(--org-font-ui);
  color: inherit;
}
input, select, progress {
  accent-color: var(--org-accent) !important;
}
</style>
<script data-organon-theme-sync>
(function () {
  document.documentElement.dataset.themeMode = ${JSON.stringify(payload.mode)};
  window.addEventListener("message", function (evt) {
    var data = evt && evt.data;
    if (!data || data.type !== ${JSON.stringify(INTERACTIVE_THEME_SYNC_MSG)}) return;
    var root = document.documentElement;
    if (!root) return;
    if (data.mode) {
      root.dataset.themeMode = data.mode;
      root.style.colorScheme = data.mode;
    }
    var vars = data.vars || {};
    for (var k in vars) {
      if (Object.prototype.hasOwnProperty.call(vars, k)) {
        root.style.setProperty(k, vars[k]);
      }
    }
    try {
      window.dispatchEvent(new CustomEvent("organon-theme-change", { detail: { mode: data.mode, vars: vars } }));
    } catch (e) {}
  });
})();
</script>`;

  const normalized = harmonizeStyleChromeColors(rawHtml);
  if (/<head[^>]*>/i.test(normalized)) {
    return normalized.replace(/<head[^>]*>/i, (m) => `${m}\n${themeHeadSnippet}`);
  }
  if (/<html[^>]*>/i.test(normalized)) {
    return normalized.replace(/<html[^>]*>/i, (m) => `${m}\n<head>${themeHeadSnippet}</head>`);
  }
  return `${themeHeadSnippet}\n${normalized}`;
}
