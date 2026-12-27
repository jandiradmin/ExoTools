/**
 * UI translations. English text is the key: `t("Start")`, `t("Found {n} devices", { n })`.
 * Missing translations fall back to English. Dictionaries live in src/i18n/*.ts, one per area.
 */
import { dictionaries } from "../i18n";

export type Lang = "en" | "uk" | "ru" | "fr";
export type LangSetting = "auto" | Lang;

/** Language the system prefers, if we have it (Ukrainian / Russian / French), else English. */
export function systemLang(): Lang {
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const l of langs) {
    const p = l.toLowerCase().slice(0, 2);
    if (p === "uk") return "uk";
    if (p === "ru") return "ru";
    if (p === "fr") return "fr";
    if (p === "en") return "en";
  }
  return "en";
}

let lang: Lang = "en";

export function setLang(l: LangSetting) {
  lang = l === "auto" ? systemLang() : l;
  document.documentElement.lang = lang;
}

export function currentLang(): Lang {
  return lang;
}

/** Translate an English UI string; `{name}` placeholders are filled from `vars`. */
export function t(en: string, vars?: Record<string, string | number>): string {
  return fill(lang === "en" ? en : (dictionaries[lang][en] ?? en), vars);
}

function fill(s: string, vars?: Record<string, string | number>): string {
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/** Like t(), for an English word that needs a different translation in one place:
 *  looks up "context|English" (e.g. "verb|Download") and falls back to the English text. */
export function tx(context: string, en: string, vars?: Record<string, string | number>): string {
  const key = `${context}|${en}`;
  const hit = lang === "en" ? undefined : dictionaries[lang][key];
  return hit ? fill(hit, vars) : t(en, vars);
}

/** Pick the right plural form: en [one, other]; uk/ru [one, few, many]; fr [one (also 0), other]. */
export function plural(n: number, en: [string, string], uk: [string, string, string], ru: [string, string, string], fr: [string, string]): string {
  if (lang === "en") return n === 1 ? en[0] : en[1];
  if (lang === "fr") return Math.abs(n) < 2 ? fr[0] : fr[1];
  const f = lang === "uk" ? uk : ru;
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return f[2];
  if (b === 1) return f[0];
  if (b >= 2 && b <= 4) return f[1];
  return f[2];
}
