/**
 * 告警级别标签统一（I6）。
 *
 * 锁的是：alert 页的级别筛选 chip 与表格徽标都消费 shared/format 的
 * `levelLabel`，不在视图里维护第二套「错误 / 严重」映射。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getAlarmsMock = vi.hoisted(() => vi.fn());
const getStatisticsMock = vi.hoisted(() => vi.fn());

vi.mock('../../api/alarms.js', () => ({
  alarmApi: {
    getAlarms: getAlarmsMock,
    getStatistics: getStatisticsMock,
    acknowledgeAlarm: vi.fn(),
    resolveAlarm: vi.fn(),
  },
}));
vi.mock('../components/toast.js', () => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

import './alarms.js';
import type { AlarmsView } from './alarms.js';
import { levelLabel } from '../shared/format.js';

const mounted: AlarmsView[] = [];

async function mount(): Promise<AlarmsView> {
  const el = document.createElement('view-alarms') as AlarmsView;
  document.body.appendChild(el);
  mounted.push(el);
  await el.updateComplete;
  await el.loadData();
  await el.updateComplete;
  return el;
}

beforeEach(() => {
  vi.clearAllMocks();
  getStatisticsMock.mockResolvedValue({
    result: { totalCount: 1, activeCount: 1, acknowledgedCount: 0, resolvedCount: 0 },
  });
  getAlarmsMock.mockResolvedValue({
    result: {
      data: [
        {
          id: 'a1',
          thingId: 'thing-1',
          deviceName: '一号泵',
          alarmLevel: 'Error',
          message: '出口压力超过上限',
          alarmTime: '2026-12-08T04:06:23Z',
          createdAt: '2026-12-08T04:06:23Z',
          status: 'active',
        },
      ],
      pagination: { page: 1, pageSize: 20, totalPages: 1, totalCount: 1 },
    },
  });
});

afterEach(() => {
  while (mounted.length) mounted.pop()?.remove();
});

describe('告警级别标签统一（I6）', () => {
  it('级别 chip 与表格徽标都走共享 levelLabel（Error → 严重，不出现「错误」）', async () => {
    const el = await mount();

    const chips = [...el.querySelectorAll<HTMLButtonElement>('.level-chip2')].map((b) =>
      b.textContent?.trim(),
    );
    expect(chips).toContain(levelLabel('Error'));
    expect(chips).not.toContain('错误');

    const badge = el.querySelector('tbody .status-badge__label');
    expect(badge?.textContent?.trim()).toBe(levelLabel('Error'));
    expect(badge?.textContent?.trim()).toBe('严重');
  });
});
