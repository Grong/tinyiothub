import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  fetchSessionEvents: vi.fn(),
  connectSessionEvents: vi.fn((_opts: { sessionKey: string; after: number }) => () => {}),
  fetchSessionProjection: vi.fn(),
  listChatSessions: vi.fn().mockResolvedValue([]),
  updateSessionPermission: vi.fn(),
  getWorkspacePermissionPolicy: vi.fn(),
  updateWorkspacePermissionPolicy: vi.fn(),
  fetchAssistantHud: vi.fn(),
  getWorkspaceId: vi.fn(() => 'ws-1'),
  loadChatHistory: vi.fn(),
  sendChatMessage: vi.fn(),
  answerApproval: vi.fn(),
}));
vi.mock('../../api/assistant.js', () => hoisted);
vi.mock('../../api/client.js', async () => {
  const actual = await vi.importActual<typeof import('../../api/client.js')>('../../api/client.js');
  return { ...actual, getWorkspaceId: hoisted.getWorkspaceId };
});
vi.mock('../controllers/chat.js', async () => {
  const actual = await vi.importActual<typeof import('../controllers/chat.js')>(
    '../controllers/chat.js',
  );
  return {
    ...actual,
    loadChatHistory: hoisted.loadChatHistory,
    sendChatMessage: hoisted.sendChatMessage,
  };
});

import './chat.js';
import type { ChatView } from './chat.js';

const turnStarted = {
  seq: 1,
  eventId: 'e1',
  sessionId: 's',
  executionMode: 'production',
  runId: 'r',
  taskId: null,
  eventType: 'turn/start',
  occurredAt: '',
  causeId: null,
  schemaV: 1,
  payloadDigest: 'd',
  payloadJson: { turnId: 't1' },
};

/** Real `approval/requested`: no viewKey and no danger field. */
const setDeviceApproval = {
  seq: 2,
  eventId: 'e2',
  sessionId: 's',
  executionMode: 'production',
  runId: 'r',
  taskId: null,
  eventType: 'approval/requested',
  occurredAt: '',
  causeId: null,
  schemaV: 1,
  payloadDigest: 'd',
  payloadJson: {
    turnId: 't1',
    approvalId: 'ap-real-1',
    action: 'set_device',
    title: '冷却塔 A · 调整设备属性',
    description: '设备：dev-cooling-tower-a\n内容：调整属性值',
    summary: JSON.stringify({
      thingId: 'dev-cooling-tower-a',
      properties: { targetTemperature: 26 },
    }),
  },
};

