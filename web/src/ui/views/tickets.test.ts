import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listMock = vi.hoisted(() => vi.fn());
const statisticsMock = vi.hoisted(() => vi.fn());

vi.mock("../../api/tickets.js", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../../api/tickets.js")>();
  return {
    ...orig,
    ticketApi: { ...orig.ticketApi, list: listMock, statistics: statisticsMock },
  };
});
vi.mock("../../api/sse-client.js", () => ({
  connectSse: vi.fn(() => ({ close: vi.fn(), closed: false })),
}));
vi.mock("../components/toast.js", () => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

import {
  STATE_TABS,
  fmtDuration,
  isAgentMessage,
  messageText,
  availableActions,
  briefingSteps,
  failureKindLabel,
  hasSuggestions,
  stateBadgeClass,
  stateLabel,
  validateResolution,
  TicketsView,
} from "./tickets.js";

describe("tickets view helpers", () => {
  it("状态机迁移矩阵与后端一致", () => {
    expect(availableActions("open")).toEqual(["claim", "close"]);
    expect(availableActions("claimed")).toEqual(["start", "abandon"]);
    expect(availableActions("in_progress")).toEqual(["resolve"]);
    expect(availableActions("resolved")).toEqual(["close", "reopen"]);
    expect(availableActions("closed")).toEqual([]);
  });

  it("状态徽标与标签齐全", () => {
    for (const s of ["open", "claimed", "in_progress", "resolved", "closed"] as const) {
      expect(stateLabel(s)).toBeTruthy();
      expect(stateBadgeClass(s)).toContain("ticket-badge");
    }
    // 待认领用 alarms 语义橙
    expect(stateBadgeClass("open")).toContain("--open");
  });

  it("解决必填校验", () => {
    expect(validateResolution("")).toContain("必填");
    expect(validateResolution("   ")).toContain("必填");
    expect(validateResolution("更换轴承 NSK-6205")).toBeNull();
  });

  it("failure_kind 标签映射", () => {
    expect(failureKindLabel("policy")).toBe("策略拒绝");
    expect(failureKindLabel("agent_unavailable")).toBe("Agent 不可用");
    expect(failureKindLabel(null)).toBe("未知");
    expect(failureKindLabel("future_kind")).toBe("future_kind");
  });

  it("简报部分字段缺失态：suggested 空则隐藏", () => {
    expect(hasSuggestions({ suggestedNextSteps: [] })).toBe(false);
    expect(hasSuggestions({})).toBe(false);
    expect(hasSuggestions({ suggestedNextSteps: ["现场检查"] })).toBe(true);
    expect(briefingSteps(undefined)).toEqual([]);
  });

  it("M2-d fmtDuration 人性化", () => {
    expect(fmtDuration(null)).toBe("—");
    expect(fmtDuration(45)).toBe("45 秒");
    expect(fmtDuration(180)).toBe("3 分钟");
    expect(fmtDuration(7200)).toBe("2.0 小时");
    expect(fmtDuration(172800)).toBe("2.0 天");
  });

  it("M2-b 对话消息：纯文本提取与角色判定", () => {
    expect(
      messageText({
        role: "assistant",
        content: [
          { type: "text", text: "我已升级此工单。" },
          { type: "tool_call", name: "query_events" },
          { type: "text", text: "建议现场检查。" },
        ],
      } as any),
    ).toBe("我已升级此工单。\n建议现场检查。");
    // tool/a2ui 块不进面板（XSS 面零新增）
    expect(messageText({ role: "user", content: [{ type: "a2ui", text: undefined }] } as any)).toBe("");
    expect(isAgentMessage({ role: "assistant", content: [] } as any)).toBe(true);
    expect(isAgentMessage({ role: "user", content: [] } as any)).toBe(false);
  });

  it("状态 tabs 含全部五个", () => {
    expect(STATE_TABS.map((t) => t.key)).toEqual(["", "open", "in_progress", "resolved", "closed"]);
  });
});

// ── Task 3.1：列表加载 / 错误 / 空态 ──

const mounted: TicketsView[] = [];

async function createTicketsView(): Promise<TicketsView> {
  const el = document.createElement("view-tickets") as TicketsView;
  document.body.appendChild(el);
  mounted.push(el);
  await el.updateComplete;
  await el.loadList();
  await el.updateComplete;
  listMock.mockClear();
  return el;
}

beforeEach(() => {
  vi.clearAllMocks();
  listMock.mockResolvedValue({ tickets: [], unclaimedCount: 0 });
  statisticsMock.mockResolvedValue(null);
});

afterEach(() => {
  while (mounted.length) mounted.pop()?.remove();
});

describe("工单列表状态（Task 3.1）", () => {
  it("loadList 抛错时渲染 .state-error，且页面不出现「Agent 都搞定了」", async () => {
    const el = await createTicketsView();
    listMock.mockRejectedValueOnce(new Error("500 Internal Server Error"));

    await el.loadList();
    await el.updateComplete;

    expect(el.querySelector(".state-error")).toBeTruthy();
    expect(el.querySelector(".state-error__retry")).toBeTruthy();
    expect(el.textContent).not.toContain("Agent 都搞定了");
  });

  it("成功且为空时仍显示「暂无待办工单——Agent 都搞定了」", async () => {
    const el = await createTicketsView();

    await el.loadList();
    await el.updateComplete;

    expect(el.textContent).toContain("暂无待办工单——Agent 都搞定了");
    expect(el.querySelector(".state-error")).toBeNull();
  });

  it("错误态点「重试」会再次调用 loadList", async () => {
    const el = await createTicketsView();
    listMock.mockRejectedValueOnce(new Error("500 Internal Server Error"));
    await el.loadList();
    await el.updateComplete;

    const loadSpy = vi.spyOn(el, "loadList");
    el.querySelector<HTMLButtonElement>(".state-error__retry")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;

    expect(loadSpy).toHaveBeenCalled();
  });
});
