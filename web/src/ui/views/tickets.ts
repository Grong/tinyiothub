/**
 * 工单工作台（工单模块 M1）— 双栏 master-detail。
 *
 * 设计规格（设计文档 Design Review Addendum）：
 * - 布局：≥768px 左列表(320px)+右详情；<768px 列表/详情全宽互斥切换+返回键。
 * - 简报是信任锚点：problem 置顶加粗，steps 编号列表（失败波浪线），
 *   suggestedNextSteps 为空时隐藏该节。长文本（problem/建议/解决方案/
 *   对话）经共享 md()（marked + DOMPurify）渲 Markdown——2026-09-27 起
 *   替代纯文本（设计 Addendum 的禁 unsafeHTML 约定随之更新：只许经
 *   md() 消毒后的 unsafeHTML）。
 * - 交互状态：loading 骨架 / 空态「暂无待办工单——Agent 都搞定了」/
 *   错误 toast+重试 / 认领冲突 toast「已被 X 认领」/ SSE 断线细条。
 * - 状态色复用 alarms 语义：待认领 #f97316 / 处理中 #eab308 / 已解决 绿 / 已关闭 灰。
 */

import { LitElement, html, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { md } from "../shared/markdown.js";
import {
  ticketApi,
  type Ticket,
  type TicketDetail,
  type TicketBriefing,
  type TicketStatistics,
} from "../../api/tickets.js";
import { connectSse, type SseConnection } from "../../api/sse-client.js";
import {
  createChatState,
  loadChatHistory,
  sendChatMessage,
  type ChatState,
  type ChatMessage,
} from "../controllers/chat.js";
import { success, error as toastError, warn } from "../components/toast.js";
import "./tickets.css";

// ── 纯函数助手（vitest 直接测这些，不需要 DOM）──

export type TicketState = Ticket["state"];

export const STATE_TABS = [
  { key: "", label: "全部" },
  { key: "open", label: "待认领" },
  { key: "in_progress", label: "处理中" },
  { key: "resolved", label: "已解决" },
  { key: "closed", label: "已关闭" },
] as const;

export function stateLabel(s: TicketState): string {
  return (
    { open: "待认领", claimed: "已认领", in_progress: "处理中", resolved: "已解决", closed: "已关闭" } as const
  )[s];
}

export function stateBadgeClass(s: TicketState): string {
  return (
    {
      open: "ticket-badge ticket-badge--open",
      claimed: "ticket-badge ticket-badge--claimed",
      in_progress: "ticket-badge ticket-badge--doing",
      resolved: "ticket-badge ticket-badge--done",
      closed: "ticket-badge ticket-badge--closed",
    } as const
  )[s];
}

export function failureKindLabel(kind: string | null | undefined): string {
  if (!kind) return "未知";
  return (
    {
      budget: "预算耗尽",
      policy: "策略拒绝",
      llm: "LLM 失败",
      timeout: "超时",
      tool: "工具执行失败",
      agent_unavailable: "Agent 不可用",
    } as Record<string, string>
  )[kind] ?? kind;
}

/** 各状态下可用的操作（与后端状态机迁移矩阵一致）。 */
export function availableActions(
  s: TicketState,
): Array<"claim" | "start" | "resolve" | "close" | "abandon" | "reopen"> {
  switch (s) {
    case "open":
      return ["claim", "close"];
    case "claimed":
      return ["start", "abandon"];
    case "in_progress":
      return ["resolve"];
    case "resolved":
      return ["close", "reopen"];
    case "closed":
      return [];
  }
}

export function validateResolution(text: string): string | null {
  if (!text.trim()) return "必填：写清楚你实际怎么解决的";
  return null;
}

export function briefingSteps(b: TicketBriefing | undefined) {
  return b?.stepsAttempted ?? [];
}

export function hasSuggestions(b: TicketBriefing | undefined): boolean {
  return (b?.suggestedNextSteps?.length ?? 0) > 0;
}

/** 对话消息纯文本提取（M2-b：只渲 text block，tool/a2ui 块不进工单面板）。 */
export function messageText(m: ChatMessage): string {
  return (m.content ?? [])
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("\n");
}

/** 时长人性化（M2-d 统计条）：秒 → "3 分钟" / "2 小时" / "1 天"。 */
export function fmtDuration(secs: number | null | undefined): string {
  if (secs === null || secs === undefined) return "—";
  if (secs < 60) return `${Math.round(secs)} 秒`;
  if (secs < 3600) return `${Math.round(secs / 60)} 分钟`;
  if (secs < 86400) return `${(secs / 3600).toFixed(1)} 小时`;
  return `${(secs / 86400).toFixed(1)} 天`;
}

/** 面板可见角色（system 静默；其余按 role 分左右）。 */
export function isAgentMessage(m: ChatMessage): boolean {
  return (m.role || "").toLowerCase() !== "user";
}

// ── 视图 ──

@customElement("view-tickets")
export class TicketsView extends LitElement {
  @state() tickets: Ticket[] = [];
  @state() detail: TicketDetail | null = null;
  @state() initialLoading = true;
  @state() refreshing = false;
  @state() listError: string | null = null;
  @state() detailLoading = false;
  @state() filterState = "";
  @state() unclaimedCount = 0;
  @state() actionInFlight = false;
  @state() resolutionText = "";
  @state() resolutionError: string | null = null;
  @state() sseConnected = true;
  /** 移动端：false=列表，true=详情 */
  @state() mobileDetail = false;
  @state() stats: TicketStatistics | null = null;
  /** 工单对话（M2-b）：detail.session_key 存在时初始化 */
  @state() chatState: ChatState | null = null;
  @state() chatDraft = "";

  private sseConn: SseConnection | null = null;
  private poller: number | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    void this.loadList();
    this.sseConn = connectSse(
      "/api/v1/workspaces/notifications/stream",
      (event) => {
        if (event === "ticket_created") {
          warn("新工单到达：请查看简报");
          void this.loadList();
        }
      },
      () => {
        this.sseConnected = false;
      },
    );
    // 未认领 badge 兜底刷新（SSE 断线时仍可见）。
    this.poller = window.setInterval(() => void this.loadList(true), 60_000);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.sseConn?.close();
    if (this.poller !== null) window.clearInterval(this.poller);
  }

  async loadList(silent = false) {
    if (!silent && !this.initialLoading) this.refreshing = true;
    try {
      const res = await ticketApi.list({
        state: this.filterState || undefined,
        page: 1,
        page_size: 50,
      });
      this.tickets = res.tickets;
      this.unclaimedCount = res.unclaimedCount;
      this.sseConnected = true;
      this.listError = null;
      this.stats = await ticketApi.statistics().catch(() => null);
    } catch (e) {
      const message = `工单加载失败: ${(e as Error).message}`;
      this.listError = message;
      toastError(message);
    } finally {
      this.initialLoading = false;
      this.refreshing = false;
    }
  }

  async openDetail(id: number) {
    this.detailLoading = true;
    this.mobileDetail = true;
    try {
      this.detail = await ticketApi.detail(id);
      this.resolutionText = "";
      this.resolutionError = null;
      // M2-b：对话面板懒加载
      if (this.detail.sessionKey) {
        this.chatState = createChatState(this.detail.sessionKey, "default");
        this.chatState.onChange = () => this.requestUpdate();
        void loadChatHistory(this.chatState);
      } else {
        this.chatState = null;
      }
    } catch (e) {
      toastError(`工单详情加载失败: ${(e as Error).message}`);
    } finally {
      this.detailLoading = false;
    }
  }

  private async act(action: "claim" | "start" | "close" | "abandon" | "reopen") {
    if (!this.detail || this.actionInFlight) return;
    this.actionInFlight = true;
    const id = this.detail.id;
    try {
      await ticketApi[action](id);
      success(
        { claim: "已认领", start: "已开始处理", close: "已关闭", abandon: "已放弃认领", reopen: "已重新打开" }[
          action
        ],
      );
      await this.openDetail(id);
      void this.loadList(true);
    } catch (e) {
      // 后端 409 文案即冲突语义（「已被 X 认领」等），直接透出。
      toastError((e as Error).message);
      await this.openDetail(id);
      void this.loadList(true);
    } finally {
      this.actionInFlight = false;
    }
  }

  private sendChat() {
    const msg = this.chatDraft.trim();
    if (!msg || !this.chatState || this.chatState.chatSending) return;
    this.chatDraft = "";
    sendChatMessage(this.chatState, msg);
  }

  private async submitResolve() {
    if (!this.detail || this.actionInFlight) return;
    const err = validateResolution(this.resolutionText);
    this.resolutionError = err;
    if (err) return;
    this.actionInFlight = true;
    const id = this.detail.id;
    try {
      await ticketApi.resolve(id, this.resolutionText.trim());
      success("已解决，解法已回流 Agent");
      await this.openDetail(id);
      void this.loadList(true);
    } catch (e) {
      toastError((e as Error).message);
    } finally {
      this.actionInFlight = false;
    }
  }

  // ── 渲染 ──

  render() {
    return html`
      <div class="tickets-page">
        <div class="tickets-header">
          ${this.unclaimedCount > 0
            ? html`<span class="unclaimed-badge" aria-label="${this.unclaimedCount} 条待认领工单"
                >${this.unclaimedCount} 待认领</span
              >`
            : nothing}
          <button class="btn btn--ghost" @click=${() => this.loadList()} ?disabled=${this.refreshing}>刷新</button>
        </div>
        ${this.renderStats()}
        ${!this.sseConnected
          ? html`<div class="sse-banner">实时更新已断开，点击刷新获取最新</div>`
          : nothing}
        <div class="tickets-tabs" role="tablist">
          ${STATE_TABS.map(
            (t) => html`
              <button
                role="tab"
                aria-selected=${this.filterState === t.key}
                class="tab ${this.filterState === t.key ? "tab--active" : ""}"
                @click=${() => {
                  this.filterState = t.key;
                  void this.loadList();
                }}
                >${t.label}</button
              >
            `,
          )}
        </div>
        <div class="tickets-layout ${this.mobileDetail ? "tickets-layout--detail" : ""}">
          <div class="tickets-list">${this.renderList()}</div>
          <div class="tickets-detail">${this.renderDetail()}</div>
        </div>
      </div>
    `;
  }

  private renderStats(): TemplateResult {
    const st = this.stats;
    if (!st || st.runsTotal === 0) return html`${nothing}`;
    return html`
      <div class="stats-bar" aria-label="工单指标">
        <span>升级率 ${(st.escalationRate * 100).toFixed(1)}%（${st.ticketsTotal}/${st.runsTotal} runs）</span>
        <span>平均响应 ${fmtDuration(st.avgTimeToAckSecs)}</span>
        <span>平均解决 ${fmtDuration(st.avgTimeToResolveSecs)}</span>
      </div>
    `;
  }

  private renderList(): TemplateResult {
    if (this.initialLoading) {
      return html`${[1, 2, 3].map(() => html`<div class="ticket-row ticket-row--skeleton"></div>`)}`;
    }
    const errorBar = this.listError
      ? html`
          <div class="state-error" role="alert">
            <span class="state-error__message">${this.listError}</span>
            <button class="btn btn--ghost btn--sm state-error__retry" @click=${() => this.loadList()}>
              重试
            </button>
          </div>
        `
      : nothing;
    const refreshingBar = this.refreshing
      ? html`<div class="state-refreshing" role="progressbar" aria-label="刷新中"></div>`
      : nothing;
    if (this.tickets.length === 0) {
      if (this.listError) return html`${refreshingBar}${errorBar}`;
      return html`
        ${refreshingBar}
        <div class="tickets-empty">
          <p>暂无待办工单——Agent 都搞定了</p>
          ${this.filterState !== "closed"
            ? html`<button class="btn btn--ghost" @click=${() => {
                this.filterState = "closed";
                void this.loadList();
              }}>查看已关闭</button>`
            : nothing}
        </div>
      `;
    }
    return html`
      ${refreshingBar}${errorBar}
      ${this.tickets.map(
        (t) => html`
          <div
            class="ticket-row ${this.detail?.id === t.id ? "ticket-row--active" : ""}"
            role="button"
            tabindex="0"
            @click=${() => this.openDetail(t.id)}
            @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.openDetail(t.id)}
          >
            <div class="ticket-row__title">${t.title}</div>
            <div class="ticket-row__meta">
              <span class=${stateBadgeClass(t.state)}>${stateLabel(t.state)}</span>
              ${t.thingId ? html`<span class="ticket-row__thing">${t.thingId}</span>` : nothing}
              <span class="ticket-row__time">${t.createdAt.slice(0, 16)}</span>
            </div>
          </div>
        `,
      )}
    `;
  }

  private renderDetail(): TemplateResult {
    if (this.detailLoading) return html`<div class="ticket-panel ticket-panel--skeleton"></div>`;
    const d = this.detail;
    if (!d) {
      return html`<div class="tickets-empty tickets-empty--detail">选择左侧工单查看简报</div>`;
    }
    const actions = availableActions(d.state);
    return html`
      <div class="detail-topbar">
        <button class="btn btn--ghost detail-back" @click=${() => (this.mobileDetail = false)}>← 返回</button>
        <div class="detail-actions">
          ${actions.includes("claim")
            ? html`<button class="btn btn--primary" ?disabled=${this.actionInFlight} @click=${() => this.act("claim")}>认领</button>`
            : nothing}
          ${actions.includes("start")
            ? html`<button class="btn btn--primary" ?disabled=${this.actionInFlight} @click=${() => this.act("start")}>开始处理</button>`
            : nothing}
          ${actions.includes("abandon")
            ? html`<button class="btn btn--ghost" ?disabled=${this.actionInFlight} @click=${() => this.act("abandon")}>放弃认领</button>`
            : nothing}
          ${actions.includes("close")
            ? html`<button class="btn btn--ghost" ?disabled=${this.actionInFlight} @click=${() => this.act("close")}>关闭</button>`
            : nothing}
          ${actions.includes("reopen")
            ? html`<button class="btn btn--ghost" ?disabled=${this.actionInFlight} @click=${() => this.act("reopen")}>重新打开</button>`
            : nothing}
        </div>
      </div>
      <h3 class="detail-title">${d.title}</h3>
      <div class="detail-meta">
        <span class=${stateBadgeClass(d.state)}>${stateLabel(d.state)}</span>
        ${d.thingId ? html`<span>物：${d.thingId}</span>` : html`<span>工作区级故障</span>`}
        ${d.assigneeId ? html`<span>指派人：${d.assigneeId}</span>` : nothing}
        <span>${d.createdAt.slice(0, 16)}</span>
      </div>
      ${this.renderBriefing(d.briefing)} ${this.renderChat()} ${this.renderTimeline(d)} ${this.renderResolve(d)}
    `;
  }

  private renderBriefing(b: TicketBriefing): TemplateResult {
    const steps = briefingSteps(b);
    return html`
      <section class="ticket-panel briefing">
        <h4 class="ticket-panel__title">Agent 简报 · 我试过了这些</h4>
        <div class="briefing__problem markdown-body">
          ${b.problem ? unsafeHTML(md(b.problem)) : "（无问题描述）"}
        </div>
        ${steps.length > 0
          ? html`
              <ol class="briefing__steps">
                ${steps.map(
                  (s) => html`
                    <li class=${s.error ? "briefing__step briefing__step--fail" : "briefing__step"}>
                      ${s.action} — ${s.result}${s.error ? html`（${s.error}）` : nothing}
                    </li>
                  `,
                )}
              </ol>
            `
          : nothing}
        <div class="briefing__kv">
          ${b.lastError
            ? html`<div class="briefing__row"><span class="briefing__k">最后错误</span><span>${b.lastError}</span></div>`
            : nothing}
          <div class="briefing__row">
            <span class="briefing__k">失败类型</span>
            <span class="ticket-badge ticket-badge--kind">${failureKindLabel(b.failureKind)}</span>
          </div>
        </div>
        ${hasSuggestions(b)
          ? html`
              <div class="briefing__suggest">
                <div class="briefing__k">建议</div>
                ${b.suggestedNextSteps!.map(
                  (s) => html`<div class="briefing__suggest-item markdown-body">${unsafeHTML(md(s))}</div>`,
                )}
              </div>
            `
          : nothing}
      </section>
    `;
  }

  private renderChat(): TemplateResult {
    const cs = this.chatState;
    if (!cs) return html`${nothing}`;
    const visible = cs.chatMessages.filter((m) => messageText(m).trim().length > 0);
    return html`
      <section class="ticket-panel chat">
        <h4 class="ticket-panel__title">工单对话（人机同上下文）</h4>
        <div class="chat__body">
          ${cs.chatLoading ? html`<div class="chat__loading">加载对话…</div>` : nothing}
          ${visible.map(
            (m) => html`
              <div class=${isAgentMessage(m) ? "chat__msg chat__msg--agent" : "chat__msg chat__msg--human"}>
                <div class="chat__who">${isAgentMessage(m) ? "Agent" : "我"}</div>
                <div class="chat__text markdown-body">${unsafeHTML(md(messageText(m)))}</div>
              </div>
            `,
          )}
          ${cs.chatSending
            ? html`<div class="chat__msg chat__msg--agent chat__msg--thinking">
                <div class="chat__who">Agent</div>
                <div class="chat__text markdown-body">${unsafeHTML(md(cs.chatStream || "正在思考…"))}</div>
              </div>`
            : nothing}
        </div>
        <div class="chat__input">
          <input
            class="chat__box"
            type="text"
            placeholder="问 Agent：查历史、生成维修指引、换方案再试…"
            .value=${this.chatDraft}
            @input=${(e: InputEvent) => (this.chatDraft = (e.target as HTMLInputElement).value)}
            @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.sendChat()}
          />
          <button class="btn btn--primary" ?disabled=${cs.chatSending || !this.chatDraft.trim()} @click=${() => this.sendChat()}>
            发送
          </button>
        </div>
      </section>
    `;
  }

  private renderTimeline(d: TicketDetail): TemplateResult {
    if (d.events.length === 0) return html`${nothing}`;
    return html`
      <section class="ticket-panel">
        <h4 class="ticket-panel__title">时间线</h4>
        <ul class="timeline">
          ${d.events.map((e) => {
            const text =
              e.kind === "state_change"
                ? `${e.payload?.from ?? "?"} → ${e.payload?.to ?? "?"}（${e.actorId ?? e.actorType}）`
                : e.payload?.kind === "recurrence"
                  ? `故障又触发 ${e.payload.count} 次（最近 run: ${e.payload.agentRunId}）`
                  : "系统事件";
            return html`<li><span class="timeline__time">${e.createdAt.slice(5, 16)}</span>${text}</li>`;
          })}
        </ul>
      </section>
    `;
  }

  private renderResolve(d: TicketDetail): TemplateResult {
    if (d.state === "resolved" && d.resolutionText) {
      return html`
        <section class="ticket-panel">
          <h4 class="ticket-panel__title">解决方案（已回流 Agent 知识）</h4>
          <div class="resolution-text markdown-body">${unsafeHTML(md(d.resolutionText))}</div>
        </section>
      `;
    }
    if (d.state !== "in_progress") return html`${nothing}`;
    return html`
      <section class="ticket-panel resolve">
        <h4 class="ticket-panel__title">解决并闭环</h4>
        <label class="resolve__label" for="resolution-input">解决方案（必填）</label>
        <textarea
          id="resolution-input"
          class="resolve__textarea"
          rows="4"
          placeholder="你实际怎么解决的？（例：现场更换轴承 NSK-6205，复位闸阀执行器后备用泵切换正常）"
          .value=${this.resolutionText}
          @input=${(e: InputEvent) => {
            this.resolutionText = (e.target as HTMLTextAreaElement).value;
            this.resolutionError = null;
          }}
        ></textarea>
        ${this.resolutionError ? html`<div class="resolve__error">${this.resolutionError}</div>` : nothing}
        <p class="resolve__hint">这段文字会回流为 Agent 的知识——下次同类故障，Agent 会带着你的解法先自己试。</p>
        <button class="btn btn--primary" ?disabled=${this.actionInFlight} @click=${() => this.submitResolve()}>
          标记已解决
        </button>
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "view-tickets": TicketsView;
  }
}
