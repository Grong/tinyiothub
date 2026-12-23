/**
 * Task 3.3 · 权限页签危险操作确认锁定测试。
 *
 * 锁的是：
 * - 全局权限 select 切到 full_access 时，第一次不调用保存接口，先弹二次确认；
 * - 确认后才保存；取消则不保存且 UI 回到当前模式；
 * - 保存失败时回滚 UI 并显示错误 callout（已有实现，锁定该行为）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "lit";

const apiGetMock = vi.hoisted(() => vi.fn());
const apiPutMock = vi.hoisted(() => vi.fn());
const fetchScheduleMock = vi.hoisted(() => vi.fn());
const updateScheduleMock = vi.hoisted(() => vi.fn());

vi.mock("../../api/client.js", () => ({ apiGet: apiGetMock, apiPut: apiPutMock }));
vi.mock("../../api/assistant.js", () => ({
  fetchAssistantSchedule: fetchScheduleMock,
  updateAssistantSchedule: updateScheduleMock,
}));

import { renderPermissionsTab } from "./agents-permissions-tab.js";

const schedule = {
  enabled: true,
  intervalSeconds: 3600,
  prompt: "",
  nextWakeAt: null,
  lastWakeAt: null,
  lastOutcome: null,
};

const policy = (mode: string) => ({
  permissionMode: mode,
  allowedActions: ["*"],
  deniedActions: [],
  maxActionsPerRun: 3,
  maxActionsPerHour: 30,
});

const hosts: HTMLElement[] = [];
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  apiGetMock.mockResolvedValue({ result: policy("ask") });
  fetchScheduleMock.mockResolvedValue(schedule);
});

afterEach(() => {
  while (hosts.length) hosts.pop()?.remove();
});

function setup(workspaceId: string) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  hosts.push(host);
  const onUpdate = () => {
    render(renderPermissionsTab(workspaceId, onUpdate), host);
  };
  onUpdate();
  return { host };
}

function modeSelect(host: HTMLElement): HTMLSelectElement {
  const select = host.querySelector<HTMLSelectElement>("#agent-permission-mode");
  if (!select) throw new Error("未找到权限模式 select");
  return select;
}

function switchTo(host: HTMLElement, value: string): void {
  const select = modeSelect(host);
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function confirmButton(host: HTMLElement): HTMLButtonElement {
  const btn = host.querySelector<HTMLButtonElement>(".confirm-modal__actions .btn--danger");
  if (!btn) throw new Error("未找到确认弹层的确认按钮");
  return btn;
}

describe("全局权限 full_access 二次确认", () => {
  it("第一次不调用保存接口，显示确认；确认后才调用", async () => {
    const { host } = setup("ws-confirm");
    await flush();

    switchTo(host, "full_access");
    await flush();

    expect(apiPutMock).not.toHaveBeenCalled();
    // select 回到当前值，等待用户确认
    expect(modeSelect(host).value).toBe("ask");

    const modal = host.querySelector("confirm-modal") as any;
    expect(modal).not.toBeNull();
    expect(modal.open).toBe(true);
    await modal.updateComplete;
    expect(
      host.querySelector('.modal-overlay[role="dialog"][aria-modal="true"]'),
    ).not.toBeNull();

    apiPutMock.mockResolvedValue({ result: policy("full_access") });
    confirmButton(host).click();
    await flush();

    expect(apiPutMock).toHaveBeenCalledTimes(1);
    expect(apiPutMock.mock.calls[0][0]).toBe("/workspaces/ws-confirm/agent/policy");
    expect(apiPutMock.mock.calls[0][1].permissionMode).toBe("full_access");
    expect(host.querySelector("confirm-modal")).toBeNull();
  });

  it("取消确认不调用保存接口", async () => {
    const { host } = setup("ws-cancel");
    await flush();

    switchTo(host, "full_access");
    await flush();

    const modal = host.querySelector("confirm-modal") as any;
    expect(modal?.open).toBe(true);
    await modal.updateComplete;

    (host.querySelector(".confirm-modal__actions .btn--ghost") as HTMLButtonElement).click();
    await flush();

    expect(apiPutMock).not.toHaveBeenCalled();
    expect(host.querySelector("confirm-modal")).toBeNull();
    expect(modeSelect(host).value).toBe("ask");
  });

  it("其他模式不弹确认，直接保存", async () => {
    const { host } = setup("ws-plain");
    await flush();

    apiPutMock.mockResolvedValue({ result: policy("read_only") });
    switchTo(host, "read_only");
    await flush();

    expect(host.querySelector("confirm-modal")).toBeNull();
    expect(apiPutMock).toHaveBeenCalledTimes(1);
    expect(apiPutMock.mock.calls[0][1].permissionMode).toBe("read_only");
  });

  it("保存失败时回滚 UI 并显示错误 callout", async () => {
    const { host } = setup("ws-fail");
    await flush();

    apiPutMock.mockRejectedValue(new Error("策略保存失败"));
    switchTo(host, "full_access");
    await flush();

    const modal = host.querySelector("confirm-modal") as any;
    expect(modal?.open).toBe(true);
    await modal.updateComplete;

    confirmButton(host).click();
    await flush();

    expect(apiPutMock).toHaveBeenCalledTimes(1);
    expect(host.querySelector(".callout.error")?.textContent).toContain("策略保存失败");
    expect(modeSelect(host).value).toBe("ask");
  });
});
