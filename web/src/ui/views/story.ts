/**
 * AI 工作纪实 — 给领导/普通用户看的 harness 过程页。
 *
 * 左栏把 session_events 翻译成业务叙事（看了哪些设备、发现了什么、怎么处置、
 * 结论是什么），右栏用卡牌堆展示涉及设备、现场画面和 AI 大脑今日/本周功绩。
 *
 * 工程师视图（原始工具/思考流）仍然在 AI 助手里，这里只做“看得懂”的投影。
 */

import { LitElement, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import {
  connectSessionEvents,
  fetchSessionEvents,
  fetchSessionProjection,
  listChatSessions,
  type SessionEvent,
  type SessionSummary,
} from '../../api/assistant.js';
import {
  SESSION_KIND_LABEL,
  formatSessionTime,
  pickDefaultSession,
} from '../story/story-session.js';
import { getWorkspaceId } from '../../api/client.js';
import { brainEventApi, type BrainEvent, type BrainEventsSummary } from '../../api/brain-events.js';
import { TimelineModel } from '../chat/timeline-model.js';
import { isDangerousApproval } from '../chat/approval-copy.js';
import { StoryScrollFollow } from './story-scroll.js';
import { md } from '../shared/markdown.js';
import {
  buildStory,
  EMPTY_STORY,
  failureCopy,
  formatStoryClock,
  STORY_ORIGIN_LABEL,
  type StorySection,
  type StoryStep,
  type StoryView as StoryProjection,
} from '../story/story-model.js';
import {
  computeAchievements,
  EMPTY_ACHIEVEMENTS,
  type AchievementStats,
} from '../story/story-achievements.js';
import '../story/achievements-panel.js';
import '../chat/task-plan-panel.js';
import '../chat/approval-card.js';
import '../chat/question-card.js';
import '../tool-views/skill-view.js';
import '../story/device-deck.js';
import '../story/vision-deck.js';
import '../story/evidence-image.js';
import '../../styles/views/story.css';

const MAX_HISTORY_STEPS = 1200;
const MAX_HISTORY_SECTIONS = 80;
const MAX_TIMELINE_BLOCKS = 2400;

const STORY_SESSION_KEY = 'tinyiothub_story_last_session';
const STORY_SESSION_MANUAL = 'tinyiothub_story_session_manual';

const GENERIC_TITLES = new Set(['巡检', '对话', '事件处置', '本班', '日常巡检']);

const KIND_LABEL = SESSION_KIND_LABEL;

const SECTION_STATUS: Record<string, string> = {
  running: '进行中',
  done: '已完成',
  failed: '执行失败',
  cancelled: '已取消',
  partial: '部分完成',
};

const STEP_STATUS: Record<StoryStep['status'], string> = {
  running: '进行中',
  done: '完成',
  failed: '失败',
};

const STEP_ICON: Record<StoryStep['tone'], ReturnType<typeof html>> = {
  read: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>`,
  write: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
  alarm: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`,
  plan: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>`,
  ask: html`<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 1 1 5.8 1c0 2-3 2-3 4"/><path d="M12 17h.01"/></svg>`,
  analysis: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h4l3 8 4-16 3 8h4"/></svg>`,
  skill: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 22 12 12 22 2 12Z"/></svg>`,
  think: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2Z"/></svg>`,
};

const ASSISTANT_STATUS: Record<string, string> = {
  idle: '待命',
  working: '正在工作',
  waiting_for_user: '等你确认',
  paused: '已暂停',
  error: '异常',
};

function clampText(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}


@customElement('view-story')
export class StoryView extends LitElement {
  createRenderRoot() {
    return this;
  }

  @state() private sessions: SessionSummary[] = [];
  @state() private sessionKey = '';
  @state() private story: StoryProjection = EMPTY_STORY;
  @state() private loading = true;
  @state() private error = '';
  @state() private achievements: AchievementStats = EMPTY_ACHIEVEMENTS;
  @state() private achievementsLoading = false;
  @state() private historyBefore: number | null = null;
  @state() private historyHasMore = false;
  @state() private loadingOlder = false;

  private timeline = new TimelineModel();
  private closeEvents: (() => void) | null = null;
  private refreshTimer: number | null = null;
  private loadSeq = 0;
  private brainEvents: BrainEvent[] = [];
  private brainSummary: BrainEventsSummary | null = null;
  private manualSelection = false;
  private historyLocked = false;
  private historyLimitReached = false;
  @state() private stickToLatest = true;
  @state() private unseenEvents = 0;
  private scrollFollow = new StoryScrollFollow(true);
  private historyEpoch = 0;
  private pinPending = false;
  private suppressScroll = false;
  private pinning = false;
  private processOpen = new Map<string, boolean>();
  private feedObserver: ResizeObserver | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    void this.bootstrap();
  }

  disconnectedCallback(): void {
    this.closeEvents?.();
    this.closeEvents = null;
    if (this.refreshTimer !== null) window.clearInterval(this.refreshTimer);
    this.refreshTimer = null;
    this.feedObserver?.disconnect();
    this.feedObserver = null;
    super.disconnectedCallback();
  }

  protected firstUpdated(): void {
    const feed = this.querySelector('.story-feed');
    if (!feed || typeof ResizeObserver === 'undefined') return;
    this.feedObserver = new ResizeObserver(() => {
      if (this.stickToLatest && !this.loadingOlder && !this.suppressScroll) {
        this.pinFeedToBottom();
      }
    });
    this.feedObserver.observe(feed);
  }

  private get workspaceId(): string {
    return getWorkspaceId() ?? '';
  }

  private async bootstrap(): Promise<void> {
    if (!this.workspaceId) {
      this.error = '缺少工作区上下文，请先登录并选择工作区。';
      this.loading = false;
      return;
    }
    try {
      const sessions = await listChatSessions();
      this.sessions = sessions;
      const stored = localStorage.getItem(STORY_SESSION_KEY);
      const manual = localStorage.getItem(STORY_SESSION_MANUAL) === '1';
      const storedSession = manual && stored
        ? sessions.find((item) => item.sessionKey === stored)
        : undefined;
      if (storedSession) this.manualSelection = true;
      const selected = storedSession ?? pickDefaultSession(sessions);
      if (selected) await this.selectSession(selected.sessionKey);
      else this.loading = false;
    } catch (error) {
      this.error = (error as Error).message || '加载工作记录失败';
      this.loading = false;
    }
    void this.loadDashboard();
    this.refreshTimer = window.setInterval(() => {
      void this.loadDashboard();
    }, 60_000);
  }

  private async loadDashboard(): Promise<void> {
    this.achievementsLoading = true;
    try {
      const [summary, events, sessions] = await Promise.all([
        brainEventApi.summary().catch(() => null),
        this.loadBrainEvents(),
        listChatSessions().catch(() => null),
      ]);
      this.brainSummary = summary;
      this.brainEvents = events;
      if (sessions) {
        const previous = this.sessions;
        this.sessions = sessions;
        const preferred = pickDefaultSession(sessions);
        const current = previous.find((session) => session.sessionKey === this.sessionKey);
        const waiting =
          this.timeline.pendingQuestion !== null ||
          this.timeline.pendingApprovals.length > 0 ||
          this.story.sections.some((section) => section.status === 'running');
        if (
          !this.manualSelection &&
          !waiting &&
          preferred &&
          preferred.sessionKey !== this.sessionKey &&
          current?.status !== 'active'
        ) {
          void this.selectSession(preferred.sessionKey);
        }
      }
      this.recomputeAchievements();
    } finally {
      this.achievementsLoading = false;
    }
  }

  private async loadBrainEvents(): Promise<BrainEvent[]> {
    const all: BrainEvent[] = [];
    const seen = new Set<string>();
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    let before: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      let batch: BrainEvent[];
      try {
        batch = await brainEventApi.list('all', before, 100);
      } catch {
        break;
      }
      if (batch.length === 0) break;
      for (const event of batch) {
        if (seen.has(event.id)) continue;
        seen.add(event.id);
        all.push(event);
      }
      const last = batch[batch.length - 1];
      if (!last) break;
      if (new Date(last.createdAt).getTime() < monthStart) break;
      if (before === last.createdAt) break;
      before = last.createdAt;
    }
    return all;
  }

  private async selectSession(key: string): Promise<void> {
    this.closeEvents?.();
    this.closeEvents = null;
    const seq = ++this.loadSeq;
    this.sessionKey = key;
    if (this.manualSelection) {
      localStorage.setItem(STORY_SESSION_KEY, key);
      localStorage.setItem(STORY_SESSION_MANUAL, '1');
    }
    this.loading = true;
    this.error = '';
    this.timeline.reset();
    this.story = EMPTY_STORY;
    this.historyEpoch += 1;
    this.processOpen.clear();
    this.scrollFollow.reset(true);
    this.historyBefore = null;
    this.historyHasMore = false;
    this.loadingOlder = false;
    this.historyLocked = false;
    this.historyLimitReached = false;
    this.stickToLatest = true;
    this.unseenEvents = 0;
    this.pinPending = true;
    try {
      const [page, projection] = await Promise.all([
        fetchSessionEvents(key, 0, 200, { turns: 2 }),
        fetchSessionProjection(key).catch(() => null),
      ]);
      if (seq !== this.loadSeq) return;
      this.timeline.ingest(page);
      if (projection?.turn?.agenda?.length) {
        this.timeline.agenda = projection.turn.agenda;
      }
      if (projection?.highWatermark && projection.highWatermark > page.highWatermark) {
        const missing = await fetchSessionEvents(key, page.highWatermark, 200);
        if (seq !== this.loadSeq) return;
        this.timeline.ingest(missing);
      }
      this.historyBefore = page.nextBefore ?? null;
      this.historyHasMore = Boolean(page.hasMore && this.historyBefore !== null);
      if (projection?.turn?.todos) {
        this.timeline.todos = projection.turn.todos;
      }
      this.rebuild();
      this.capHistory();
      this.loading = false;
      this.connect(key, this.timeline.highWatermark);
      await this.updateComplete;
      this.pinToLatest();
    } catch (error) {
      if (seq !== this.loadSeq) return;
      this.error = (error as Error).message || '加载会话过程失败';
      this.loading = false;
      this.pinPending = false;
      this.suppressScroll = false;
    }
    this.recomputeAchievements();
  }

  /** 左栏向上滚动时加载更早的轮次；保持阅读锚点不跳。 */
  private async loadOlder(): Promise<void> {
    if (
      this.loading ||
      this.loadingOlder ||
      !this.historyHasMore ||
      this.historyBefore === null ||
      !this.sessionKey
    ) {
      return;
    }
    const key = this.sessionKey;
    const before = this.historyBefore;
    const epoch = this.historyEpoch;
    this.scrollFollow.setFollowing(false);
    this.stickToLatest = false;
    const feed = this.feedScroller();
    const previousHeight = feed?.scrollHeight ?? 0;
    const previousTop = feed?.scrollTop ?? 0;
    const previousBlocks = this.timeline.blocks.length;
    this.loadingOlder = true;
    try {
      const page = await fetchSessionEvents(key, 0, 200, { turns: 1, before });
      if (key !== this.sessionKey || epoch !== this.historyEpoch) return;
      this.timeline.ingest(page);
      if (this.timeline.blocks.length === previousBlocks) {
        this.historyHasMore = false;
      }
      const nextBefore = page.nextBefore ?? null;
      this.historyBefore = nextBefore;
      this.historyHasMore = Boolean(page.hasMore && nextBefore !== null);
      if (nextBefore === before) this.historyHasMore = false;
      this.rebuild();
      this.capHistory();
      await this.updateComplete;
      if (feed && feed.isConnected) {
        feed.scrollTop = previousTop + feed.scrollHeight - previousHeight;
      }
    } catch (error) {
      if (key === this.sessionKey) {
        this.error = (error as Error).message || '加载更早记录失败';
      }
    } finally {
      if (key === this.sessionKey && epoch === this.historyEpoch) this.loadingOlder = false;
    }
  }

  /** 桌面左栏自己滚，窄屏时整个 story-body 滚；两种情况都要能触发历史加载。 */
  private feedScroller(): HTMLElement | null {
    const main = this.querySelector('.story-main') as HTMLElement | null;
    if (main && main.scrollHeight > main.clientHeight + 1) return main;
    return this.querySelector('.story-body') as HTMLElement | null;
  }

  private jumpToLatest(): void {
    this.scrollFollow.setFollowing(true);
    this.stickToLatest = true;
    this.unseenEvents = 0;
    this.pinToLatest();
  }

  private onFeedPointerDown(event: PointerEvent): void {
    const feed = this.feedScroller();
    if (!feed) return;
    const rect = feed.getBoundingClientRect();
    if (event.clientX >= rect.right - 18) {
      this.scrollFollow.setFollowing(false);
      this.stickToLatest = false;
    }
  }

  private onFeedWheel(event: WheelEvent): void {
    if (event.deltaY < 0) {
      this.scrollFollow.wheelUp();
      this.stickToLatest = false;
    }
  }

  private onFeedScroll(): void {
    if (this.suppressScroll || this.pinPending) return;
    const feed = this.feedScroller();
    if (!feed) return;
    const top = feed.scrollTop;
    const following = this.scrollFollow.sample(top, feed.scrollHeight - feed.clientHeight);
    this.stickToLatest = following;
    if (following) this.unseenEvents = 0;
    // 一次上滑只放一轮：先离开顶部再回来，才允许继续自动加载。
    if (feed.scrollTop > 140) {
      this.historyLocked = false;
      return;
    }
    if (feed.scrollTop > 72 || this.historyLocked) return;
    if (this.historyHasMore && !this.loadingOlder) {
      this.historyLocked = true;
      void this.loadOlder();
    }
  }

  private loadOlderFromButton(): void {
    this.historyLocked = true;
    void this.loadOlder();
  }

  private connect(key: string, after: number): void {
    this.closeEvents = connectSessionEvents({
      sessionKey: key,
      after,
      onEvent: (event) => {
        if (this.sessionKey !== key) return;
        if (event.eventType === 'turn/start' && this.stickToLatest) {
          this.startStreamingTurn(key, event);
          return;
        }
        try {
          this.timeline.ingestEvent(event);
          this.rebuild();
          if (!this.stickToLatest) this.unseenEvents += 1;
        } catch (error) {
          console.error('story event ingest failed', error);
          this.error = '这条工作记录暂时无法展示，请切换记录或打开工程师视图。';
        }
      },
      onLive: (frame) => {
        if (this.sessionKey !== key) return;
        try {
          this.timeline.applyLive(frame);
          this.rebuild();
        } catch (error) {
          console.error('story live frame failed', error);
        }
      },
      onError: (error) => {
        if (this.sessionKey !== key) return;
        this.error = error.message;
      },
    });
  }

  /**
   * 新一轮开始：立即把左栏切成这一轮并开始吃 SSE，保证思考、正文、
   * 工具调用能实时流出来；旧轮次不再堆在这里，向上滚动再一轮一轮取。
   */
  private startStreamingTurn(key: string, trigger: SessionEvent): void {
    if (key !== this.sessionKey) return;
    const turnId =
      typeof trigger.payloadJson?.turnId === 'string' ? trigger.payloadJson.turnId : '';
    const alreadyLoaded =
      turnId.length > 0 &&
      this.timeline.blocks.some((block) => block.kind === 'turn' && block.id === turnId);
    if (alreadyLoaded) {
      this.timeline.ingestEvent(trigger);
      this.rebuild();
      return;
    }
    this.historyEpoch += 1;
    // The reset shortens the feed and browsers clamp scrollTop to 0. Lock the
    // history trigger until the new turn is actually rendered and pinned;
    // otherwise that clamp is mistaken for a user request to load older turns.
    this.pinPending = true;
    this.suppressScroll = true;
    this.historyLocked = true;
    this.timeline.reset();
    this.timeline.ingestEvent(trigger);
    this.historyBefore = trigger.seq > 0 ? trigger.seq : null;
    this.historyHasMore = this.historyBefore !== null;
    this.loadingOlder = false;
    this.historyLimitReached = false;
    this.scrollFollow.reset(true);
    this.stickToLatest = true;
    this.unseenEvents = 0;
    this.rebuild();
    void this.updateComplete.then(() => {
      if (key === this.sessionKey && this.stickToLatest) this.pinToLatest();
    });
  }

  private capHistory(): void {
    const steps = this.story.sections.reduce((total, section) => total + section.steps.length, 0);
    if (steps >= MAX_HISTORY_STEPS || this.story.sections.length >= MAX_HISTORY_SECTIONS) {
      this.historyHasMore = false;
      this.historyLimitReached = true;
    }
  }

  private rebuild(): void {
    if (this.stickToLatest) this.timeline.trimToRecent(MAX_TIMELINE_BLOCKS);
    try {
      this.story = buildStory(
        this.timeline.blocks,
        this.timeline.todos,
        this.timeline.pendingQuestion,
      );
      this.recomputeAchievements();
    } catch (error) {
      console.error('story rebuild failed', error);
      this.error = '这一轮记录暂时无法展示，请切换记录或打开工程师视图。';
    }
  }

  private recomputeAchievements(): void {
    const latest =
      this.story.sections.find((section) => section.id === this.story.latestSectionId) ??
      this.story.sections[this.story.sections.length - 1];
    const latestMs = latest ? new Date(latest.startedAt).getTime() : Number.NaN;
    this.achievements = computeAchievements({
      story: this.story,
      events: this.brainEvents,
      summary: this.brainSummary,
      storyAt: Number.isFinite(latestMs) ? latestMs : this.currentSession()?.updatedAt,
    });
  }

  private currentSession(): SessionSummary | undefined {
    return this.sessions.find((session) => session.sessionKey === this.sessionKey);
  }

  private sessionOptionLabel(session: SessionSummary): string {
    const time = formatSessionTime(session.updatedAt);
    return session.label
      ? `${session.label} · ${time}`
      : `${KIND_LABEL[session.kind] ?? '会话'} · ${time}`;
  }

  private originLabel(): string {
    const origin = this.story.origin;
    if (origin) return STORY_ORIGIN_LABEL[origin] ?? origin;
    // Trigger rows can sit just before the turn window. Fall back to the
    // session kind instead of mislabeling an event wake as a manual run.
    switch (this.currentSession()?.kind) {
      case 'scheduled':
        return '定时巡检';
      case 'event':
        return '事件触发';
      case 'chat':
        return '手动发起';
      default:
        return '事件触发';
    }
  }

  private headline(): string {
    const findings = this.story.latestFindings;
    if (findings.length === 1) {
      const finding = findings[0];
      return clampText(
        finding.label.includes(finding.deviceName)
          ? finding.label
          : `${finding.deviceName}：${finding.label}`,
        34,
      );
    }
    if (findings.length > 1) {
      return `发现 ${findings.length} 项异常，优先处理 ${findings[0].deviceName}`;
    }
    const latest = this.story.sections[this.story.sections.length - 1];
    if (latest?.status === 'failed') return '本轮工作未完成';
    if (latest?.status === 'partial') return '本轮工作部分完成';
    const stats = this.story.latestStats;
    if (stats.actions > 0) return `已完成 ${stats.actions} 项设备处置`;
    if (stats.devices > 0) return `${stats.devices} 台设备检查完成，未见异常`;
    const session = this.currentSession();
    const label = session?.label?.trim();
    if (label && !GENERIC_TITLES.has(label)) return label;
    const prompt = this.story.prompts[this.story.prompts.length - 1]?.text;
    if (prompt) return clampText(prompt, 30);
    return '本班工作记录';
  }

  private isWorking(): boolean {
    if (this.timeline.pendingQuestion || this.timeline.pendingApprovals.length > 0) {
      return false;
    }
    if (
      this.story.running !== undefined ||
      this.story.sections.some((section) => section.status === 'running')
    ) {
      return true;
    }
    return false;
  }

  private statusText(): string {
    if (this.isWorking()) return ASSISTANT_STATUS.working;
    if (this.timeline.pendingQuestion || this.timeline.pendingApprovals.length > 0) {
      return ASSISTANT_STATUS.waiting_for_user;
    }
    return ASSISTANT_STATUS.idle;
  }

  private pendingCount(): number {
    return (this.timeline.pendingQuestion ? 1 : 0) + this.timeline.pendingApprovals.length;
  }

  private openEngineer(event: Event): void {
    event.preventDefault();
    if (!this.sessionKey) return;
    window.history.pushState(
      {},
      '',
      `/chat#/assistant/sessions/${encodeURIComponent(this.sessionKey)}`,
    );
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  /** Pin after a load or while new content is appended. */
  private pinFeedToBottom(): void {
    if (!this.scrollFollow.active || this.pinning) return;
    this.pinning = true;
    this.scrollFollow.beginProgrammatic();
    const pin = () => {
      if (!this.scrollFollow.active) {
        this.pinning = false;
        return;
      }
      const feed = this.feedScroller();
      if (feed) feed.scrollTop = feed.scrollHeight;
    };
    pin();
    requestAnimationFrame(() => {
      pin();
      const feed = this.feedScroller();
      this.scrollFollow.endProgrammatic(feed?.scrollTop ?? 0);
      this.pinning = false;
    });
  }

  /** One-shot initial pin: ignore the scroll events our own scroll causes. */
  private pinToLatest(): void {
    this.pinning = false;
    this.suppressScroll = true;
    this.scrollFollow.setFollowing(true);
    this.scrollFollow.beginProgrammatic();
    const pin = () => {
      const feed = this.feedScroller();
      if (feed) feed.scrollTop = feed.scrollHeight;
    };
    pin();
    requestAnimationFrame(() => {
      pin();
      requestAnimationFrame(() => {
        pin();
        const feed = this.feedScroller();
        this.scrollFollow.endProgrammatic(feed?.scrollTop ?? 0);
        this.suppressScroll = false;
        this.pinPending = false;
      });
    });
  }

  protected updated(): void {
    if (!this.stickToLatest || this.loadingOlder || this.suppressScroll) return;
    this.pinFeedToBottom();
  }

  protected render() {
    try {
      return this.renderShell();
    } catch (error) {
      console.error('story render failed', error);
      return html`<div class="story-shell">
        <div class="story-error">页面暂时无法渲染。请刷新页面或切换到其他记录。</div>
      </div>`;
    }
  }

  private renderShell() {
    const session = this.currentSession();
    return html`
      <div class="story-shell">
        <header class="story-topbar">
          <div class="story-topbar__identity">
            <span class="story-topbar__mark" aria-hidden="true">脑</span>
            <div>
              <div class="story-topbar__title">AI 工作纪实</div>
              <div class="story-topbar__sub">看得懂的业务视角</div>
            </div>
          </div>
          <span class="story-topbar__spacer"></span>
          <details class="story-switcher">
            <summary class="story-switcher__button" aria-label="切换工作记录">
              <span class="story-switcher__label">切换记录</span>
              <span class="story-switcher__value">${session?.label || '当前记录'}</span>
              <span class="story-switcher__chevron" aria-hidden="true">⌄</span>
            </summary>
            <div class="story-switcher__menu" role="listbox" aria-label="工作记录">
              ${this.sessions.slice(0, 20).map(
                (item) => html`<button
                  class="story-switcher__item"
                  role="option"
                  aria-selected=${item.sessionKey === this.sessionKey}
                  @click=${(event: Event) => {
                    event.preventDefault();
                    this.manualSelection = true;
                    void this.selectSession(item.sessionKey);
                    (event.currentTarget as HTMLElement)
                      .closest('details')
                      ?.removeAttribute('open');
                  }}
                >
                  <span class="story-switcher__item-label">${item.label || this.sessionOptionLabel(item)}</span>
                  <span class="story-switcher__item-time">${formatSessionTime(item.updatedAt)}</span>
                </button>`,
              )}
              ${
                session === undefined && this.sessionKey
                  ? html`<button class="story-switcher__item" role="option" aria-selected="true">
                      当前记录
                    </button>`
                  : nothing
              }
            </div>
          </details>
          <button class="story-topbar__link" @click=${(event: Event) => this.openEngineer(event)}>
            工程师视图 →
          </button>
        </header>

        <div
          class="story-body"
          @scroll=${() => this.onFeedScroll()}
          @wheel=${(event: WheelEvent) => this.onFeedWheel(event)}
          @pointerdown=${(event: PointerEvent) => this.onFeedPointerDown(event)}
        >
          <div class="story-work">
          <div class="story-head">
            ${this.renderAgenda()}
            ${this.renderHero()}
            ${this.renderFailureNotice()}
          </div>
          <main class="story-main" @scroll=${() => this.onFeedScroll()}>
            <div class="story-feed">
              ${this.renderHistory()}
              ${this.renderPrompt()}
              ${
                this.loading && this.story.sections.length === 0
                  ? this.renderSkeleton()
                  : this.story.sections.length === 0
                    ? this.renderEmpty()
                    : this.story.sections
                        .slice(-MAX_HISTORY_SECTIONS)
                        .map((section, index) => this.renderSection(section, index))
              }
              ${this.renderLive()}
              ${this.error ? html`<div class="story-error">${this.error}</div>` : nothing}
            </div>
          </main>
          ${this.renderWaitingDock()}
          ${
            this.story.plans.length > 0
              ? html`<div class="story-task-dock">
                  <task-plan-panel
                    .todos=${this.story.plans}
                    ?running=${this.isWorking()}
                    ?startCollapsed=${true}
                  ></task-plan-panel>
                </div>`
              : nothing
          }
          ${
            !this.stickToLatest
              ? html`<button class="story-jump" @click=${() => this.jumpToLatest()}>
                  <span class="story-jump__dot" aria-hidden="true"></span>
                  ${this.unseenEvents > 0 ? `${this.unseenEvents} 条新动态` : '回到最新'}
                  <span class="story-jump__arrow" aria-hidden="true">↓</span>
                </button>`
              : nothing
          }
          </div>
          <aside class="story-rail" aria-label="工作成果">
            <story-achievements
              .stats=${this.achievements}
              ?loading=${this.achievementsLoading}
            ></story-achievements>
            <story-device-deck
              .devices=${this.story.latestDevices}
              ?working=${this.isWorking()}
            ></story-device-deck>
            <story-vision-deck
              .visions=${this.story.latestVision}
              .workspaceId=${this.workspaceId}
              ?working=${this.isWorking()}
            ></story-vision-deck>
          </aside>
        </div>
      </div>
    `;
  }

  private renderHistory() {
    if (this.loading && this.story.sections.length === 0) return nothing;
    if (!this.historyHasMore && this.story.sections.length <= 2) return nothing;
    return html`
      <div class="story-history">
        ${
          this.loadingOlder
            ? html`<span class="story-history__loading">
                <span class="story-history__spinner" aria-hidden="true"></span>
                正在加载更早记录…
              </span>`
            : this.historyHasMore
              ? html`<button class="story-history__button" @click=${() => this.loadOlderFromButton()}>
                    ↑ 加载更早记录
                  </button>
                  <span class="story-history__hint">向上滚动自动加载 · 每次 1 轮</span>`
              : html`<span class="story-history__end">${this.historyLimitReached ? '已加载最近记录，更多请打开工程师视图' : '已到最早记录'}</span>`
        }
      </div>
    `;
  }

  private renderHero() {
    const stats = this.story.latestStats;
    const needs = this.pendingCount();
    return html`
      <section class="story-hero" aria-label="最近一轮概览">
        <div class="story-hero__eyebrow">
          <span
            class="story-hero__dot ${this.isWorking() ? 'is-live' : ''}"
            aria-hidden="true"
          ></span>
          最近一轮 · ${this.originLabel()}
          <span class="story-hero__loaded">已载入 ${this.story.sections.length} 轮</span>
          <span class="story-hero__status">当前${this.statusText()}</span>
        </div>
        <h1 class="story-hero__title">${this.headline()}</h1>
        <p class="story-hero__lead">
          ${this.originLabel() === '手动发起' ? '最近一轮工作' : `由${this.originLabel()}发起的最近一轮`}，
          ${stats.devices > 0 ? `查看了 ${stats.devices} 台设备` : '还没有查看具体设备'}${
            stats.actions > 0 ? `，执行了 ${stats.actions} 次设备处置` : ''
          }。
        </p>
        <div class="story-hero__stats">
          <div class="story-hero__stat"><strong>${stats.devices}</strong><span>台设备</span></div>
          <div class="story-hero__stat"><strong>${stats.vision}</strong><span>张画面</span></div>
          <div class="story-hero__stat ${stats.findings > 0 ? 'is-alert' : ''}">
            <strong>${stats.findings}</strong><span>项发现</span>
          </div>
          <div class="story-hero__stat"><strong>${stats.actions}</strong><span>次处置</span></div>
          ${
            needs > 0
              ? html`<a class="story-hero__needs" href="/chat">${needs} 件等你确认</a>`
              : nothing
          }
        </div>
      </section>
    `;
  }

  private renderAgenda() {
    const agenda = this.timeline.agenda;
    if (agenda.length === 0) return nothing;
    return html`<div class="story-agenda" aria-label="本轮技能">
      <span class="story-agenda__label">本轮技能</span>
      ${agenda.map(
        (item) => html`<span class="story-agenda__item" data-status=${item.status}>
          <span class="story-agenda__dot" aria-hidden="true"></span>${item.label}
        </span>`,
      )}
    </div>`;
  }

  private renderWaitingDock() {
    if (!this.timeline.pendingQuestion && this.timeline.pendingApprovals.length === 0) {
      return nothing;
    }
    return html`<div class="story-waiting-dock">${this.renderWaiting()}</div>`;
  }

  private renderWaiting() {
    const approvals = this.timeline.pendingApprovals;
    if (approvals.length > 0) {
      return html`<div class="story-waiting story-waiting--approval" role="status">
        <div class="story-waiting__head">
          <span class="story-waiting__mark" aria-hidden="true">!</span>
          <div>
            <strong>等待你批准</strong>
            <p>可以直接在这里处理，批准后 AI 会继续执行。</p>
          </div>
        </div>
        <div class="story-waiting__approvals">
          ${repeat(
            approvals,
            (approval) => approval.approvalId,
            (approval) => html`<approval-card
              .sessionKey=${this.sessionKey}
              .pending=${approval}
              data-danger=${isDangerousApproval(approval) ? 'true' : 'false'}
              @answered=${(event: CustomEvent<string>) => this.onApprovalAnswered(event)}
            ></approval-card>`,
          )}
        </div>
        <button class="story-waiting__action" @click=${(event: Event) => this.openEngineer(event)}>
          查看完整上下文
        </button>
      </div>`;
    }
    const question = this.timeline.pendingQuestion;
    if (!question) return nothing;
    return html`<div class="story-waiting story-waiting--question" role="status">
      <question-card
        .sessionKey=${this.sessionKey}
        .pending=${question}
        @answered=${() => this.onQuestionAnswered()}
      ></question-card>
      <button class="story-waiting__action" @click=${(event: Event) => this.openEngineer(event)}>
        查看完整上下文
      </button>
    </div>`;
  }

  private onQuestionAnswered(): void {
    this.timeline.pendingQuestion = null;
    this.rebuild();
    void this.refreshAfterApproval();
  }

  private onApprovalAnswered(event: CustomEvent<string>): void {
    this.timeline.pendingApprovals = this.timeline.pendingApprovals.filter(
      (approval) => approval.approvalId !== event.detail,
    );
    this.rebuild();
    void this.refreshAfterApproval();
  }

  private async refreshAfterApproval(): Promise<void> {
    const key = this.sessionKey;
    if (!key) return;
    try {
      const page = await fetchSessionEvents(key, this.timeline.highWatermark, 200);
      if (key !== this.sessionKey) return;
      this.timeline.ingest(page);
      this.rebuild();
    } catch {
      // SSE will deliver the approval/resolved and turn continuation.
    }
  }

  private renderFailureNotice() {
    const latest = this.story.sections[this.story.sections.length - 1];
    if (!latest || (latest.status !== 'failed' && latest.status !== 'cancelled')) {
      return nothing;
    }
    const copy = failureCopy(latest.error ?? latest.lastRetryError ?? '');
    const title = latest.status === 'failed' ? '本轮没有完成' : '本轮已取消';
    const retry = latest.retries > 0 ? ` 已重试 ${latest.retries} 次。` : '';
    return html`<div class="story-failure" role="alert">
      <span class="story-failure__mark" aria-hidden="true">!</span>
      <div class="story-failure__body">
        <strong>${title}</strong>
        <p>${copy.detail}${retry}</p>
      </div>
    </div>`;
  }

  private renderPrompt() {
    const prompt = this.story.prompts[this.story.prompts.length - 1];
    if (!prompt) return nothing;
    return html`
      <div class="story-prompt">
        <span class="story-prompt__who">你</span>
        <div class="story-prompt__body">
          <p>${prompt.text}</p>
          <time>${formatStoryClock(prompt.at)}</time>
        </div>
      </div>
    `;
  }

  private renderSection(section: StorySection, index: number) {
    const isLast = index === this.story.sections.length - 1;
    const isLatest = section.id === this.story.latestSectionId;
    const origin = section.origin
      ? (STORY_ORIGIN_LABEL[section.origin] ?? section.origin)
      : this.originLabel();
    return html`
      <article
        class="story-chapter story-chapter--${section.status} ${
          isLatest ? 'story-chapter--latest' : ''
        }"
      >
        <div class="story-chapter__rail" aria-hidden="true">
          <span class="story-chapter__dot"></span>
        </div>
        <header class="story-chapter__head">
          <time class="story-chapter__time">${formatStoryClock(section.startedAt)}</time>
          <span class="story-chapter__origin">${origin}</span>
          ${
            isLatest
              ? html`<span class="story-chapter__latest">${isLast ? '本轮' : '最近动作'}</span>`
              : nothing
          }
          <span class="story-chapter__status"
            >${SECTION_STATUS[section.status] ?? section.status}</span
          >
          ${
            section.findingCount > 0
              ? html`<span class="story-chapter__findings">发现 ${section.findingCount} 项</span>`
              : nothing
          }
        </header>
        ${
          section.opening
            ? html`<div class="story-conclusion story-opening">
                <div class="story-conclusion__head">
                  <span class="story-conclusion__avatar" aria-hidden="true">脑</span>
                  本轮开场
                </div>
                <div class="story-conclusion__body">${unsafeHTML(md(section.opening))}</div>
              </div>`
            : nothing
        }
        ${this.renderProcess(section, isLast)}
        ${
          section.conclusion
            ? html`<div class="story-conclusion">
                <div class="story-conclusion__head">
                  <span class="story-conclusion__avatar" aria-hidden="true">脑</span>
                  AI 的结论
                </div>
                <div class="story-conclusion__body">${unsafeHTML(md(section.conclusion))}</div>
              </div>`
            : nothing
        }
      </article>
    `;
  }

  private processCategory(step: StoryStep): { key: string; label: string; mark: string } {
    switch (step.tone) {
      case 'plan':
        return { key: 'plan', label: '计划', mark: '☷' };
      case 'write':
        return { key: 'write', label: '处置', mark: '✎' };
      case 'read':
        return { key: 'read', label: '读取', mark: '◉' };
      case 'alarm':
        return { key: 'alarm', label: '告警', mark: '!' };
      case 'ask':
        return { key: 'ask', label: '确认', mark: '?' };
      case 'skill':
        return { key: 'skill', label: '技能', mark: '◇' };
      case 'analysis':
      case 'think':
        return { key: 'analysis', label: '分析', mark: '∿' };
      default:
        return { key: 'other', label: '过程', mark: '·' };
    }
  }

  private renderProcess(section: StorySection, latest: boolean) {
    if (section.steps.length === 0) return nothing;
    const counts = new Map<string, { label: string; mark: string; count: number }>();
    for (const step of section.steps) {
      const category = this.processCategory(step);
      const existing = counts.get(category.key);
      if (existing) existing.count += 1;
      else counts.set(category.key, { label: category.label, mark: category.mark, count: 1 });
    }
    const summary = [...counts.values()]
      .map((item) => `${item.label} ${item.count}`)
      .join(' · ');
    const open = this.processOpen.get(section.id) ?? latest;
    return html`<details
      class="story-process"
      ?open=${open}
      @toggle=${(event: Event) => {
        if (!event.isTrusted) return;
        const details = event.currentTarget as HTMLDetailsElement;
        this.processOpen.set(section.id, details.open);
      }}
    >
      <summary class="story-process__head">
        <span class="story-process__mark" aria-hidden="true">☷</span>
        <span class="story-process__label">过程</span>
        <span class="story-process__count">${section.steps.length} 步</span>
        <span class="story-process__summary">${summary}</span>
        <span class="story-process__chevron" aria-hidden="true">⌄</span>
      </summary>
      <div class="story-process__body">
        ${section.steps.map((step) => this.renderStep(step))}
      </div>
    </details>`;
  }

  private renderStep(step: StoryStep) {
    const stepVisions = step.visionIds
      .map((evidenceId) => this.story.vision.find((vision) => vision.evidenceId === evidenceId))
      .filter((vision): vision is NonNullable<typeof vision> => Boolean(vision));
    return html`
      <details class="story-step story-step--${step.tone} story-step--${step.status}">
        <summary class="story-step__line">
          <span class="story-step__mark" aria-hidden="true">
            <span class="story-step__icon">${STEP_ICON[step.tone]}</span>
          </span>
          <span class="story-step__type">${this.processCategory(step).label}</span>
          <span class="story-step__title">
            <span class="story-step__title-closed">${step.title}</span>
            <span class="story-step__title-open">${step.title} · 详情</span>
          </span>
          ${
            step.detail
              ? html`<span class="story-step__brief">${clampText(step.detail, 72)}</span>`
              : nothing
          }
          ${step.finding ? html`<span class="story-step__finding">${step.finding}</span>` : nothing}
          <time class="story-step__time">${formatStoryClock(step.at)}</time>
          <span class="story-step__chevron" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>
          </span>
        </summary>
        <div class="story-step__expand">
          ${step.detail ? html`<p class="story-step__detail">${step.detail}</p>` : nothing}
          ${
            stepVisions.length > 0
              ? html`<div class="story-step__images">
                  ${stepVisions.slice(0, 3).map(
                    (vision) => html`<figure class="story-step__image">
                      <evidence-image
                        .evidenceId=${vision.evidenceId}
                        .workspaceId=${this.workspaceId}
                        .alt=${`${vision.deviceName} ${vision.caption}`}
                      ></evidence-image>
                      <figcaption>${vision.caption}</figcaption>
                    </figure>`,
                  )}
                </div>`
              : nothing
          }
          ${
            step.skill
              ? html`<skill-view
                  .name=${step.skill.name}
                  .title=${step.skill.title}
                  .description=${step.skill.description}
                ></skill-view>`
              : nothing
          }
          ${
            step.metrics && step.metrics.length > 0
              ? html`<dl class="story-step__metrics">
                  ${step.metrics.map(
                    (metric) => html`<div class="story-step__metric">
                      <dt>${metric.name}</dt>
                      <dd>${metric.value}</dd>
                    </div>`,
                  )}
                </dl>`
              : nothing
          }
          ${
            step.rawResult
              ? html`<div class="story-step__raw">
                  <div class="story-step__raw-head">工具返回结果</div>
                  <pre>${step.rawResult}</pre>
                </div>`
              : nothing
          }
          ${
            step.details && step.details.length > 0
              ? html`<dl class="story-step__details">
                  ${step.details.map(
                    (detail) => html`<div class="story-step__detail-row">
                      <dt>${detail.label}</dt>
                      <dd>${detail.value}</dd>
                    </div>`,
                  )}
                </dl>`
              : nothing
          }
          ${
            step.planDiff && step.planDiff.items.length > 0
              ? html`<div class="story-plan-diff">
                  <div class="story-plan-diff__head">计划变更</div>
                  <ul class="story-plan-diff__list">
                    ${step.planDiff.items.map(
                      (item) => html`<li class="story-plan-diff__item" data-change=${item.change}>
                        <span class="story-plan-diff__mark">${
                          item.change === 'added' ? '+' : item.change === 'removed' ? '−' : '~'
                        }</span>
                        <span class="story-plan-diff__content">${item.content}</span>
                        <span class="story-plan-diff__status">${
                          item.change === 'removed'
                            ? '已移除'
                            : item.previousStatus
                              ? `${item.previousStatus} → ${item.status}`
                              : item.status
                        }</span>
                      </li>`,
                    )}
                  </ul>
                </div>`
              : nothing
          }
          <div class="story-step__meta">
            <time>${formatStoryClock(step.at)}</time>
            <span>${STEP_STATUS[step.status]}</span>
            ${step.tool ? html`<span class="story-step__tool">${step.tool}</span>` : nothing}
            ${
              step.visionIds.length > 0
                ? html`<span>${step.visionIds.length} 张现场画面</span>`
                : nothing
            }
          </div>
        </div>
      </details>
    `;
  }

  private renderLive() {
    const running = this.story.running;
    if (!running) return nothing;
    return html`<div class="story-live">
      <span class="story-live__dot" aria-hidden="true"></span>
      <span>正在${running.title}</span>
    </div>`;
  }

  private renderEmpty() {
    return html`<div class="story-empty">
      <div class="story-empty__title">这班岗还没有记录</div>
      <p>AI 还没有开始工作，或这次会话没有留下可展示的过程。</p>
      <a class="story-empty__link" href="/chat">去 AI 助手发起一次工作</a>
    </div>`;
  }

  private renderSkeleton() {
    return html`<div class="story-skeleton" aria-label="正在读取工作记录">
      ${[0, 1, 2].map(
        () =>
          html`<div class="story-skeleton__row">
            <span class="story-skeleton__mark"></span>
            <span class="story-skeleton__line"></span>
          </div>`,
      )}
    </div>`;
  }


}

declare global {
  interface HTMLElementTagNameMap {
    'view-story': StoryView;
  }
}
