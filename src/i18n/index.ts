import { en, type Dict, type Key } from './en';
import { es } from './es';
import { fr } from './fr';
import { de } from './de';
import { it } from './it';
import { pt } from './pt';
import { ru } from './ru';
import { ja } from './ja';
import { zh } from './zh';

export type Lang = 'en' | 'es' | 'fr' | 'de' | 'it' | 'pt' | 'ru' | 'ja' | 'zh';

export interface LangMeta {
  id: Lang;
  label: string;
  locale: string;
}

export const LANGUAGES: LangMeta[] = [
  { id: 'en', label: 'English', locale: 'en-US' },
  { id: 'es', label: 'Español', locale: 'es-ES' },
  { id: 'fr', label: 'Français', locale: 'fr-FR' },
  { id: 'de', label: 'Deutsch', locale: 'de-DE' },
  { id: 'it', label: 'Italiano', locale: 'it-IT' },
  { id: 'pt', label: 'Português (BR)', locale: 'pt-BR' },
  { id: 'ru', label: 'Русский', locale: 'ru-RU' },
  { id: 'ja', label: '日本語', locale: 'ja-JP' },
  { id: 'zh', label: '简体中文', locale: 'zh-CN' },
];

const DICTS: Record<Lang, Dict> = { en, es, fr, de, it, pt, ru, ja, zh };

const STORAGE_KEY = 'skyduel:lang';
const DEFAULT_LOCALES: Record<Lang, string> = {
  en: 'en-US',
  es: 'es-ES',
  fr: 'fr-FR',
  de: 'de-DE',
  it: 'it-IT',
  pt: 'pt-BR',
  ru: 'ru-RU',
  ja: 'ja-JP',
  zh: 'zh-CN',
};

export function isLang(value: unknown): value is Lang {
  return typeof value === 'string' && LANGUAGES.some((l) => l.id === value);
}

/** Match the browser preference to a shipped language, defaulting to English. */
export function detectLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isLang(saved)) return saved;
  } catch {
    // Storage may be unavailable in private modes; fall back to the browser.
  }
  const tags = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : [];
  for (const tag of tags) {
    const base = String(tag).toLowerCase().split('-')[0];
    if (isLang(base)) return base;
    // Chinese variants all use the Simplified dictionary for now.
    if (base === 'zh') return 'zh';
  }
  return 'en';
}

let current: Lang = detectLang();

export function getLang(): Lang {
  return current;
}

export function getLocale(): string {
  return DEFAULT_LOCALES[current] ?? 'en-US';
}

export function langMeta(id: Lang = current): LangMeta {
  return LANGUAGES.find((l) => l.id === id) ?? LANGUAGES[0];
}

export function setLang(id: Lang) {
  if (!isLang(id)) return;
  current = id;
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Ignore storage failures; the current session still switches.
  }
  applyDocumentLanguage();
  applyTranslations(document);
  window.dispatchEvent(new CustomEvent('acewake:lang', { detail: id }));
}

/** Interpolate `{name}` placeholders and fall back to English if a key is missing. */
export function t(key: Key, vars?: Record<string, string | number>): string {
  const dict = DICTS[current] as Partial<Dict>;
  let out = dict[key] ?? en[key];
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      out = out.replace(new RegExp(`\\{${name}\\}`, 'g'), String(value));
    }
  }
  return out;
}

/** Alias used by templates that need a translated string with HTML markup. */
export function th(key: Key, vars?: Record<string, string | number>): string {
  return t(key, vars);
}

export function formatNumber(n: number): string {
  try {
    return Math.round(n).toLocaleString(getLocale());
  } catch {
    return String(Math.round(n));
  }
}

function applyDocumentLanguage() {
  const meta = langMeta();
  document.documentElement.lang = meta.id === 'zh' ? 'zh-CN' : meta.id === 'pt' ? 'pt-BR' : meta.id;
  const title = t('seo.title');
  document.title = title;
  const desc = document.querySelector<HTMLMetaElement>('meta[name="description"]');
  if (desc) desc.content = t('seo.description');
  const ogLocale = document.querySelector<HTMLMetaElement>('meta[property="og:locale"]');
  if (ogLocale) ogLocale.content = meta.locale.replace('-', '_');
  const ogTitle = document.querySelector<HTMLMetaElement>('meta[property="og:title"]');
  if (ogTitle) ogTitle.content = t('seo.title');
  const ogDesc = document.querySelector<HTMLMetaElement>('meta[property="og:description"]');
  if (ogDesc) ogDesc.content = t('seo.description');
  const twTitle = document.querySelector<HTMLMetaElement>('meta[name="twitter:title"]');
  if (twTitle) twTitle.content = t('seo.title');
  const twDesc = document.querySelector<HTMLMetaElement>('meta[name="twitter:description"]');
  if (twDesc) twDesc.content = t('seo.description');
}

/**
 * Translate every element carrying a data-i18n* attribute. Dynamic screens
 * (hangar grid, scoreboard, lock status) are refreshed by their owners.
 */
export function applyTranslations(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n as Key | undefined;
    if (key) el.textContent = t(key);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-html]').forEach((el) => {
    const key = el.dataset.i18nHtml as Key | undefined;
    if (key) el.innerHTML = th(key);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    const key = el.dataset.i18nTitle as Key | undefined;
    if (key) el.title = t(key);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-aria]').forEach((el) => {
    const key = el.dataset.i18nAria as Key | undefined;
    if (key) el.setAttribute('aria-label', t(key));
  });
  root.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]').forEach((el) => {
    const key = el.dataset.i18nPlaceholder as Key | undefined;
    if (key) el.placeholder = t(key);
  });
}

export type { Dict, Key };

/** Apply the detected language to the document on first load. */
export function initI18n() {
  applyDocumentLanguage();
  applyTranslations(document);
}
