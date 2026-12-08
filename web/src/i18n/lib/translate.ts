import { en } from "../locales/en";
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  isSupportedLocale,
  loadLazyLocaleTranslation,
  resolveNavigatorLocale,
} from "./registry";
import type { Locale, TranslationMap } from "./types";

type Subscriber = (locale: Locale) => void;

/** Middle fallback before the final `DEFAULT_LOCALE` (`en`) lookup. */
const FALLBACK_LOCALE: Locale = "zh-CN";

/** Keys already reported — the console warning must stay one-per-key. */
const warnedKeys = new Set<string>();

export { SUPPORTED_LOCALES, isSupportedLocale };

function readPath(map: TranslationMap | undefined, keys: string[]): unknown {
  let value: unknown = map;
  for (const key of keys) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

class I18nManager {
  private locale: Locale = DEFAULT_LOCALE;
  private translations: Partial<Record<Locale, TranslationMap>> = { [DEFAULT_LOCALE]: en };
  private subscribers: Set<Subscriber> = new Set();

  constructor() {
    this.loadLocale();
  }

  private resolveInitialLocale(): Locale {
    const saved = localStorage.getItem("openclaw.i18n.locale");
    if (isSupportedLocale(saved)) {
      return saved;
    }
    return resolveNavigatorLocale(navigator.language);
  }

  private loadLocale() {
    const initialLocale = this.resolveInitialLocale();
    if (initialLocale === DEFAULT_LOCALE) {
      this.locale = DEFAULT_LOCALE;
      return;
    }
    // Use the normal locale setter so startup locale loading follows the same
    // translation-loading + notify path as manual locale changes.
    void this.setLocale(initialLocale);
  }

  public getLocale(): Locale {
    return this.locale;
  }

  public async setLocale(locale: Locale) {
    const needsTranslationLoad = locale !== DEFAULT_LOCALE && !this.translations[locale];
    if (this.locale === locale && !needsTranslationLoad) {
      return;
    }

    if (needsTranslationLoad) {
      try {
        const translation = await loadLazyLocaleTranslation(locale);
        if (!translation) {
          return;
        }
        this.translations[locale] = translation;
      } catch (e) {
        console.error(`Failed to load locale: ${locale}`, e);
        return;
      }
    }

    this.locale = locale;
    localStorage.setItem("openclaw.i18n.locale", locale);
    this.notify();
  }

  public registerTranslation(locale: Locale, map: TranslationMap) {
    this.translations[locale] = map;
  }

  public subscribe(sub: Subscriber) {
    this.subscribers.add(sub);
    return () => this.subscribers.delete(sub);
  }

  private notify() {
    this.subscribers.forEach((sub) => sub(this.locale));
  }

  public t(key: string, params?: Record<string, string>): string {
    const keys = key.split(".");
    for (const locale of this.fallbackChain()) {
      const value = readPath(this.translations[locale], keys);
      if (typeof value === "string") {
        if (locale !== this.locale) this.warnMissing(key, locale);
        return params ? this.interpolate(value, params) : value;
      }
    }

    this.warnMissing(key, null);
    // Never render a dotted key: the last segment is readable enough when no
    // locale (current → zh-CN → en) defines the translation.
    return keys[keys.length - 1] || key;
  }

  private fallbackChain(): Locale[] {
    const chain: Locale[] = [];
    for (const locale of [this.locale, FALLBACK_LOCALE, DEFAULT_LOCALE]) {
      if (!chain.includes(locale)) chain.push(locale);
    }
    return chain;
  }

  private warnMissing(key: string, resolvedLocale: Locale | null): void {
    if (warnedKeys.has(key)) return;
    warnedKeys.add(key);
    console.warn(
      resolvedLocale
        ? `[i18n] missing "${key}" in "${this.locale}", falling back to "${resolvedLocale}"`
        : `[i18n] missing "${key}" in "${this.locale}" and every fallback locale`,
    );
  }

  private interpolate(value: string, params: Record<string, string>): string {
    return value.replace(/\{(\w+)\}/g, (_, k) => params[k] || `{${k}}`);
  }
}

export const i18n = new I18nManager();
export const t = (key: string, params?: Record<string, string>) => i18n.t(key, params);
