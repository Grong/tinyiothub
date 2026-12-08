/**
 * Task 3.3 · 设置页模态框可访问性 / 假 affordance 锁定测试。
 *
 * 锁的是：
 * - 3 个 API Key 模态框（创建 / Key 展示 / 删除确认）：role="dialog" + aria-modal="true"、
 *   背景 inert、Tab 圈禁、Esc 关闭、关闭后焦点归还；
 * - 「复制 Key」复制的是创建时返回的完整 Key，不是 prefix；只有 prefix 时按钮禁用并说明原因；
 * - 角色文案来自 profile.role，不是 isDisabled 推断；
 * - 校验改为行内错误（提交时校验、输入时清除）+ 校验通过前禁用提交。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiKeyApiMock = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  revoke: vi.fn(),
}));
const getCurrentUserMock = vi.hoisted(() => vi.fn());
const changePasswordMock = vi.hoisted(() => vi.fn());

vi.mock("../../api/api-key.js", () => ({ apiKeyApi: apiKeyApiMock }));
vi.mock("../../api/auth.js", () => ({ authApi: { getCurrentUser: getCurrentUserMock } }));
vi.mock("../../api/users.js", () => ({
  userApi: { updateUser: vi.fn(), changePassword: changePasswordMock },
}));
vi.mock("../components/toast.js", () => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

import "./settings.js";
import type { SettingsView } from "./settings.js";

const keyFixture = {
  id: "k1",
  workspaceId: "default",
  name: "Agent Key",
  prefix: "sk-abcdefghij",
  permissions: "*",
  rateLimit: 100,
  isEnabled: true,
  isRevoked: false,
  lastUsedAt: null,
  lastUsedIp: null,
  requestCount: 0,
  expiresAt: null,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
};

const mounted: HTMLElement[] = [];
const writeText = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  getCurrentUserMock.mockResolvedValue({
    result: {
      id: "u1",
      displayName: "张三",
      email: "zhangsan@example.com",
      phone: "13800000000",
      isDisabled: false,
      role: "admin",
    },
  });
  apiKeyApiMock.list.mockResolvedValue([]);
});

afterEach(() => {
  while (mounted.length) mounted.pop()?.remove();
  document.body.innerHTML = "";
});

async function settle(el: SettingsView): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
}

async function mount(): Promise<SettingsView> {
  const el = document.createElement("view-settings") as SettingsView;
  document.body.appendChild(el);
  mounted.push(el);
  await settle(el);
  return el;
}

function buttonByText(root: HTMLElement, text: string): HTMLButtonElement {
  const btn = Array.from(root.querySelectorAll("button")).find((b) =>
    (b.textContent || "").includes(text),
  );
  if (!btn) throw new Error(`未找到按钮：${text}`);
  return btn as HTMLButtonElement;
}

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button, textarea, input:not([type="hidden"]), select, [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => !el.hasAttribute("disabled"));
}

/** 断言当前打开的模态框满足 Task 3.3 的可访问性契约，然后按 Esc 关闭并检查焦点归还。 */
async function expectModalA11y(el: SettingsView, trigger: HTMLElement): Promise<void> {
  await el.updateComplete;
  const box = el.querySelector<HTMLElement>(".modal-overlay .modal-box");
  expect(box).not.toBeNull();
  expect(box!.getAttribute("role")).toBe("dialog");
  expect(box!.getAttribute("aria-modal")).toBe("true");

  // 背景 inert：弹层之外的页面内容不可聚焦 / 不可点
  const background = el.querySelector<HTMLElement>(".settings-section");
  expect(background).not.toBeNull();
  expect(background!.hasAttribute("inert")).toBe(true);

  // 焦点进入弹层
  expect(box!.contains(document.activeElement)).toBe(true);

  // Tab 圈禁：末位按 Tab 回到首位
  const items = focusables(box!);
  expect(items.length).toBeGreaterThan(1);
  items[items.length - 1].focus();
  items[items.length - 1].dispatchEvent(
    new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
  );
  expect(document.activeElement).toBe(items[0]);

  // Esc 关闭 + 焦点归还触发元素
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await el.updateComplete;
  expect(el.querySelector(".modal-overlay")).toBeNull();
  expect(background!.hasAttribute("inert")).toBe(false);
  expect(document.activeElement).toBe(trigger);
}

describe("API Key 模态框可访问性", () => {
  it("创建 Key 模态框：role/aria-modal、背景 inert、Tab 圈禁、Esc 关闭、焦点归还", async () => {
    const el = await mount();
    (el as any).activeTab = "apiKeys";
    await el.updateComplete;

    const trigger = buttonByText(el, "+ 添加 Key");
    trigger.focus();
    trigger.click();

    await expectModalA11y(el, trigger);
  });

  it("删除确认模态框：role/aria-modal、背景 inert、Tab 圈禁、Esc 关闭、焦点归还", async () => {
    const el = await mount();
    (el as any).activeTab = "apiKeys";
    (el as any)._apiKeys = [keyFixture];
    await el.updateComplete;

    const trigger = el.querySelector<HTMLButtonElement>(".api-key-btn-delete")!;
    expect(trigger).not.toBeNull();
    trigger.focus();
    trigger.click();

    await expectModalA11y(el, trigger);
  });

  it("Key 展示模态框：role/aria-modal、背景 inert、Tab 圈禁、Esc 关闭、焦点归还", async () => {
    const el = await mount();
    (el as any).activeTab = "apiKeys";
    await el.updateComplete;

    const trigger = buttonByText(el, "+ 添加 Key");
    trigger.focus();
    apiKeyApiMock.create.mockResolvedValue({
      apiKey: keyFixture,
      rawKey: "sk-live-full-key-123456",
    });
    (el as any)._createName = "Agent Key";
    await (el as any).createApiKey();

    await expectModalA11y(el, trigger);
  });
});

