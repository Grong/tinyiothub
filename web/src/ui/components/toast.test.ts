import { afterEach, describe, expect, it, vi } from 'vitest';
import { showToast, ToastContainer } from './toast.js';

function createContainer(): ToastContainer {
  const el = document.createElement('toast-container') as ToastContainer;
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('toast container · 语义', () => {
  it('容器带 role="status" + aria-live="polite"，error 类 toast 用 role="alert"', async () => {
    const el = createContainer();
    await el.updateComplete;

    expect(el.getAttribute('role')).toBe('status');
    expect(el.getAttribute('aria-live')).toBe('polite');

    el.show('info', '提示信息');
    el.show('error', '操作失败');
    await el.updateComplete;

    const info = el.shadowRoot!.querySelector('.toast.info');
    const error = el.shadowRoot!.querySelector('.toast.error');
    expect(info).not.toBeNull();
    expect(error).not.toBeNull();
    expect(info!.getAttribute('role')).toBe('status');
    expect(error!.getAttribute('role')).toBe('alert');
  });

  it('图标带 aria-hidden="true"，关闭按钮有 aria-label="关闭通知"', async () => {
    const el = createContainer();
    el.show('success', '保存成功');
    await el.updateComplete;

    const icon = el.shadowRoot!.querySelector('.toast-icon');
    const close = el.shadowRoot!.querySelector('.toast-close');
    expect(icon!.getAttribute('aria-hidden')).toBe('true');
    expect(close!.getAttribute('aria-label')).toBe('关闭通知');
  });

  it('关闭按钮用统一图标而不是文本 ×', async () => {
    const el = createContainer();
    el.show('success', '保存成功');
    await el.updateComplete;

    const close = el.shadowRoot!.querySelector('.toast-close')!;
    expect(close.querySelector('svg')).not.toBeNull();
    expect(close.textContent).not.toContain('×');
  });
});

describe('toast container · 登录页可用性', () => {
  it('showToast 在没有容器时自建容器并挂到 document.body', async () => {
    expect(document.querySelector('toast-container')).toBeNull();

    showToast('success', '验证码已发送，有效期 60 秒');

    const container = document.querySelector('toast-container') as ToastContainer;
    expect(container).not.toBeNull();
    expect(container.parentElement).toBe(document.body);
    await container.updateComplete;
    expect(container.shadowRoot!.textContent).toContain('验证码已发送');
  });
});

describe('toast container · 动效', () => {
  it('prefers-reduced-motion: reduce 时 .toast 的 animation 为 none', async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;

    try {
      const el = createContainer();
      el.show('info', '动效');
      await el.updateComplete;

      expect(window.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(true);

      const styleGroup: unknown = ToastContainer.styles;
      const styleList = (Array.isArray(styleGroup) ? styleGroup : [styleGroup]) as Array<{
        cssText: string;
      }>;
      const cssText = styleList.map((style) => style.cssText).join('\n');
      expect(cssText).toContain('prefers-reduced-motion: reduce');
      expect(cssText).toMatch(
        /@media[^{]*prefers-reduced-motion:\s*reduce[^{]*\{[\s\S]*?\.toast\s*\{[^}]*animation:\s*none/,
      );
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('mouseenter / focusin 暂停自动消失，移开后恢复计时', async () => {
    vi.useFakeTimers();
    const el = createContainer();
    el.show('info', '暂停自动消失', 1000);
    await el.updateComplete;

    const toast = el.shadowRoot!.querySelector('.toast') as HTMLElement;
    vi.advanceTimersByTime(500);
    toast.dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(5000);
    expect(el.toasts.length).toBe(1);

    toast.dispatchEvent(new MouseEvent('mouseleave'));
    vi.advanceTimersByTime(900);
    expect(el.toasts.length).toBe(0);
  });

  it('focusin 同样暂停自动消失', async () => {
    vi.useFakeTimers();
    const el = createContainer();
    el.show('warn', '焦点停留', 1000);
    await el.updateComplete;

    const toast = el.shadowRoot!.querySelector('.toast') as HTMLElement;
    vi.advanceTimersByTime(500);
    toast.dispatchEvent(new FocusEvent('focusin'));
    vi.advanceTimersByTime(5000);
    expect(el.toasts.length).toBe(1);

    toast.dispatchEvent(new FocusEvent('focusout'));
    vi.advanceTimersByTime(900);
    expect(el.toasts.length).toBe(0);
  });
});
