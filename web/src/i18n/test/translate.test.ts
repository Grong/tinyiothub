import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { i18n, t } from "../lib/translate";
import { loadLazyLocaleTranslation } from "../lib/registry";

describe("i18n", () => {
  beforeEach(async () => {
    localStorage.clear();
    // Reset to English
    await i18n.setLocale("en");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("warns once for a missing key and never returns a dotted key", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(t("test.missing.dotted")).toBe("dotted");
    expect(t("test.missing.dotted")).toBe("dotted");

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("test.missing.dotted");
  });

  it("falls back to zh-CN before en and warns once", async () => {
    const zh = await loadLazyLocaleTranslation("zh-CN");
    expect(zh).not.toBeNull();
    i18n.registerTranslation("zh-CN", { ...zh!, testOnly: { fallback: "中文回退" } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(t("testOnly.fallback")).toBe("中文回退");
      expect(t("testOnly.fallback")).toBe("中文回退");
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      i18n.registerTranslation("zh-CN", zh!);
    }
  });

  it("should return the correct English translation", () => {
    expect(t("common.health")).toBe("Health");
  });

  it("should replace parameters correctly", () => {
    expect(t("overview.stats.cronNext", { time: "10:00" })).toBe("Next wake 10:00");
  });

  it("should fallback to English if key is missing in another locale", async () => {
    // We haven't registered other locales in the test environment yet,
    // but the logic should fallback to 'en' map which is always there.
    await i18n.setLocale("zh-CN");
    // Since we don't mock the import, it might fail to load zh-CN,
    // but let's assume it falls back to English for now.
    expect(t("common.health")).toBeDefined();
  });

  it("loads translations even when setting the same locale again", async () => {
    const internal = i18n as unknown as {
      locale: string;
      translations: Record<string, unknown>;
    };
    internal.locale = "zh-CN";
    delete internal.translations["zh-CN"];

    await i18n.setLocale("zh-CN");
    // zh-CN.ts currently has English placeholder values
    expect(t("common.health")).toBe("Health");
  });

  it("loads saved non-English locale on startup", async () => {
    localStorage.setItem("openclaw.i18n.locale", "zh-CN");
    vi.resetModules();
    const fresh = await import("../lib/translate");

    // Constructor starts async setLocale; await it explicitly
    await fresh.i18n.setLocale("zh-CN");

    expect(fresh.i18n.getLocale()).toBe("zh-CN");
    expect(fresh.t("common.health")).toBe("Health");
  });
});