describe('view-chat codex layout', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
    Object.values(hoisted).forEach((mock) => mock.mockReset());
    hoisted.listChatSessions.mockResolvedValue([]);
    hoisted.connectSessionEvents.mockReturnValue(() => {});
    hoisted.getWorkspaceId.mockReturnValue('ws-1');
    hoisted.getWorkspacePermissionPolicy.mockResolvedValue(null);
    hoisted.updateWorkspacePermissionPolicy.mockResolvedValue(null);
    hoisted.fetchSessionProjection.mockResolvedValue({
      turn: { turnId: 't1', phase: 'executing', agenda: [], todos: [], lastSeq: 1 },
      highWatermark: 1,
    });
  });

  beforeEach(() => {
    localStorage.setItem('workspace-id', 'ws-1');
    hoisted.listChatSessions.mockResolvedValue([]);
    hoisted.connectSessionEvents.mockReturnValue(() => {});
    hoisted.getWorkspaceId.mockReturnValue('ws-1');
    hoisted.getWorkspacePermissionPolicy.mockResolvedValue(null);
    hoisted.updateWorkspacePermissionPolicy.mockResolvedValue(null);
    hoisted.fetchSessionProjection.mockResolvedValue({
      turn: { turnId: 't1', phase: 'executing', agenda: [], todos: [], lastSeq: 1 },
      highWatermark: 1,
    });
    hoisted.loadChatHistory.mockResolvedValue(undefined);
    hoisted.fetchAssistantHud.mockResolvedValue({
      assistant: { status: 'idle', lastOutcome: null },
      devices: { total: 0, online: 0, offline: 0 },
      alarms: { highPriority: 0 },
      pending: { questions: 0, approvals: 0 },
      activity: { activeSessions: 0 },
      schedule: { enabled: true, intervalSeconds: 300, prompt: '', nextWakeAt: null, lastWakeAt: null, lastOutcome: null },
      recentEvents: [],
    });
  });

  it('loads a session timeline and renders blocks', async () => {
    hoisted.fetchSessionEvents.mockResolvedValue({
      events: [
        turnStarted,
        {
          seq: 2,
          eventId: 'e2',
          sessionId: 's',
          executionMode: 'production',
          runId: 'r',
          taskId: null,
          eventType: 'user/message',
          occurredAt: '',
          causeId: null,
          schemaV: 1,
          payloadDigest: 'd',
          payloadJson: { messageId: 'm1', text: '看看 3 号楼' },
        },
      ],
      highWatermark: 2,
    });
    hoisted.fetchSessionProjection.mockResolvedValue({
      turn: { turnId: 't1', phase: 'executing', agenda: [], todos: [], lastSeq: 1 },
      highWatermark: 1,
    });
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await el.updateComplete;
    await vi.waitFor(() => expect(el.textContent).toContain('看看 3 号楼'));
    expect(el.querySelector('session-drawer')).toBeTruthy();
    expect(el.querySelector('global-hud')).toBeTruthy();
  });

  it('requires a second approve click for a real danger approval event', async () => {
    hoisted.answerApproval.mockResolvedValue(undefined);
    hoisted.fetchSessionEvents.mockResolvedValue({
      events: [turnStarted, setDeviceApproval],
      highWatermark: 2,
    });
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() => expect(el.querySelector('approval-card')).toBeTruthy());
    const card = el.querySelector('approval-card')!;
    expect(card.getAttribute('data-danger')).toBe('true');
    (card.shadowRoot!.querySelector('.approval-approve') as HTMLButtonElement).click();
    await card.updateComplete;
    expect(hoisted.answerApproval).not.toHaveBeenCalled();
    (card.shadowRoot!.querySelector('.approval-approve') as HTMLButtonElement).click();
    await vi.waitFor(() =>
      expect(hoisted.answerApproval).toHaveBeenCalledWith(
        expect.any(String),
        'ap-real-1',
        'approved',
      ),
    );
  });

  it('keeps a stale approval card until the user closes it', async () => {
    const { ApiError } = await import('../../api/client.js');
    hoisted.answerApproval.mockRejectedValue(new ApiError(404, '审批不存在或已处理'));
    hoisted.fetchSessionEvents.mockResolvedValue({
      events: [turnStarted, setDeviceApproval],
      highWatermark: 2,
    });
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() => expect(el.querySelector('approval-card')).toBeTruthy());
    const card = el.querySelector('approval-card')!;
    (card.shadowRoot!.querySelector('.approval-deny') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(hoisted.answerApproval).toHaveBeenCalled());
    await card.updateComplete;
    expect(el.querySelector('approval-card')).not.toBeNull();
    expect(card.shadowRoot!.textContent).toContain('审批已失效，请刷新会话确认执行结果');
    (card.shadowRoot!.querySelector('.approval-close') as HTMLButtonElement).click();
    await el.updateComplete;
    expect((el as any).timeline.pendingApprovals).toEqual([]);
  });

  it('loads only the latest twenty turns before tailing new events', async () => {
    hoisted.fetchSessionEvents.mockResolvedValue({
      events: [turnStarted],
      highWatermark: 1,
      hasMore: true,
      nextBefore: 1,
    });
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() => expect(hoisted.connectSessionEvents).toHaveBeenCalled());

    expect(hoisted.fetchSessionEvents).toHaveBeenCalledTimes(1);
    const [sessionKey, after, limit, query] = hoisted.fetchSessionEvents.mock.calls[0];
    expect(sessionKey).toMatch(/^agent:ws-1:default\//);
    expect([after, limit, query]).toEqual([0, 200, { turns: 20 }]);
    expect(hoisted.connectSessionEvents.mock.calls[0][0].after).toBe(1);
  });

  it('loads older turns at the top and preserves the reading anchor', async () => {
    const latestTurn = { ...turnStarted, seq: 10, eventId: 'e10', runId: 'r10', payloadJson: { turnId: 't10' } };
    const olderTurn = { ...turnStarted, seq: 1, eventId: 'e1-old', runId: 'r1', payloadJson: { turnId: 't1' } };
    hoisted.fetchSessionEvents
      .mockResolvedValueOnce({ events: [latestTurn], highWatermark: 10, hasMore: true, nextBefore: 10 })
      .mockResolvedValueOnce({ events: [olderTurn], highWatermark: 10, hasMore: false, nextBefore: null });
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() => expect(hoisted.connectSessionEvents).toHaveBeenCalled());

    const thread = el.querySelector('.assistant-thread') as HTMLElement;
    let scrollTop = 0;
    Object.defineProperty(thread, 'clientHeight', { configurable: true, value: 400 });
    Object.defineProperty(thread, 'scrollHeight', {
      configurable: true,
      get: () => ((el as any).timeline.blocks.some((block: any) => block.id === 't1') ? 1400 : 1000),
    });
    Object.defineProperty(thread, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value; },
    });
    thread.dispatchEvent(new Event('scroll'));

    await vi.waitFor(() => expect(hoisted.fetchSessionEvents).toHaveBeenCalledTimes(2));
    const [, after, limit, query] = hoisted.fetchSessionEvents.mock.calls[1];
    expect([after, limit, query]).toEqual([0, 200, { turns: 20, before: 10 }]);
    await vi.waitFor(() => expect(thread.scrollTop).toBe(400));
    expect((el as any).timeline.blocks.filter((block: any) => block.kind === 'turn')).toHaveLength(2);
  });

  it('does not reload a just-answered question before its terminal event', async () => {
    hoisted.fetchSessionEvents.mockResolvedValue({
      events: [
        turnStarted,
        {
          ...turnStarted,
          seq: 2,
          eventId: 'question-1',
          eventType: 'question/asked',
          payloadJson: { questionId: 'q1', questions: [] },
        },
      ],
      highWatermark: 2,
    });
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() => expect((el as any).timeline.pendingQuestion?.questionId).toBe('q1'));

    (el as any).answerPending();
    await el.updateComplete;

    expect((el as any).timeline.pendingQuestion).toBeNull();
    expect(hoisted.fetchSessionEvents).toHaveBeenCalledTimes(1);
  });

  it('connects session events and reconnects on session switch', async () => {
    hoisted.fetchSessionEvents.mockResolvedValue({ events: [turnStarted], highWatermark: 1 });
    const closeFirst = vi.fn();
    hoisted.connectSessionEvents.mockReturnValueOnce(closeFirst);
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await el.updateComplete;
    await vi.waitFor(() => expect(hoisted.connectSessionEvents).toHaveBeenCalled());

    const first = hoisted.connectSessionEvents.mock.calls[0][0];
    expect(first.sessionKey).toMatch(/^agent:ws-1:default\//);
    expect(first.after).toBe(1);

    el.querySelector('session-drawer')!.dispatchEvent(
      new CustomEvent('session-select', {
        detail: 'agent:ws-1:default/next',
        bubbles: true,
        composed: true,
      }),
    );
    await vi.waitFor(() => expect(hoisted.connectSessionEvents).toHaveBeenCalledTimes(2));

    expect(closeFirst).toHaveBeenCalledTimes(1);
    const second = hoisted.connectSessionEvents.mock.calls[1][0];
    expect(second.sessionKey).toBe('agent:ws-1:default/next');
    expect(second.after).toBe(1);
  });

  it('renders a2ui surfaces pushed through the chat state', async () => {
    hoisted.fetchSessionEvents.mockResolvedValue({ events: [turnStarted], highWatermark: 1 });
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await el.updateComplete;
    await vi.waitFor(() => expect((el as any).loading).toBe(false));
    await vi.waitFor(() => expect((el as any).chatState?.onA2ui).toBeTruthy());

    (el as any).chatState.onA2ui(
      [
        '{"createSurface":{"id":"surf-1","surfaceKind":"inline"}}',
        '{"updateComponents":{"surfaceId":"surf-1","components":[{"id":"t1","componentKind":"Text","text":"A2UI 你好"}]}}',
      ].join('\n'),
    );
    await el.updateComplete;

    expect(el.querySelector('.a2ui-surface--inline')).toBeTruthy();
    expect(el.textContent).toContain('A2UI 你好');
  });

  it('opens the session named by a deep link instead of the stored session', async () => {
    localStorage.setItem('tinyiothub_chat_last_session', 'agent:ws-1:default/stored');
    hoisted.fetchSessionEvents.mockResolvedValue({ events: [], highWatermark: 0 });
    const el = document.createElement('view-chat') as ChatView;
    el.initialSessionKey = 'agent:ws-1:default/linked';
    document.body.appendChild(el);
    await vi.waitFor(() => expect(hoisted.connectSessionEvents).toHaveBeenCalled());
    expect(hoisted.connectSessionEvents.mock.calls[0][0].sessionKey).toBe(
      'agent:ws-1:default/linked',
    );
    expect(localStorage.getItem('tinyiothub_chat_last_session')).toBe(
      'agent:ws-1:default/linked',
    );
  });

  it('changes the session permission mode', async () => {
    localStorage.setItem('tinyiothub_chat_last_session', 'agent:ws-1:default/s1');
    hoisted.listChatSessions.mockResolvedValue([
      { sessionKey: 'agent:ws-1:default/s1', kind: 'chat', status: 'active', label: '新会话', permissionMode: 'ask', updatedAt: 1 },
    ]);
    hoisted.updateSessionPermission.mockResolvedValue(undefined);
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() =>
      expect(el.querySelector('.permission-mode button[data-mode="ask"]')).toBeTruthy(),
    );
    const readOnly = el.querySelector('.permission-mode button[data-mode="read_only"]') as HTMLButtonElement;
    readOnly.click();
    await el.updateComplete;
    expect(hoisted.updateSessionPermission).toHaveBeenCalledWith('agent:ws-1:default/s1', 'read_only');
  });

  it('ignores a stale permission rollback after switching sessions', async () => {
    localStorage.setItem('tinyiothub_chat_last_session', 'agent:ws-1:default/a');
    hoisted.listChatSessions.mockResolvedValue([
      { sessionKey: 'agent:ws-1:default/a', kind: 'chat', status: 'active', label: 'A', permissionMode: 'ask', updatedAt: 1 },
      { sessionKey: 'agent:ws-1:default/b', kind: 'chat', status: 'active', label: 'B', permissionMode: 'full_access', updatedAt: 2 },
    ]);
    hoisted.fetchSessionEvents.mockResolvedValue({ events: [], highWatermark: 0 });
    let rejectPut!: (error: Error) => void;
    hoisted.updateSessionPermission.mockReturnValue(
      new Promise<void>((_resolve, reject) => {
        rejectPut = reject;
      }),
    );
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() =>
      expect(
        el.querySelector('.permission-mode button[data-mode="ask"]')?.getAttribute('aria-pressed'),
      ).toBe('true'),
    );

    const readOnly = el.querySelector('.permission-mode button[data-mode="read_only"]') as HTMLButtonElement;
    readOnly.click();
    await el.updateComplete;
    expect(hoisted.updateSessionPermission).toHaveBeenCalledWith('agent:ws-1:default/a', 'read_only');

    el.querySelector('session-drawer')!.dispatchEvent(
      new CustomEvent('session-select', {
        detail: 'agent:ws-1:default/b',
        bubbles: true,
        composed: true,
      }),
    );
    await vi.waitFor(() =>
      expect(
        el.querySelector('.permission-mode button[data-mode="full_access"]')?.getAttribute('aria-pressed'),
      ).toBe('true'),
    );

    rejectPut(new Error('保存权限模式失败'));
    await Promise.resolve();
    await el.updateComplete;

    expect(
      el.querySelector('.permission-mode button[data-mode="full_access"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(el.querySelector('.timeline-notice')).toBeNull();
  });

  it('shows the Night Shift empty state and composer controls for a fresh session', async () => {
    hoisted.fetchSessionEvents.mockResolvedValue({ events: [], highWatermark: 0 });
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() => expect(el.querySelector('.assistant-empty')).toBeTruthy());
    expect(el.textContent).toContain('告诉我这班岗要看什么');
    expect(el.querySelectorAll('.empty-chip')).toHaveLength(4);
    expect(el.querySelectorAll('.permission-mode button')).toHaveLength(3);
    expect(el.querySelector('.composer-send')).toBeTruthy();
  });

  it('offers a direct entry into another live session', async () => {
    hoisted.fetchSessionEvents.mockResolvedValue({ events: [], highWatermark: 0 });
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() => expect(el.querySelector('session-drawer')).toBeTruthy());
    el.querySelector('session-drawer')!.dispatchEvent(
      new CustomEvent('sessions-updated', {
        detail: {
          active: 1,
          sessions: [
            {
              sessionKey: 'agent:ws-1:default/live',
              kind: 'scheduled',
              status: 'active',
              label: '巡检 · 当前',
              updatedAt: 2,
            },
          ],
        },
        bubbles: true,
        composed: true,
      }),
    );
    await el.updateComplete;
    const live = el.querySelector('.assistant-live') as HTMLButtonElement;
    expect(live).toBeTruthy();
    expect(live.textContent).toContain('正在运行');
    live.click();
    await vi.waitFor(() =>
      expect(hoisted.connectSessionEvents.mock.calls.some((call) => call[0].sessionKey === 'agent:ws-1:default/live')).toBe(true),
    );
  });

  it('hydrates a2ui history even when session events exist', async () => {
    hoisted.fetchSessionEvents.mockResolvedValue({ events: [turnStarted], highWatermark: 1 });
    const historyA2ui = [
      '{"createSurface":{"id":"hist-1","surfaceKind":"inline"}}',
      '{"updateComponents":{"surfaceId":"hist-1","components":[{"id":"t1","componentKind":"Text","text":"历史 A2UI"}]}}',
    ].join('\n');
    hoisted.loadChatHistory.mockImplementation(async (state: unknown) => {
      (state as { chatMessages: Array<Record<string, unknown>> }).chatMessages = [
        {
          role: 'assistant',
          content: [{ type: 'text', text: '历史消息' }],
          a2ui: historyA2ui,
        },
      ];
    });

    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await el.updateComplete;
    await vi.waitFor(() => expect(el.textContent).toContain('历史 A2UI'));

    expect(hoisted.loadChatHistory).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.timeline')).toBeTruthy();
  });

  it('offers a jump-to-latest pill once the thread is scrolled up', async () => {
    hoisted.fetchSessionEvents.mockResolvedValue({ events: [turnStarted], highWatermark: 1 });
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() => expect(el.querySelector('.assistant-thread')).toBeTruthy());
    expect(el.querySelector('.thread-jump')).toBeNull();

    const thread = el.querySelector('.assistant-thread') as HTMLElement;
    let scrollTop = 100;
    Object.defineProperty(thread, 'clientHeight', { configurable: true, value: 400 });
    Object.defineProperty(thread, 'scrollHeight', { configurable: true, value: 1400 });
    Object.defineProperty(thread, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    thread.dispatchEvent(new Event('scroll'));
    await el.updateComplete;

    const jump = el.querySelector('.thread-jump') as HTMLButtonElement;
    expect(jump).toBeTruthy();
    expect(jump.textContent).toContain('跳到最新');
    jump.click();
    await el.updateComplete;

    expect(thread.scrollTop).toBe(thread.scrollHeight);
    expect((el as any).stickToBottom).toBe(true);
  });

  it('confirms full access before changing the session permission', async () => {
    localStorage.setItem('tinyiothub_chat_last_session', 'agent:ws-1:default/s1');
    hoisted.listChatSessions.mockResolvedValue([
      {
        sessionKey: 'agent:ws-1:default/s1',
        kind: 'chat',
        status: 'active',
        label: '新会话',
        permissionMode: 'ask',
        updatedAt: 1,
      },
    ]);
    hoisted.fetchSessionEvents.mockResolvedValue({ events: [], highWatermark: 0 });
    hoisted.getWorkspacePermissionPolicy.mockResolvedValue({
      permissionMode: 'ask',
      allowedActions: [],
      deniedActions: [],
      maxActionsPerRun: 10,
      maxActionsPerHour: 100,
    });
    hoisted.updateSessionPermission.mockResolvedValue(undefined);
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() =>
      expect(el.querySelector('.permission-mode button[data-mode="ask"]')).toBeTruthy(),
    );

    (
      el.querySelector('.permission-mode button[data-mode="full_access"]') as HTMLButtonElement
    ).click();
    await el.updateComplete;
    expect(hoisted.updateSessionPermission).not.toHaveBeenCalled();
    expect(hoisted.updateWorkspacePermissionPolicy).not.toHaveBeenCalled();
    expect(el.textContent).toContain('再点一次开启完全访问');
    expect(el.textContent).toContain(
      '完全访问会关闭本会话的逐次审批；如需对整个工作区生效，请点『同时设为工作区默认』',
    );

    (
      el.querySelector('.permission-mode button[data-mode="full_access"]') as HTMLButtonElement
    ).click();
    await vi.waitFor(() =>
      expect(hoisted.updateSessionPermission).toHaveBeenCalledWith(
        'agent:ws-1:default/s1',
        'full_access',
      ),
    );
    expect(hoisted.updateWorkspacePermissionPolicy).not.toHaveBeenCalled();
    await el.updateComplete;
    expect(el.textContent).toContain('完全访问已开启：本会话的设备动作不再逐次审批');
  });

  it('updates the workspace default only on an explicit request', async () => {
    localStorage.setItem('tinyiothub_chat_last_session', 'agent:ws-1:default/s1');
    hoisted.listChatSessions.mockResolvedValue([
      {
        sessionKey: 'agent:ws-1:default/s1',
        kind: 'chat',
        status: 'active',
        label: '新会话',
        permissionMode: 'full_access',
        updatedAt: 1,
      },
    ]);
    hoisted.fetchSessionEvents.mockResolvedValue({ events: [], highWatermark: 0 });
    hoisted.getWorkspacePermissionPolicy.mockResolvedValue({
      permissionMode: 'ask',
      allowedActions: [],
      deniedActions: [],
      maxActionsPerRun: 10,
      maxActionsPerHour: 100,
    });
    hoisted.updateWorkspacePermissionPolicy.mockResolvedValue(null);
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() => expect(el.querySelector('.permission-banner__default')).toBeTruthy());
    expect(el.querySelector('.permission-banner__default')!.textContent).toContain(
      '同时设为工作区默认（新会话与自动任务）',
    );

    (el.querySelector('.permission-banner__default') as HTMLButtonElement).click();
    await vi.waitFor(() =>
      expect(hoisted.updateWorkspacePermissionPolicy).toHaveBeenCalledWith(
        'ws-1',
        expect.objectContaining({ permissionMode: 'full_access' }),
      ),
    );
  });

  it('keeps an explicit session permission mode over the workspace policy', async () => {
    localStorage.setItem('tinyiothub_chat_last_session', 'agent:ws-1:default/s1');
    hoisted.listChatSessions.mockResolvedValue([
      {
        sessionKey: 'agent:ws-1:default/s1',
        kind: 'chat',
        status: 'active',
        label: '只读会话',
        permissionMode: 'read_only',
        updatedAt: 1,
      },
    ]);
    hoisted.fetchSessionEvents.mockResolvedValue({ events: [], highWatermark: 0 });
    hoisted.getWorkspacePermissionPolicy.mockResolvedValue({
      permissionMode: 'full_access',
      allowedActions: [],
      deniedActions: [],
      maxActionsPerRun: 10,
      maxActionsPerHour: 100,
    });
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() =>
      expect(
        el
          .querySelector('.permission-mode button[data-mode="read_only"]')
          ?.getAttribute('aria-pressed'),
      ).toBe('true'),
    );
    await vi.waitFor(() => expect(hoisted.getWorkspacePermissionPolicy).toHaveBeenCalled());

    expect((el as any).permissionMode).toBe('read_only');
    expect(hoisted.updateSessionPermission).not.toHaveBeenCalled();
  });

  it('refuses an unknown a2ui action with a system notice instead of a chat message', async () => {
    hoisted.fetchSessionEvents.mockResolvedValue({ events: [turnStarted], highWatermark: 1 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const el = document.createElement('view-chat') as ChatView;
    document.body.appendChild(el);
    await vi.waitFor(() => expect((el as any).loading).toBe(false));

    (el as any).handleA2uiAction('anythingElse', { label: '紧急停机' });
    await el.updateComplete;
    expect(hoisted.sendChatMessage).not.toHaveBeenCalled();
    expect(el.textContent).toContain('此操作暂不支持（anythingElse）');
    expect(el.textContent).not.toContain('[操作]');
    expect(el.textContent).not.toContain('紧急停机');
    expect(el.querySelector('.a2ui-confirm')).toBeNull();

    (el as any).handleA2uiAction('setActiveFloor', { floorId: 'f2' });
    await el.updateComplete;
    expect(el.textContent).toContain('此操作暂不支持（setActiveFloor）');

    (el as any).handleA2uiAction('viewDevice', { thingId: 'x' });
    expect(window.location.pathname).toBe('/things/x');
    (el as any).handleA2uiAction('selectDevice', { thingId: 'y' });
    expect(window.location.pathname).toBe('/things/y');
    expect(hoisted.sendChatMessage).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
