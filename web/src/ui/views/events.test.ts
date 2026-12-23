/**
 * events 视图状态与格式化测试（Task 3.1）。
 *
 * 锁的是：级别列显示中文标签（不显示数字）、时间列走 formatDateTime（不出现 ISO 的 T）。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const getEventsMock = vi.hoisted(() => vi.fn());

vi.mock('../../api/events.js', () => ({
  eventApi: { getEvents: getEventsMock, getEvent: vi.fn() },
}));

import { i18n } from '../../i18n/index.js';
import { formatDateTime } from '../shared/format.js';
import './events.js';
import type { EventsView } from './events.js';

const mounted: EventsView[] = [];

const mkEvent = (id: string, level: unknown) => ({
  id,
  thingId: 'thing-0001',
  eventType: 'alarm',
  level,
  title: '压力越限',
  message: '出口压力超过上限',
  createdAt: '2026-12-08T04:06:23Z',
  status: 'active',
});

const mkPage = (data: unknown[]) => ({
  result: {
    data,
    pagination: { page: 1, pageSize: 20, totalPages: 1, totalCount: data.length },
  },
});

async function createView(): Promise<EventsView> {
  const el = document.createElement('view-events') as EventsView;
  document.body.appendChild(el);
  mounted.push(el);
  await el.updateComplete;
  await el.loadData();
  await el.updateComplete;
  getEventsMock.mockClear();
  return el;
}

beforeAll(async () => {
  await i18n.setLocale('zh-CN');
});

beforeEach(() => {
  vi.clearAllMocks();
  getEventsMock.mockResolvedValue(mkPage([mkEvent('e1', 'warning')]));
});

afterEach(() => {
  while (mounted.length) mounted.pop()?.remove();
});

describe('events 级别与时间列（Task 3.1）', () => {
  it('级别列显示中文标签，不显示数字 2', async () => {
    getEventsMock.mockResolvedValue(mkPage([mkEvent('e1', 2)]));
    const el = await createView();

    const levelCell = el.querySelector('tbody tr td')!;
    expect(levelCell.textContent).not.toContain('2');
    expect(levelCell.textContent).toContain('信息');
  });

  it('字符串级别同样走中文标签', async () => {
    getEventsMock.mockResolvedValue(mkPage([mkEvent('e1', 'critical')]));
    const el = await createView();

    const levelCell = el.querySelector('tbody tr td')!;
    expect(levelCell.textContent).toContain('严重');
  });

  it('时间列使用 formatDateTime（不出现 ISO 的 T）', async () => {
    const el = await createView();

    const timeCell = el.querySelector('tbody tr td.cell-muted')!;
    expect(timeCell.textContent).not.toContain('T');
    expect(timeCell.textContent?.trim()).toBe(formatDateTime('2026-12-08T04:06:23Z'));
  });
});

describe('events 表格语义（Task 4.4）', () => {
  it('每个 th 都有 scope="col"，表格有 caption.sr-only', async () => {
    const el = await createView();

    const table = el.querySelector('table')!;
    expect(table).toBeTruthy();
    const caption = table.querySelector('caption');
    expect(caption?.classList.contains('sr-only')).toBe(true);
    expect(caption?.textContent?.trim()).toBeTruthy();

    const headers = [...table.querySelectorAll('th')];
    expect(headers.length).toBeGreaterThan(0);
    for (const th of headers) expect(th.getAttribute('scope')).toBe('col');
  });

  it('级别状态点 aria-hidden="true"，旁边有可见文字', async () => {
    const el = await createView();

    const dot = el.querySelector('tbody .status-dot')!;
    expect(dot.getAttribute('aria-hidden')).toBe('true');
    expect(dot.parentElement?.textContent?.trim()).toBe('警告');
  });
});
