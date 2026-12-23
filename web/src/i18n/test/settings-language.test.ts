import { render } from 'lit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../ui/views/settings.js';
import { SettingsView } from '../../ui/views/settings.js';
import { SUPPORTED_LOCALES, i18n } from '../index.js';

describe('settings language selector', () => {
  beforeEach(async () => {
    localStorage.clear();
    await i18n.setLocale('zh-CN');
  });

  afterEach(async () => {
    await i18n.setLocale('en');
  });

  it('lists every supported locale and applies the chosen one', async () => {
    const el = document.createElement('view-settings') as SettingsView;
    el.loading = false;
    const host = document.createElement('div');
    render(el.render(), host);

    const select = host.querySelector('#settings-language') as HTMLSelectElement;
    expect(select).not.toBeNull();
    expect([...select.options].map((option) => option.value)).toEqual([...SUPPORTED_LOCALES]);
    expect(select.value).toBe('zh-CN');

    select.value = 'en';
    select.dispatchEvent(new Event('change'));

    await vi.waitFor(() => expect(i18n.getLocale()).toBe('en'));
    expect(localStorage.getItem('openclaw.i18n.locale')).toBe('en');
  });

  it('keeps the selector in sync when the locale changes elsewhere', async () => {
    const el = document.createElement('view-settings') as SettingsView;
    el.loading = false;
    el.loadProfile = async () => {};
    el.connectedCallback();
    const host = document.createElement('div');
    render(el.render(), host);

    try {
      await i18n.setLocale('en');
      await vi.waitFor(() => expect(el.locale).toBe('en'));
      render(el.render(), host);
      expect((host.querySelector('#settings-language') as HTMLSelectElement).value).toBe('en');
    } finally {
      el.disconnectedCallback();
    }
  });
});
