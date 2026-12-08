/**
 * attachModalShell 契约测试（Task 3.0）。
 *
 * 锁的是四个下游任务（3.1 / 3.2 / 3.3 / 3.4）依赖的行为：
 * 焦点进入 overlay、Esc 关闭、Tab 圈禁、背景 inert、detach 归还焦点、遮罩点击。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachModalShell } from './modal-shell.js';

interface Fixture {
  overlay: HTMLElement;
  trigger: HTMLElement;
  outside: HTMLElement;
  first: HTMLElement;
  middle: HTMLElement;
  last: HTMLElement;
}

function mount(): Fixture {
  document.body.innerHTML = `
    <button id="outside">背景按钮</button>
    <div id="app">
      <button id="trigger">打开弹层</button>
      <div id="overlay" class="modal-overlay">
        <button id="first">第一个</button>
        <input id="middle" type="text" />
        <button id="last">最后一个</button>
      </div>
    </div>
  `;
  const get = (id: string) => document.getElementById(id) as HTMLElement;
  return {
    overlay: get('overlay'),
    trigger: get('trigger'),
    outside: get('outside'),
    first: get('first'),
    middle: get('middle'),
    last: get('last'),
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('attachModalShell', () => {
  it('attach 后 overlay 内第一个可聚焦元素获得焦点，并写入 aria-label', () => {
    const fx = mount();
    fx.trigger.focus();

    const detach = attachModalShell(fx.overlay, { label: '编辑用户', onClose: () => {} });

    expect(document.activeElement).toBe(fx.first);
    expect(fx.overlay.getAttribute('aria-label')).toBe('编辑用户');
    detach();
  });

  it('initialFocus 支持指定元素与 none', () => {
    const fx = mount();
    const detach = attachModalShell(fx.overlay, {
      label: '编辑用户',
      onClose: () => {},
      initialFocus: fx.middle,
    });
    expect(document.activeElement).toBe(fx.middle);
    detach();

    const fx2 = mount();
    fx2.trigger.focus();
    const detach2 = attachModalShell(fx2.overlay, {
      label: '编辑用户',
      onClose: () => {},
      initialFocus: 'none',
    });
    expect(document.activeElement).toBe(fx2.trigger);
    detach2();
  });

  it('按 Esc 调用 onClose（overlay 内冒泡与直接派发到 document 都算）', () => {
    const fx = mount();
    const onClose = vi.fn();
    const detach = attachModalShell(fx.overlay, { label: '编辑用户', onClose });

    fx.first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(2);

    detach();
  });

  it('detach 后不再响应 Esc', () => {
    const fx = mount();
    const onClose = vi.fn();
    attachModalShell(fx.overlay, { label: '编辑用户', onClose })();

    fx.first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(onClose).not.toHaveBeenCalled();
  });

  it('Tab / Shift+Tab 在 overlay 内循环', () => {
    const fx = mount();
    const detach = attachModalShell(fx.overlay, { label: '编辑用户', onClose: () => {} });
    expect(document.activeElement).toBe(fx.first);

    fx.last.focus();
    fx.last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(fx.first);

    fx.first.focus();
    fx.first.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }),
    );
    expect(document.activeElement).toBe(fx.last);

    // 中间元素不拦截：交给浏览器自然移动焦点
    fx.middle.focus();
    const middle = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    fx.middle.dispatchEvent(middle);
    expect(middle.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(fx.middle);

    detach();
  });

  it('背景兄弟节点带 inert，detach 后移除并归还焦点', () => {
    const fx = mount();
    fx.trigger.focus();

    const detach = attachModalShell(fx.overlay, { label: '编辑用户', onClose: () => {} });

    expect(fx.trigger.inert).toBe(true);
    expect(fx.trigger.hasAttribute('inert')).toBe(true);
    expect(fx.outside.inert).toBe(true);
    expect(fx.outside.hasAttribute('inert')).toBe(true);
    // overlay 自身及其内部不受影响
    expect(fx.overlay.inert).toBeFalsy();
    expect(fx.first.inert).toBeFalsy();

    detach();

    expect(fx.trigger.inert).toBe(false);
    expect(fx.trigger.hasAttribute('inert')).toBe(false);
    expect(fx.outside.inert).toBe(false);
    expect(fx.outside.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(fx.trigger);
  });

  it('closeOnBackdrop 默认 false，true 时点击遮罩调用 onClose', () => {
    const fx = mount();
    const onClose = vi.fn();
    const detach = attachModalShell(fx.overlay, { label: '编辑用户', onClose });

    fx.overlay.click();
    fx.first.click();
    expect(onClose).not.toHaveBeenCalled();
    detach();

    const fx2 = mount();
    const onClose2 = vi.fn();
    const detach2 = attachModalShell(fx2.overlay, {
      label: '编辑用户',
      onClose: onClose2,
      closeOnBackdrop: true,
    });

    fx2.first.click();
    expect(onClose2).not.toHaveBeenCalled();

    fx2.overlay.click();
    expect(onClose2).toHaveBeenCalledTimes(1);
    detach2();
  });
});