describe("复制 Key", () => {
  it("复制的是创建时返回的完整 Key，不是 prefix", async () => {
    const el = await mount();
    (el as any).activeTab = "apiKeys";
    await el.updateComplete;

    apiKeyApiMock.create.mockResolvedValue({
      apiKey: keyFixture,
      rawKey: "sk-live-full-key-123456",
    });
    (el as any)._createName = "Agent Key";
    await (el as any).createApiKey();
    await el.updateComplete;
    // 打开展示弹层时已自动复制过一次，这里只断言列表里的「复制」按钮
    writeText.mockClear();

    const copyBtn = el.querySelector<HTMLButtonElement>(".api-key-btn:not(.api-key-btn-delete)")!;
    expect(copyBtn.disabled).toBe(false);
    copyBtn.click();
    await settle(el);

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith("sk-live-full-key-123456");
    expect(writeText).not.toHaveBeenCalledWith(keyFixture.prefix);
  });

  it("只有 prefix 时按钮禁用并说明「仅创建时可复制完整 Key」", async () => {
    const el = await mount();
    (el as any).activeTab = "apiKeys";
    (el as any)._apiKeys = [keyFixture];
    await el.updateComplete;

    const copyBtn = el.querySelector<HTMLButtonElement>(".api-key-btn:not(.api-key-btn-delete)")!;
    expect(copyBtn.disabled).toBe(true);
    expect(copyBtn.getAttribute("title")).toContain("仅创建时可复制完整 Key");
    expect(copyBtn.getAttribute("aria-label")).toContain("仅创建时可复制完整 Key");

    copyBtn.click();
    await settle(el);
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe("角色文案", () => {
  it("来自 profile.role，而不是 isDisabled 推断", async () => {
    getCurrentUserMock.mockResolvedValue({
      result: { id: "u2", displayName: "李四", isDisabled: true, role: "user" },
    });
    const el = await mount();

    const row = el.querySelector(".settings-avatar-row")!;
    expect(row.textContent).not.toContain("管理员");
    expect(row.textContent).toContain("用户");
  });

  it("启用状态的普通用户同样不显示「管理员」", async () => {
    getCurrentUserMock.mockResolvedValue({
      result: { id: "u3", displayName: "王五", isDisabled: false, role: "user" },
    });
    const el = await mount();

    const row = el.querySelector(".settings-avatar-row")!;
    expect(row.textContent).not.toContain("管理员");
    expect(row.textContent).toContain("用户");
  });
});

describe("行内校验", () => {
  it("创建 Key：名称为空时提交禁用，提交时校验、输入时清除", async () => {
    const el = await mount();
    (el as any).activeTab = "apiKeys";
    await el.updateComplete;
    buttonByText(el, "+ 添加 Key").click();
    await el.updateComplete;

    expect(buttonByText(el, "创建 Key").disabled).toBe(true);

    // 提交时校验（回车）→ 行内错误，不调用创建接口
    const input = el.querySelector<HTMLInputElement>(".modal-box .form-input")!;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(el.querySelector(".modal-box [role='alert']")?.textContent).toContain("请输入 Key 名称");
    expect(apiKeyApiMock.create).not.toHaveBeenCalled();

    // 输入时清除
    input.value = "Agent Key";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;
    expect(el.querySelector(".modal-box [role='alert']")).toBeNull();
    expect(buttonByText(el, "创建 Key").disabled).toBe(false);
  });

  it("修改密码：校验通过前禁用提交，错误行内展示", async () => {
    const el = await mount();
    (el as any).activeTab = "security";
    await el.updateComplete;

    expect(buttonByText(el, "修改密码").disabled).toBe(true);

    (el as any).oldPassword = "old-secret";
    (el as any).newPassword = "new-secret-1";
    (el as any).confirmPassword = "new-secret-2";
    await el.updateComplete;
    expect(buttonByText(el, "修改密码").disabled).toBe(true);

    // 提交时校验 → 行内错误，不调用接口
    await (el as any).changePassword();
    await el.updateComplete;
    expect(el.querySelector("[role='alert']")?.textContent).toContain("两次输入的新密码不一致");
    expect(changePasswordMock).not.toHaveBeenCalled();

    // 输入时清除
    const inputs = Array.from(el.querySelectorAll<HTMLInputElement>(".settings-section .form-input"));
    inputs[2].value = "new-secret-1";
    inputs[2].dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;
    expect(el.querySelector("[role='alert']")).toBeNull();
    expect(buttonByText(el, "修改密码").disabled).toBe(false);
  });
});
