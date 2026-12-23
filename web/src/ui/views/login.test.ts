import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToastContainer } from '../components/toast.js';

const hoisted = vi.hoisted(() => ({ smsSend: vi.fn() }));

vi.mock('../../api/auth.js', () => ({
  authApi: {
    login: vi.fn(),
    smsSend: hoisted.smsSend,
    smsLogin: vi.fn(),
    getWechatQrcode: vi.fn(),
  },
}));

import './login.js';
import { LoginView } from './login.js';

async function createLogin(): Promise<LoginView> {
  const el = document.createElement('view-login') as LoginView;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = '';
  hoisted.smsSend.mockReset();
});

describe('login view · 错误语义', () => {
  it('错误容器 role="alert"，输入框有 aria-invalid + aria-describedby', async () => {
    const el = await createLogin();
    await el.handleLogin(new Event('submit'));
    await el.updateComplete;

    const error = el.querySelector('.error-message');
    expect(error).not.toBeNull();
    expect(error!.getAttribute('role')).toBe('alert');
    expect(error!.id).toBeTruthy();

    const username = el.querySelector('#username')!;
    const password = el.querySelector('#password')!;
    expect(username.getAttribute('aria-invalid')).toBe('true');
    expect(password.getAttribute('aria-invalid')).toBe('true');
    expect(username.getAttribute('aria-describedby')).toBe(error!.id);
    expect(password.getAttribute('aria-describedby')).toBe(error!.id);
  });

  it('没有错误时不带 aria-invalid 与 aria-describedby', async () => {
    const el = await createLogin();
    const username = el.querySelector('#username')!;
    expect(username.getAttribute('aria-invalid')).toBe('false');
    expect(username.hasAttribute('aria-describedby')).toBe(false);
  });
});

describe('login view · autocomplete', () => {
  it('用户名 / 密码输入框有 autocomplete="username" / "current-password"', async () => {
    const el = await createLogin();
    expect(el.querySelector('#username')!.getAttribute('autocomplete')).toBe('username');
    expect(el.querySelector('#password')!.getAttribute('autocomplete')).toBe('current-password');
  });

  it('手机号 / 验证码输入框有 autocomplete="tel" / "one-time-code"', async () => {
    const el = await createLogin();
    el.method = 'phone';
    await el.updateComplete;
    expect(el.querySelector('#phone')!.getAttribute('autocomplete')).toBe('tel');
    expect(el.querySelector('#smsCode')!.getAttribute('autocomplete')).toBe('one-time-code');
  });
});

describe('login view · 登录方式切换', () => {
  it('是 role="tablist" + role="tab" + aria-selected', async () => {
    const el = await createLogin();
    const tablist = el.querySelector('[role="tablist"]');
    expect(tablist).not.toBeNull();

    const tabs = Array.from(el.querySelectorAll('[role="tab"]'));
    expect(tabs.length).toBe(2);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(tabs[1].getAttribute('aria-selected')).toBe('false');

    (tabs[1] as HTMLButtonElement).click();
    await el.updateComplete;

    const after = Array.from(el.querySelectorAll('[role="tab"]'));
    expect(after[0].getAttribute('aria-selected')).toBe('false');
    expect(after[1].getAttribute('aria-selected')).toBe('true');
    expect(el.querySelector('[role="tabpanel"]')).not.toBeNull();
  });
});

describe('login view · 反馈', () => {
  it('sendSmsCode 成功后页面上出现含「验证码已发送」的 toast', async () => {
    hoisted.smsSend.mockResolvedValue({ result: { expiresIn: 60 } });
    const el = await createLogin();
    el.phone = '13800000000';

    await el.sendSmsCode();

    const container = document.querySelector('toast-container') as ToastContainer;
    expect(container).not.toBeNull();
    await container.updateComplete;
    expect(container.shadowRoot!.textContent).toContain('验证码已发送');
  });
});
