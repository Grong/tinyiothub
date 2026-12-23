import { afterEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({ confirmFunctionId: vi.fn() }));

import './confirmation-dialog.js';
import { A2uiConfirmationDialog } from './confirmation-dialog.js';

function mount(): A2uiConfirmationDialog {
  const el = document.createElement('a2ui-confirmation-dialog') as A2uiConfirmationDialog;
  el.dataModel = {
    title: '关闭 3D 楼层',
    message: 'AI 请求关闭当前楼层视图',
    confirmFunctionId: 'closeFloor',
  };
  el.onAction = (fn) => hoisted.confirmFunctionId(fn);
  document.body.appendChild(el);
  return el;
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

describe('a2ui-confirmation-dialog', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    hoisted.confirmFunctionId.mockReset();
  });

  it('focuses cancel, not the model-authored confirm action', async () => {
    const el = mount();
    await el.updateComplete;
    await nextFrame();
    const cancel = el.querySelector('.a2ui-btn--secondary');
    expect(cancel).not.toBeNull();
    expect(document.activeElement).toBe(cancel);
  });
});
