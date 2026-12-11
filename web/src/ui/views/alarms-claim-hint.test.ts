/**
 * 告警列表的认领/超时提示（③ 认领 + 处理时限）。
 *
 * 锁的是：人工认领、AI 已确认未认领、超时升级三种状态在列表里
 * 都能一眼看出来，而不是只剩一个 "已确认" 徽标。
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

const mounted: AlarmsView[] = [];

const base = (id: string) => ({
  id,
  thingId: 'thing-0001abcdef',
  deviceName: '一号循环泵',
  alarmType: 'threshold',
  alarmLevel: 'Warning',
  message: '出口压力超过上限',
  alarmTime: '2026-12-08T04:06:23Z',
  isAcknowledged: true,
  isResolved: false,
  createdAt: '2026-12-08T04:06:23Z',
});

const mkPage = (data: unknown[]) => ({
  result: {
    data,
    pagination: { page: 1, pageSize: 20, totalPages: 1, totalCount: data.length },
  },
});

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
    result: { totalCount: 0, activeCount: 0, acknowledgedCount: 0, resolvedCount: 0 },
  });
});

afterEach(() => {
  while (mounted.length) mounted.pop()?.remove();
});

describe('告警列表的认领提示', () => {
  it('人工认领显示认领人', async () => {
    getAlarmsMock.mockResolvedValue(
      mkPage([{ ...base('a1'), status: 'acknowledged', assigneeId: 'user-42' }]),
    );
    const el = await mount();
    expect(el.textContent).toContain('认领：user-42');
  });

  it('AI 已确认但无人认领时提示待认领', async () => {
    getAlarmsMock.mockResolvedValue(
      mkPage([{ ...base('a1'), status: 'acknowledged', acknowledgedActor: 'agent:main' }]),
    );
    const el = await mount();
    expect(el.textContent).toContain('AI 已确认，待认领');
  });

  it('超时升级优先于其它提示', async () => {
    getAlarmsMock.mockResolvedValue(
      mkPage([
        {
          ...base('a1'),
          status: 'acknowledged',
          assigneeId: 'user-42',
          escalatedAt: '2026-12-08T05:00:00Z',
        },
      ]),
    );
    const el = await mount();
    expect(el.textContent).toContain('超时已升级');
    expect(el.textContent).toContain('认领：user-42');
  });
});
