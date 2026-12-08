import { afterEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({ fetchAssistantHud: vi.fn() }));
vi.mock('../../api/assistant.js', () => ({ fetchAssistantHud: hoisted.fetchAssistantHud }));

import './global-hud.js';
import { STATUS_LABEL, GlobalHud } from './global-hud.js';

const sessionEvent = {
  seq: 1,
  eventId: 'evt-1',
  sessionId: 'agent:ws-1/s1',
  executionMode: 'production',
  runId: null,
  taskId: null,
  eventType: 'question/asked',
  occurredAt: '2026-11-08T10:09:00Z',
  causeId: null,
  schemaV: 1,
  payloadDigest: 'digest',
  payloadJson: {},
};

const snapshot = {
  assistant: { status: 'waiting_for_user', lastOutcome: 'completed' },
  devices: { total: 12, online: 10, offline: 2 },
  alarms: { highPriority: 3 },
  pending: { questions: 1, approvals: 0 },
  activity: { activeSessions: 1 },
  schedule: {
    enabled: true,
    intervalSeconds: 300,
    prompt: '',
    nextWakeAt: '2026-11-08T10:10:00Z',
    lastWakeAt: null,
    lastOutcome: null,
  },
  recentEvents: [],
};

describe('global-hud', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    hoisted.fetchAssistantHud.mockReset();
  });

  it('renders the global status and counters', async () => {
    hoisted.fetchAssistantHud.mockResolvedValue(snapshot);
    const el = document.createElement('global-hud') as GlobalHud;
    el.workspaceId = 'ws-1';
    el.pollMs = 0;
    document.body.appendChild(el);
    await el.refresh();
    await el.updateComplete;

    const text = el.shadowRoot!.textContent!;
    expect(text).toContain('等待你');
    expect(text).toContain('12');
    expect(text).toContain('3');
    expect(text).toContain('待你');
    expect(text).toContain('下次');
    el.remove();
  });

  it('expands the detail panel', async () => {
    hoisted.fetchAssistantHud.mockResolvedValue(snapshot);
    const el = document.createElement('global-hud') as GlobalHud;
    el.workspaceId = 'ws-1';
    el.pollMs = 0;
    document.body.appendChild(el);
    await el.refresh();
    await el.updateComplete;
    (el.shadowRoot!.querySelector('.hud-card') as HTMLButtonElement).click();
    await el.updateComplete;
    expect(el.shadowRoot!.textContent).toContain('下次唤醒');
    el.remove();
  });

  async function mount(overrides: Record<string, unknown> = {}): Promise<GlobalHud> {
    hoisted.fetchAssistantHud.mockResolvedValue({ ...snapshot, ...overrides });
    const el = document.createElement('global-hud') as GlobalHud;
    el.workspaceId = 'ws-1';
    el.pollMs = 0;
    document.body.appendChild(el);
    await el.refresh();
    await el.updateComplete;
    return el;
  }

  function beacon(el: GlobalHud): HTMLElement {
    return el.shadowRoot!.querySelector('.beacon') as HTMLElement;
  }

  function pendingReadout(el: GlobalHud): HTMLElement {
    const node = Array.from(el.shadowRoot!.querySelectorAll('.readout')).find((item) =>
      item.textContent?.includes('待你'),
    );
    expect(node, 'pending readout').toBeTruthy();
    return node as HTMLElement;
  }

  it('gives the waiting beacon its own class and keeps it static', async () => {
    const waiting = await mount({
      assistant: { status: 'waiting_for_user', lastOutcome: 'completed' },
    });
    const waitingBeacon = beacon(waiting);
    expect(waitingBeacon.classList.contains('beacon--waiting')).toBe(true);
    expect(waitingBeacon.classList.contains('beacon--working')).toBe(false);

    const working = await mount({
      assistant: { status: 'working', lastOutcome: 'completed' },
    });
    const workingBeacon = beacon(working);
    expect(workingBeacon.classList.contains('beacon--working')).toBe(true);
    expect(workingBeacon.classList.contains('beacon--waiting')).toBe(false);
    expect(workingBeacon.className).not.toBe(waitingBeacon.className);

    const css = GlobalHud.styles.cssText;
    expect(css).toMatch(/\.beacon--waiting[^{]*\{[^}]*animation:\s*none/);
    expect(css).toMatch(/\.beacon--waiting[^{]*\{[^}]*var\(--warn\)/);
    expect(css).toMatch(/\.beacon--working[^{]*\{[^}]*var\(--accent\)/);
    expect(css).toMatch(/\.beacon--working::after[^{]*\{[^}]*animation:\s*hud-pulse/);
    expect(css).toMatch(
      /\.hud-rail\[data-status=["']waiting_for_user["']\]\s+\.status__value[^{]*\{[^}]*var\(--warn-text\)/,
    );

    waiting.remove();
    working.remove();
  });

  it('puts the pending count into the waiting status value', async () => {
    const el = await mount({
      assistant: { status: 'waiting_for_user', lastOutcome: 'completed' },
      pending: { questions: 1, approvals: 1 },
    });
    const value = el.shadowRoot!.querySelector('.status__value')!;
    expect(value.textContent).toContain('等待你 · 2');
    el.remove();

    const quiet = await mount({
      assistant: { status: 'waiting_for_user', lastOutcome: 'completed' },
      pending: { questions: 0, approvals: 0 },
    });
    expect(quiet.shadowRoot!.querySelector('.status__value')!.textContent).toBe('等待你');
    quiet.remove();

    const running = await mount({
      assistant: { status: 'working', lastOutcome: 'completed' },
      pending: { questions: 1, approvals: 1 },
    });
    expect(running.shadowRoot!.querySelector('.status__value')!.textContent).toBe('运行中');
    running.remove();
  });

  it('turns the pending readout into a link out of the toggle button', async () => {
    const withSession = await mount({
      assistant: { status: 'waiting_for_user', lastOutcome: 'completed' },
      pending: { questions: 1, approvals: 1 },
      recentEvents: [sessionEvent],
    });
    const link = pendingReadout(withSession);
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe(
      `#/assistant/sessions/${encodeURIComponent('agent:ws-1/s1')}`,
    );
    expect((withSession.shadowRoot!.querySelector('.hud-card') as HTMLElement).contains(link)).toBe(
      false,
    );
    withSession.remove();

    const withoutSession = await mount({
      assistant: { status: 'waiting_for_user', lastOutcome: 'completed' },
      pending: { questions: 1, approvals: 0 },
      recentEvents: [],
    });
    expect(pendingReadout(withoutSession).getAttribute('href')).toBe('#/assistant');
    withoutSession.remove();

    const unrelatedEvent = await mount({
      assistant: { status: 'waiting_for_user', lastOutcome: 'completed' },
      pending: { questions: 1, approvals: 0 },
      recentEvents: [{ ...sessionEvent, eventType: 'turn/start' }],
    });
    expect(pendingReadout(unrelatedEvent).getAttribute('href')).toBe('#/assistant');
    unrelatedEvent.remove();
  });

  it('keeps the status copy exported from global-hud.ts', async () => {
    expect(STATUS_LABEL.waiting_for_user).toBe('等待你');
    expect(STATUS_LABEL.working).toBe('运行中');

    const el = await mount({
      assistant: { status: 'waiting_for_user', lastOutcome: 'completed' },
      pending: { questions: 0, approvals: 0 },
    });
    const toggle = el.shadowRoot!.querySelector('.hud-card')!;
    expect(toggle.getAttribute('aria-label')).toBeNull();
    expect(toggle.getAttribute('aria-labelledby')).toBe('hud-status-value hud-readouts');
    expect(toggle.getAttribute('aria-controls')).toBe('hud-detail');
    expect(el.shadowRoot!.querySelector('#hud-status-value')).toBeTruthy();
    expect(el.shadowRoot!.querySelector('#hud-readouts')).toBeTruthy();
    el.remove();
  });
});
