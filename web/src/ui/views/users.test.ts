/**
 * users 视图状态与弹层测试（Task 3.1）。
 *
 * 锁的是：搜索框不被 loading 卸载 + 250ms 防抖、错误条与重试、
 * 模态框 Esc / Tab 圈禁 / 焦点归还 / 背景 inert、危险操作走 confirm-modal。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getUsersMock = vi.hoisted(() => vi.fn());
const createUserMock = vi.hoisted(() => vi.fn());
const updateUserMock = vi.hoisted(() => vi.fn());
const deleteUserMock = vi.hoisted(() => vi.fn());
const changePasswordMock = vi.hoisted(() => vi.fn());

vi.mock('../../api/users.js', () => ({
  userApi: {
    getUsers: getUsersMock,
    getUser: vi.fn(),
    createUser: createUserMock,
    updateUser: updateUserMock,
    deleteUser: deleteUserMock,
    changePassword: changePasswordMock,
  },
}));
vi.mock('../components/toast.js', () => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

import './users.js';
import type { UsersView } from './users.js';

const mounted: UsersView[] = [];

const mkUser = (id: string, displayName: string) => ({
  id,
  displayName,
  email: `${id}@example.com`,
  phone: '13800000000',
  isDisabled: false,
  dateLastLogon: '2026-12-08T04:06:23Z',
});

const mkPage = (data: unknown[]) => ({
  result: {
    data,
    pagination: { page: 1, pageSize: 20, totalPages: 1, totalCount: data.length },
  },
});

async function flush(el: UsersView): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
}

async function createView(): Promise<UsersView> {
  const el = document.createElement('view-users') as UsersView;
  document.body.appendChild(el);
  mounted.push(el);
  await el.updateComplete;
  await el.loadData();
  await el.updateComplete;
  getUsersMock.mockClear();
  return el;
}

function button(el: HTMLElement, label: string): HTMLButtonElement {
  const found = Array.from(el.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`按钮未找到：${label}`);
  return found;
}

function searchInput(el: HTMLElement): HTMLInputElement {
  const input = el.querySelector<HTMLInputElement>('input[type="text"]');
  if (!input) throw new Error('搜索框未找到');
  return input;
}

beforeEach(() => {
  vi.clearAllMocks();
  getUsersMock.mockResolvedValue(mkPage([mkUser('u1', '张三'), mkUser('u2', '李四')]));
  updateUserMock.mockResolvedValue({ result: null });
  deleteUserMock.mockResolvedValue({ result: null });
});

afterEach(() => {
  while (mounted.length) mounted.pop()?.remove();
  vi.useRealTimers();
});

describe('users 搜索输入（Task 3.1）', () => {
  it('连续两次 input（输入「ab」）后搜索框仍在 DOM 且保持焦点', async () => {
    const el = await createView();
    const input = searchInput(el);
    input.focus();
    expect(document.activeElement).toBe(input);

    input.value = 'a';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await el.updateComplete;

    input.value = 'ab';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await el.updateComplete;

    expect(searchInput(el)).toBe(input);
    expect(document.activeElement).toBe(input);
  });

  it('搜索请求 250ms 防抖：两次输入只发一次 loadData', async () => {
    vi.useFakeTimers();
    const el = await createView();
    const loadSpy = vi.spyOn(el, 'loadData').mockResolvedValue(undefined);
    const input = searchInput(el);

    input.value = 'a';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.value = 'ab';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await el.updateComplete;

    expect(loadSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(249);
    expect(loadSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(loadSpy).toHaveBeenCalledTimes(1);
  });
});

describe('users 错误态（Task 3.1）', () => {
  it('loadData 失败渲染 .state-error + .state-error__retry，且不渲染空态', async () => {
    const el = await createView();
    getUsersMock.mockRejectedValueOnce(new Error('加载用户列表失败'));

    await el.loadData();
    await el.updateComplete;

    expect(el.querySelector('.state-error')).toBeTruthy();
    expect(el.querySelector('.state-error__retry')).toBeTruthy();
    expect(el.querySelector('.state-empty')).toBeNull();
    expect(el.textContent).not.toContain('暂无用户');
    // 搜索框与工具栏不被错误态卸载
    expect(searchInput(el)).toBeTruthy();
  });

  it('错误态点「重试」再次调用 loadData', async () => {
    const el = await createView();
    getUsersMock.mockRejectedValueOnce(new Error('加载用户列表失败'));
    await el.loadData();
    await el.updateComplete;

    const loadSpy = vi.spyOn(el, 'loadData');
    el.querySelector<HTMLButtonElement>('.state-error__retry')!.click();
    await flush(el);

    expect(loadSpy).toHaveBeenCalled();
  });
});

describe('users 模态框可访问性（Task 3.1）', () => {
  it('新建用户模态框：Esc 关闭、Tab 圈禁、焦点归还、背景 inert', async () => {
    const el = await createView();
    const createBtn = button(el, '新建用户');
    const toolbar = createBtn.parentElement as HTMLElement;

    createBtn.focus();
    createBtn.click();
    await el.updateComplete;

    const overlay = el.querySelector<HTMLElement>('.modal-overlay[data-modal="user"]')!;
    expect(overlay).toBeTruthy();
    expect(overlay.getAttribute('aria-label')).toBe('新建用户');
    expect(toolbar.hasAttribute('inert')).toBe(true);
    expect(overlay.contains(document.activeElement)).toBe(true);

    const focusables = Array.from(
      overlay.querySelectorAll<HTMLElement>('input, button, select, textarea'),
    ).filter((node) => !node.hasAttribute('disabled'));
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    expect(document.activeElement).toBe(first);

    last.focus();
    last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(first);

    first.focus();
    first.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }),
    );
    expect(document.activeElement).toBe(last);

    overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await el.updateComplete;

    expect(el.querySelector('.modal-overlay[data-modal="user"]')).toBeNull();
    expect(toolbar.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(createBtn);
  });

  it('修改密码模态框：Esc 关闭、焦点归还、背景 inert', async () => {
    const el = await createView();
    const pwBtn = button(el, '改密');
    const toolbar = searchInput(el).parentElement as HTMLElement;

    pwBtn.focus();
    pwBtn.click();
    await el.updateComplete;

    const overlay = el.querySelector<HTMLElement>('.modal-overlay[data-modal="password"]')!;
    expect(overlay).toBeTruthy();
    expect(overlay.getAttribute('aria-label')).toBe('修改密码');
    expect(toolbar.hasAttribute('inert')).toBe(true);

    overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await el.updateComplete;

    expect(el.querySelector('.modal-overlay[data-modal="password"]')).toBeNull();
    expect(toolbar.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(pwBtn);
  });
});

describe('users 危险操作确认（Task 3.1）', () => {
  it('禁用 / 删除改用 confirm-modal，不再调用 window.confirm', async () => {
    const el = await createView();
    const confirmSpy = vi.spyOn(window, 'confirm');

    button(el, '禁用').click();
    await el.updateComplete;
    expect(confirmSpy).not.toHaveBeenCalled();

    const modal = el.querySelector('confirm-modal') as HTMLElement & { open: boolean };
    expect(modal).toBeTruthy();
    expect(modal.open).toBe(true);

    modal.dispatchEvent(new CustomEvent('confirm', { bubbles: true, composed: true }));
    await flush(el);
    expect(updateUserMock).toHaveBeenCalledWith('u1', { isDisabled: true });

    button(el, '删除').click();
    await el.updateComplete;
    expect(confirmSpy).not.toHaveBeenCalled();

    const modal2 = el.querySelector('confirm-modal') as HTMLElement & { open: boolean };
    expect(modal2.open).toBe(true);

    modal2.dispatchEvent(new CustomEvent('confirm', { bubbles: true, composed: true }));
    await flush(el);
    expect(deleteUserMock).toHaveBeenCalledWith('u1');

    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('confirm-modal 取消后不触发任何写操作', async () => {
    const el = await createView();
    button(el, '删除').click();
    await el.updateComplete;

    const modal = el.querySelector('confirm-modal') as HTMLElement & { open: boolean };
    modal.dispatchEvent(new CustomEvent('cancel', { bubbles: true, composed: true }));
    await flush(el);

    expect(deleteUserMock).not.toHaveBeenCalled();
    expect(modal.open).toBe(false);
  });
});
