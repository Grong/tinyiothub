/**
 * 概览页最近告警可访问性与格式化测试（Task 4.4）。
 *
 * 锁的是：告警级别不只靠颜色（每行有级别文字 + 装饰点 aria-hidden）；
 * 时间走 formatRelative；数字走共享 formatNumber（不再自实现 toLocaleString）。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const getMock = vi.hoisted(() => vi.fn());

vi.mock('../../api/client.js', () => ({ ApiClient: { get: getMock } }));

import { i18n } from '../../i18n/index.js';
import { formatNumber, formatRelative } from '../shared/format.js';
import './dashboard.js';
import type { DashboardView } from './dashboard.js';

const mounted: DashboardView[] = [];
const RECENT_TIME = new Date(Date.now() - 5 * 60_000).toISOString();

const stats = {
  totalThings: 12345,
  onlineThings: 12000,
  activeAlarms: 2,
  systemStatus: 'healthy',
  systemUptime: 90061,
  todayMessages: 98765,
  monthlyGrowth: { things: 3, messages: 4 },
};

const distribution = { online: 10, offline: 2, error: 1, maintenance: 0 };

const recentAlarms = [
  {
    id: 'a1',
    thingId: 't1',
    deviceName: '电表1',
    level: 'critical',
    message: '出口压力过高',
    createdAt: RECENT_TIME,
    status: 'active',
  },
  {
    id: 'a2',
    thingId: 't2',
    deviceName: '水泵2',
    level: 'warning',
    message: '温度偏高',
    createdAt: RECENT_TIME,
    status: 'active',
  },
];

const quickThings = [
  { id: 't1', name: '电表1', status: 'online', lastSeen: RECENT_TIME, category: 'meter' },
  { id: 't2', name: '水泵2', status: 'offline', lastSeen: RECENT_TIME, category: 'pump' },
];

const metrics = {
  cpu: 12.3,
  memory: 45.6,
  disk: 60.1,
  network: { inbound: 1234567, outbound: 7654321 },
};

function responseFor(endpoint: string) {
  const result =
    endpoint === '/monitoring/stats'
      ? stats
      : endpoint === '/things/admin/distribution'
        ? distribution
        : endpoint === '/alarms/recent'
          ? recentAlarms
          : endpoint === '/things/admin/quick'
            ? quickThings
            : metrics;
  return { code: 0, msg: '', result };
}

async function createView(): Promise<DashboardView> {
  const el = document.createElement('view-dashboard') as DashboardView;
  document.body.appendChild(el);
  mounted.push(el);
  await vi.waitFor(() => expect(el.loading).toBe(false));
  await el.updateComplete;
  return el;
}

beforeAll(async () => {
  await i18n.setLocale('zh-CN');
});

beforeEach(() => {
  vi.clearAllMocks();
  getMock.mockImplementation((endpoint: string) => Promise.resolve(responseFor(endpoint)));
});

afterEach(() => {
  while (mounted.length) mounted.pop()?.remove();
});

describe('概览页最近告警（Task 4.4）', () => {
  it('每行显示级别文字，不只用颜色编码；装饰点 aria-hidden', async () => {
    const el = await createView();

    const rows = [...el.querySelectorAll('.recent-alarm-row')];
    expect(rows.length).toBe(2);
    const labels = rows.map((row) => row.querySelector('.recent-alarm-level')?.textContent?.trim());
    expect(labels).toEqual(['严重', '警告']);

    for (const row of rows) {
      expect(row.querySelector('.status-dot')?.getAttribute('aria-hidden')).toBe('true');
      expect(row.textContent).toContain(
        row.querySelector('.recent-alarm-level')!.textContent!.trim(),
      );
    }
  });

  it('时间走 formatRelative，不再是 ISO 前 16 位切片', async () => {
    const el = await createView();

    const times = [...el.querySelectorAll('.recent-alarm-time')];
    expect(times.length).toBe(2);
    for (const time of times) {
      expect(time.textContent?.trim()).toBe(formatRelative(RECENT_TIME));
      expect(time.textContent).not.toContain('T');
      expect(time.textContent).not.toBe(RECENT_TIME.slice(0, 16));
    }
  });

  it('统计数字走 formatNumber（分组分隔符，不再裸 toLocaleString 调用）', async () => {
    const el = await createView();

    const values = [...el.querySelectorAll('.stat-card__value')].map((v) => v.textContent?.trim());
    expect(values[0]).toBe(formatNumber(stats.totalThings));
    expect(values[1]).toBe(formatNumber(stats.activeAlarms));
    expect(el.textContent).toContain(formatNumber(metrics.network.inbound));
  });

  it('最近告警为空但仍有活跃告警时，不谎报「系统运行正常」并给出出口', async () => {
    getMock.mockImplementation((endpoint: string) => {
      if (endpoint === '/alarms/recent') return Promise.resolve({ code: 0, msg: '', result: [] });
      return Promise.resolve(responseFor(endpoint));
    });
    const el = await createView();

    expect(el.textContent).not.toContain('系统运行正常');
    expect(el.textContent).toContain(`${formatNumber(stats.activeAlarms)} 条活跃告警`);
    const link = el.querySelector('a[href="/alarms"]');
    expect(link).not.toBeNull();
  });

  it('最近告警接口失败时显示加载失败，而不是假装没有告警', async () => {
    getMock.mockImplementation((endpoint: string) => {
      if (endpoint === '/alarms/recent') return Promise.reject(new Error('boom'));
      return Promise.resolve(responseFor(endpoint));
    });
    const el = await createView();

    expect(el.textContent).toContain('最近告警加载失败');
    expect(el.textContent).not.toContain('最近没有新的告警');
  });
});
