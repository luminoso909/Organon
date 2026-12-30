import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

import langBash from "shiki/langs/bash.mjs";
import langCss from "shiki/langs/css.mjs";
import langHtml from "shiki/langs/html.mjs";
import langJavascript from "shiki/langs/javascript.mjs";
import langJson from "shiki/langs/json.mjs";
import langLatex from "shiki/langs/latex.mjs";
import langMarkdown from "shiki/langs/markdown.mjs";
import langPython from "shiki/langs/python.mjs";
import langSql from "shiki/langs/sql.mjs";
import langTypescript from "shiki/langs/typescript.mjs";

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

const SUPPORTED_LANGS = new Set([
  "python",
  "typescript",
  "javascript",
  "bash",
  "json",
  "markdown",
  "html",
  "css",
  "sql",
  "latex",
]);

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
      langs: [
        langPython,
        langTypescript,
        langJavascript,
        langBash,
        langJson,
        langMarkdown,
        langHtml,
        langCss,
        langSql,
        langLatex,
      ],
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
  const normalizedLang = SUPPORTED_LANGS.has(lang.toLowerCase())
    ? lang.toLowerCase()
    : "text";
  const validTheme = BUNDLED_CODE_THEMES.some((t) => t.id === theme)
    ? theme
    : "github-light";
  return hl.codeToHtml(code, {
    lang: normalizedLang,
    theme: validTheme,
  });
}
