import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  fetchSessionEvents: vi.fn(),
  connectSessionEvents: vi.fn((_opts: { sessionKey: string; after: number }) => () => {}),
  fetchSessionProjection: vi.fn(),
  listChatSessions: vi.fn(),
  getWorkspaceId: vi.fn(() => 'ws-1'),
  answerApproval: vi.fn(),
}));
vi.mock('../../api/assistant.js', () => hoisted);
vi.mock('../../api/client.js', async () => {
  const actual = await vi.importActual<typeof import('../../api/client.js')>('../../api/client.js');
  return { ...actual, getWorkspaceId: hoisted.getWorkspaceId };
});
vi.mock('../story/story-map-orb.js', () => ({
  MapOrb: class {
    ping(): void {}
    dispose(): void {}
  },
}));
vi.mock('../story/story-map-beams.js', () => ({
  MapBeams: class {
    schedule(): void {}
    dispose(): void {}
  },
}));

import './story-map.js';
import type { StoryMapView } from './story-map.js';

const session = {
  sessionKey: 'agent:ws-1:default/s1',
  workspaceId: 'ws-1',
  agentId: 'default',
  label: '3 号楼夜间巡检',
  kind: 'scheduled' as const,
  status: 'ended' as const,
  permissionMode: 'ask',
  createdAt: Date.now() - 60_000,
  updatedAt: Date.now(),
};

function event(seq: number, eventType: string, payloadJson: Record<string, unknown>) {
  return {
    seq,
    eventId: `e${seq}`,
    sessionId: 's',
    executionMode: 'production',
    runId: 'r',
    taskId: null,
    eventType,
    occurredAt: new Date().toISOString(),
    causeId: null,
    schemaV: 1,
    payloadDigest: 'd',
    payloadJson,
  };
}

const approvalPage = {
  events: [
    event(1, 'turn/start', { turnId: 't1' }),
    event(2, 'approval/requested', {
      turnId: 't1',
      approvalId: 'ap-real-1',
      action: 'set_device',
      title: '冷却塔 A · 调整设备属性',
      description: '设备：dev-cooling-tower-a\n内容：调整属性值',
      summary: JSON.stringify({ thingId: 'dev-cooling-tower-a', properties: { t: 26 } }),
    }),
  ],
  highWatermark: 2,
};

describe('view-story-map pending approvals', () => {
  beforeEach(() => {
    localStorage.setItem('workspace-id', 'ws-1');
    hoisted.listChatSessions.mockResolvedValue([session]);
    hoisted.fetchSessionProjection.mockResolvedValue(null);
    hoisted.fetchSessionEvents.mockResolvedValue(approvalPage);
  });

  afterEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
    Object.values(hoisted).forEach((mock) => mock.mockReset());
    hoisted.getWorkspaceId.mockReturnValue('ws-1');
  });

  it('marks a real set_device approval as danger and keeps it after a 404', async () => {
    const { ApiError } = await import('../../api/client.js');
    hoisted.answerApproval.mockRejectedValue(new ApiError(404, '审批不存在或已处理'));
    const el = document.createElement('view-story-map') as StoryMapView;
    document.body.appendChild(el);
    await vi.waitFor(() => expect(el.querySelector('approval-card')).toBeTruthy());
    const card = el.querySelector('approval-card')!;
    expect(card.getAttribute('data-danger')).toBe('true');

    (card.shadowRoot!.querySelector('.approval-deny') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(hoisted.answerApproval).toHaveBeenCalled());
    await card.updateComplete;
    expect(el.querySelector('approval-card')).not.toBeNull();
    expect(card.shadowRoot!.textContent).toContain('审批已失效，请刷新会话确认执行结果');

    (card.shadowRoot!.querySelector('.approval-close') as HTMLButtonElement).click();
    await el.updateComplete;
    expect((el as any).timeline.pendingApprovals).toEqual([]);
  });

  it('renders the full answer as Markdown', async () => {
    hoisted.fetchSessionEvents.mockResolvedValue({
      events: [
        event(1, 'turn/start', { turnId: 't-md' }),
        event(2, 'assistant/message', {
          turnId: 't-md',
          stepId: 't-md:s1',
          messageId: 'm-md',
          text: '## 结论\n\n- **A** 正常\n- B 异常',
        }),
        event(3, 'turn/end', { turnId: 't-md', outcome: 'completed' }),
      ],
      highWatermark: 3,
    });
    const el = document.createElement('view-story-map') as StoryMapView;
    document.body.appendChild(el);
    await vi.waitFor(() => expect(el.querySelector('.map-final')).toBeTruthy());
    const button = Array.from(el.querySelectorAll('.map-final button')).find((item) =>
      item.textContent?.includes('查看完整回答'),
    ) as HTMLButtonElement | undefined;
    expect(button).toBeTruthy();
    button!.click();
    await el.updateComplete;
    const answer = el.querySelector('.map-final__answer');
    expect(answer).toBeTruthy();
    expect(answer!.querySelector('h2')).toBeTruthy();
    expect(answer!.querySelector('strong')).toBeTruthy();
    expect(answer!.textContent).not.toContain('**');
  });
});
