/**
 * 定时任务页状态 / 确认 / 模态框测试（Task 3.2）。
 *
 * 锁的是：
 * - saveForm 成功后直接关闭模态框，不再弹「放弃未保存的更改」
 * - 用户主动关闭且表单已改 → 走 confirm-modal（不再调用 window.confirm）
 * - 「立即运行」对 device_command 任务先弹确认
 * - 列表加载失败渲染 .state-error + .state-error__retry，且不渲染空态
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cronApiMock = vi.hoisted(() => ({
  getJobs: vi.fn(),
  getStatistics: vi.fn(),
  createJob: vi.fn(),
  updateJob: vi.fn(),
  deleteJob: vi.fn(),
  runJobNow: vi.fn(),
  getJobExecutions: vi.fn(),
  getAllExecutions: vi.fn(),
}));
const thingListMock = vi.hoisted(() => vi.fn());

vi.mock("../../api/cron.js", () => ({ cronApi: cronApiMock }));
vi.mock("../../api/things.js", () => ({ thingApi: { list: thingListMock } }));
vi.mock("../components/toast.js", () => ({ success: vi.fn(), error: vi.fn() }));

import "./cron.js";
import type { CronView } from "./cron.js";
import type { Job } from "../../types/index.js";

const mounted: HTMLElement[] = [];

const mkJob = (over: Partial<Job> = {}): Job =>
  ({
    id: "j1",
    name: "巡检任务",
    jobType: "http",
    cronExpression: "0 * * * *",
    config: "{}",
    timeoutSeconds: 300,
    retryCount: 0,
    retryDelaySeconds: 60,
    concurrency: 1,
    isEnabled: true,
    isRunning: false,
    runCount: 0,
    successCount: 0,
    failCount: 0,
    createdAt: "2026-12-08T00:00:00Z",
    updatedAt: "2026-12-08T00:00:00Z",
    ...over,
  }) as Job;

async function createView(): Promise<CronView> {
  const el = document.createElement("view-cron") as CronView;
  document.body.appendChild(el);
  mounted.push(el);
  await el.updateComplete;
  await vi.waitFor(() => expect(el.initialLoading).toBe(false));
  return el;
}

function confirmModal(host: HTMLElement) {
  const cm = host.querySelector("confirm-modal") as HTMLElement & {
    open: boolean;
    updateComplete: Promise<unknown>;
  };
  expect(cm).toBeTruthy();
  return cm;
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const btn = [...root.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === text,
  );
  expect(btn, `button「${text}」`).toBeTruthy();
  return btn as HTMLButtonElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  cronApiMock.getJobs.mockResolvedValue({ result: [] });
  cronApiMock.getStatistics.mockResolvedValue({ result: null });
  cronApiMock.createJob.mockResolvedValue({ result: mkJob() });
  cronApiMock.updateJob.mockResolvedValue({ result: mkJob() });
  cronApiMock.deleteJob.mockResolvedValue({ result: null });
  cronApiMock.runJobNow.mockResolvedValue({ result: { id: "run-1" } });
  cronApiMock.getJobExecutions.mockResolvedValue({ result: [] });
  thingListMock.mockResolvedValue({ result: { items: [], total: 0 } });
});

afterEach(() => {
  while (mounted.length) mounted.pop()?.remove();
  vi.restoreAllMocks();
});

describe("定时任务 — 保存后关闭（Task 3.2）", () => {
  it("saveForm 成功后不弹「放弃未保存的更改」，模态框直接关闭", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const el = await createView();

    el.openCreate();
    await el.updateComplete;
    el.formName = "改过的名字";
    await el.updateComplete;

    await el.saveForm();

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(el.showModal).toBe(false);
    expect(cronApiMock.createJob).toHaveBeenCalledTimes(1);
  });

  it("用户主动关闭且表单已改 → 弹 confirm-modal（不调用 window.confirm）", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const el = await createView();

    el.openCreate();
    await el.updateComplete;
    el.formName = "改过的名字";
    await el.updateComplete;

    buttonByText(el, "取消").click();
    await el.updateComplete;

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(el.showModal).toBe(true);
    const cm = confirmModal(el);
    expect(cm.open).toBe(true);
    await cm.updateComplete;
    expect(el.querySelector(".confirm-modal-overlay")).toBeTruthy();

    buttonByText(el.querySelector("confirm-modal") as ParentNode, "确认执行").click();
    await el.updateComplete;
    expect(el.showModal).toBe(false);
  });

  it("表单未改时用户主动关闭不弹确认", async () => {
    const el = await createView();
    el.openCreate();
    await el.updateComplete;

    buttonByText(el, "取消").click();
    await el.updateComplete;

    expect(confirmModal(el).open).toBe(false);
    expect(el.showModal).toBe(false);
  });
});

describe("定时任务 — 确认框不被 inert（C1）", () => {
  it("确认框打开期间不重挂编辑弹层外壳：confirm-modal 上没有 inert", async () => {
    const el = await createView();
    el.openCreate();
    await el.updateComplete;
    el.formName = "改过的名字";
    await el.updateComplete;

    buttonByText(el, "取消").click();
    await el.updateComplete;

    const cm = confirmModal(el);
    expect(cm.open).toBe(true);
    expect(cm.hasAttribute("inert")).toBe(false);
    expect(cm.inert).toBeFalsy();

    // 取消确认后外壳挂回编辑弹层，用户可继续编辑
    buttonByText(el.querySelector("confirm-modal") as ParentNode, "取消").click();
    await el.updateComplete;

    expect(cm.open).toBe(false);
    expect(el.showModal).toBe(true);
    const overlay = el.querySelector(".cron-modal-overlay") as HTMLElement;
    expect(overlay.getAttribute("role")).toBe("dialog");
    expect(document.activeElement && overlay.contains(document.activeElement)).toBe(true);
  });

  it("搜索输入在防抖窗口内重渲染不回退，250ms 后才应用筛选", async () => {
    const el = await createView();
    const input = el.querySelector(".cron-toolbar__search input") as HTMLInputElement;
    expect(input).toBeTruthy();

    input.value = "巡检";
    input.dispatchEvent(new Event("input"));
    await el.updateComplete;

    expect(input.value).toBe("巡检");
    expect(el.searchQuery).toBe("");

    // 防抖窗口内的任意重渲染都不能把已输入字符写回旧值
    el.showExecutionsPanel = true;
    await el.updateComplete;
    expect(input.value).toBe("巡检");

    await vi.waitFor(() => expect(el.searchQuery).toBe("巡检"));
  });
});

describe("定时任务 — 危险操作确认（Task 3.2）", () => {
  it("「立即运行」对 device_command 任务先弹确认，确认后才下发", async () => {
    const el = await createView();
    el.jobs = [mkJob({ jobType: "device_command", name: "下发命令" })];
    await el.updateComplete;

    const runBtn = [...el.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === "立即执行",
    ) as HTMLButtonElement;
    expect(runBtn).toBeTruthy();
    runBtn.click();
    await el.updateComplete;

    expect(cronApiMock.runJobNow).not.toHaveBeenCalled();
    const cm = confirmModal(el);
    expect(cm.open).toBe(true);

    buttonByText(el.querySelector("confirm-modal") as ParentNode, "确认执行").click();
    await vi.waitFor(() => expect(cronApiMock.runJobNow).toHaveBeenCalledWith("j1"));
  });

  it("「立即运行」对非 device_command 任务不弹确认", async () => {
    const el = await createView();
    el.jobs = [mkJob({ jobType: "http" })];
    await el.updateComplete;

    const runBtn = [...el.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === "立即执行",
    ) as HTMLButtonElement;
    runBtn.click();
    await el.updateComplete;

    expect(confirmModal(el).open).toBe(false);
    await vi.waitFor(() => expect(cronApiMock.runJobNow).toHaveBeenCalledWith("j1"));
  });

  it("删除任务走 confirm-modal（不调用 window.confirm）", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const el = await createView();
    el.jobs = [mkJob()];
    await el.updateComplete;

    const delBtn = [...el.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === "删除",
    ) as HTMLButtonElement;
    delBtn.click();
    await el.updateComplete;

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(cronApiMock.deleteJob).not.toHaveBeenCalled();
    expect(confirmModal(el).open).toBe(true);

    buttonByText(el.querySelector("confirm-modal") as ParentNode, "确认执行").click();
    await vi.waitFor(() => expect(cronApiMock.deleteJob).toHaveBeenCalledWith("j1"));
  });
});

describe("定时任务 — 列表状态（Task 3.2）", () => {
  it("加载失败渲染 .state-error + 重试，且不渲染空态", async () => {
    cronApiMock.getJobs.mockRejectedValueOnce(new Error("加载定时任务失败"));
    const el = await createView();

    await vi.waitFor(() => expect(el.querySelector(".state-error")).toBeTruthy());
    expect(el.querySelector(".state-error__retry")).toBeTruthy();
    expect(el.textContent).not.toContain("暂无定时任务");

    cronApiMock.getJobs.mockResolvedValue({ result: [] });
    (el.querySelector(".state-error__retry") as HTMLElement).click();
    await vi.waitFor(() => expect(cronApiMock.getJobs).toHaveBeenCalledTimes(2));
  });

  it("无任务渲染 .state-empty；筛选无结果渲染 .state-empty--filtered", async () => {
    const el = await createView();
    expect(el.querySelector(".state-empty")).toBeTruthy();
    expect(el.querySelector(".state-empty--filtered")).toBeNull();

    el.jobs = [mkJob()];
    el.filterType = "sql";
    await el.updateComplete;
    expect(el.querySelector(".state-empty--filtered")).toBeTruthy();
  });

  it("模态框接 attachModalShell：Esc 关闭、背景 inert、关闭后焦点归还", async () => {
    const el = await createView();
    const trigger = buttonByText(el, "新建任务");
    trigger.focus();

    trigger.click();
    await el.updateComplete;

    const overlay = el.querySelector(".modal-overlay[role='dialog']") as HTMLElement;
    expect(overlay).toBeTruthy();
    expect(overlay.contains(document.activeElement)).toBe(true);
    expect(document.querySelectorAll("[inert]").length).toBeGreaterThan(0);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await el.updateComplete;
    expect(el.showModal).toBe(false);
    expect(document.querySelectorAll("[inert]").length).toBe(0);
    expect(document.activeElement).toBe(trigger);
  });
});
