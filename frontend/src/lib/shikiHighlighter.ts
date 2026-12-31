import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

import themeGithubDark from "shiki/themes/github-dark.mjs";
import themeGithubLight from "shiki/themes/github-light.mjs";
import themeOneDarkPro from "shiki/themes/one-dark-pro.mjs";
import themeOneLight from "shiki/themes/one-light.mjs";
import themeVitesseDark from "shiki/themes/vitesse-dark.mjs";
import themeVitesseLight from "shiki/themes/vitesse-light.mjs";

export interface BundledCodeTheme {
  id: string;
  label: string;
  mode: "light" | "dark";
}

export const BUNDLED_CODE_THEMES: BundledCodeTheme[] = [
  { id: "github-light", label: "GitHub Light", mode: "light" },
  { id: "one-light", label: "One Light", mode: "light" },
  { id: "vitesse-light", label: "Vitesse Light", mode: "light" },
  { id: "github-dark", label: "GitHub Dark", mode: "dark" },
  { id: "one-dark-pro", label: "One Dark Pro", mode: "dark" },
  { id: "vitesse-dark", label: "Vitesse Dark", mode: "dark" },
];

const languages = {
  python: () => import("shiki/langs/python.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  bash: () => import("shiki/langs/bash.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  latex: () => import("shiki/langs/latex.mjs"),
};

let highlighterPromise: Promise<HighlighterCore> | null = null;

export function getShikiHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighterCore({
      themes: [
        themeGithubLight,
        themeOneLight,
        themeVitesseLight,
        themeGithubDark,
        themeOneDarkPro,
        themeVitesseDark,
      ],
      langs: [],
      engine: createJavaScriptRegexEngine(),
    });
  }
  return highlighterPromise;
}

export async function highlightCodeToHtml(
  code: string,
  lang: string,
  theme: string
): Promise<string> {
  const hl = await getShikiHighlighter();
  const name = lang.toLowerCase() as keyof typeof languages;
  const normalizedLang = Object.hasOwn(languages, name) ? name : "text";
  if (normalizedLang !== "text" && !hl.getLoadedLanguages().includes(name)) {
    await hl.loadLanguage((await languages[name]()).default);
  }
  const validTheme = BUNDLED_CODE_THEMES.some((t) => t.id === theme)
    ? theme
    : "github-light";
  return hl.codeToHtml(code, {
    lang: normalizedLang,
    theme: validTheme,
  });
}
