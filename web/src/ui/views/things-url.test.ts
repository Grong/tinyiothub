/**
 * 物列表 URL 状态（Task 3.5）。
 *
 * 锁的是：
 * - `routeThingId` 驱动详情 / 列表（app.ts 从 `/things/:id` 解析后注入）
 * - 列表筛选 / 视图模式 / 分页写回 query string，首屏可从 query 恢复
 * - 从详情 `backToList()` 保留筛选参数
 * - 浏览器 `popstate`（后退）按 URL 回到列表
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DevicesView } from './things.js';

const getProfileMock = vi.hoisted(() => vi.fn());
const getAlarmsMock = vi.hoisted(() => vi.fn());
const listThingsMock = vi.hoisted(() => vi.fn());

vi.mock('../../api/things.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../api/things.js')>();
  return {
    ...orig,
    thingApi: { ...orig.thingApi, getProfile: getProfileMock, list: listThingsMock },
  };
});
vi.mock('../../api/alarms.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../api/alarms.js')>();
  return { ...orig, alarmApi: { ...orig.alarmApi, getAlarms: getAlarmsMock } };
});
vi.mock('../../api/drivers.js', () => ({
  driverApi: {
    getDriverNames: vi.fn().mockResolvedValue({ result: [] }),
    getDrivers: vi.fn().mockResolvedValue({ result: [] }),
    getDriverConfig: vi.fn().mockResolvedValue({ result: null }),
  },
}));
vi.mock('../../api/tags.js', () => ({
  tagApi: { getTags: vi.fn().mockResolvedValue({ result: { data: [] } }) },
}));
vi.mock('../../api/events.js', () => ({
  eventApi: { getEvents: vi.fn().mockResolvedValue({ result: { items: [] } }) },
}));
vi.mock('../../stores/thing-cache.js', () => ({
  thingCache: {
    $devicesMap: { get: () => new Map() },
    getDevices: vi.fn().mockResolvedValue([]),
    setDeviceProperties: vi.fn(),
  },
}));
vi.mock('../components/toast.js', () => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

import './things.js';

const mounted: HTMLElement[] = [];

function detailProfile(id: string, displayName: string) {
  return {
    result: {
      id,
      name: id,
      displayName,
      status: 'online',
      properties: [],
      actions: [],
      knowledgeDocs: [],
    },
  };
}

async function mountView(routeThingId: string | null, url: string): Promise<DevicesView> {
  window.history.replaceState({}, '', url);
  const el = document.createElement('view-things') as DevicesView;
  el.routeThingId = routeThingId;
  document.body.appendChild(el);
  mounted.push(el);
  await el.updateComplete;
  await vi.waitFor(() => expect(el.initialLoading).toBe(false));
  return el;
}

beforeEach(() => {
  vi.clearAllMocks();
  listThingsMock.mockResolvedValue({ result: { items: [], total: 0 } });
  getProfileMock.mockImplementation((id: string) => Promise.resolve(detailProfile(id, `物${id}`)));
  getAlarmsMock.mockResolvedValue({ result: { data: [], pagination: { totalCount: 0 } } });
});

afterEach(() => {
  while (mounted.length) mounted.pop()?.remove();
  window.history.replaceState({}, '', '/');
});

describe('物列表 URL 状态 · 详情 / 列表由 URL 驱动', () => {
  it("routeThingId='x' → 进入详情并按 id 拉 profile", async () => {
    const el = await mountView('x', '/things/x');
    await vi.waitFor(() => expect(el.selectedDevice?.thing?.id).toBe('x'));
    await el.updateComplete;

    expect(getProfileMock).toHaveBeenCalledWith('x');
    expect(listThingsMock).not.toHaveBeenCalled();
    expect(el.textContent).toContain('物x');
  });

  it('routeThingId=null → 列表', async () => {
    const el = await mountView(null, '/things');

    expect(el.selectedDevice).toBeNull();
    expect(listThingsMock).toHaveBeenCalled();
    expect(el.querySelector('.device-list')).toBeTruthy();
  });

  it('首屏从 query 恢复筛选 / 视图模式 / 分页', async () => {
    const el = await mountView(null, '/things?status=online&view=table&page=2');

    expect(el.filterStatus).toBe('online');
    expect(el.viewMode).toBe('table');
    expect(el.page).toBe(2);
    await vi.waitFor(() =>
      expect(listThingsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'online', page: 2 }),
      ),
    );
  });
});

describe('物列表 URL 状态 · 树视图首屏（C2）', () => {
  it('/things?view=tree 挂载后 initialLoading 收口，渲染工具栏与树而非整页 spinner', async () => {
    listThingsMock.mockResolvedValue({
      result: {
        items: [{ id: 'a', name: '物a', displayName: '物a', category: 'sensors' }],
        total: 1,
      },
    });

    const el = await mountView(null, '/things?view=tree');
    await el.updateComplete;

    expect(el.viewMode).toBe('tree');
    expect(el.initialLoading).toBe(false);
    expect(el.querySelector('.page-loading')).toBeNull();
    expect(el.querySelector('.toolbar')).toBeTruthy();
    expect(el.querySelector('.st-tree')).toBeTruthy();
    expect(listThingsMock).toHaveBeenLastCalledWith({ limit: '200' });
  });
});

describe('物详情错误态（I2）', () => {
  it('getProfile 失败后后退到 /things：清 error、列表渲染、URL 是 /things', async () => {
    getProfileMock.mockRejectedValue(new Error('详情加载失败'));
    const el = await mountView('x', '/things/x');
    await vi.waitFor(() => expect(el.error).toBe('详情加载失败'));
    expect(el.querySelector('.page-error')).toBeTruthy();

    window.history.pushState({}, '', '/things');
    window.dispatchEvent(new PopStateEvent('popstate'));

    await vi.waitFor(() => expect(el.selectedDevice).toBeNull());
    await vi.waitFor(() => expect(el.error).toBe(''));
    await el.updateComplete;

    expect(window.location.pathname).toBe('/things');
    expect(el.querySelector('.device-list')).toBeTruthy();
    expect(el.querySelector('.page-error')).toBeNull();
    expect(getProfileMock).toHaveBeenCalledTimes(1);
  });

  it('错误页重试只按 URL：/things 下重试走列表，不再用 detailThingId 拉详情', async () => {
    getProfileMock.mockRejectedValueOnce(new Error('详情加载失败'));
    const el = await mountView('x', '/things/x');
    await vi.waitFor(() => expect(el.error).toBe('详情加载失败'));
    const profileCalls = getProfileMock.mock.calls.length;

    // URL 已回到列表（状态还没来得及重载）时点重试
    window.history.replaceState({}, '', '/things');
    (el.querySelector('.page-error button') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(el.error).toBe(''));
    expect(getProfileMock).toHaveBeenCalledTimes(profileCalls);
    expect(listThingsMock).toHaveBeenCalled();
    expect(window.location.pathname).toBe('/things');
    expect(el.querySelector('.device-list')).toBeTruthy();
  });
});

describe('物列表 URL 状态 · 搜索防抖（M3）', () => {
  it('输入时不逐字符写 URL；250ms 后写入 q，且重渲染不回退输入值', async () => {
    const el = await mountView(null, '/things');
    const input = el.querySelector('.filter-bar__search input') as HTMLInputElement;

    input.value = '电表';
    input.dispatchEvent(new Event('input'));
    await el.updateComplete;

    expect(new URLSearchParams(window.location.search).get('q')).toBeNull();
    expect(el.searchName).toBe('电表');

    el.requestUpdate();
    await el.updateComplete;
    expect(input.value).toBe('电表');

    await vi.waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('q')).toBe('电表'),
    );
  });
});

describe('物列表 URL 状态 · 写回', () => {
  it('筛选变化后 location.search 含 status=online', async () => {
    const el = await mountView(null, '/things');
    const statusSelect = el.querySelectorAll<HTMLSelectElement>('select.filter-bar__select')[0]!;

    statusSelect.value = 'online';
    statusSelect.dispatchEvent(new Event('change'));

    expect(window.location.search).toContain('status=online');
    await vi.waitFor(() =>
      expect(listThingsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'online' }),
      ),
    );
  });

  it('视图模式变化后 location.search 含 view=table', async () => {
    const el = await mountView(null, '/things');
    const tableBtn = [...el.querySelectorAll<HTMLButtonElement>('.view-toggle__btn')].find(
      (b) => b.title === '列表视图',
    )!;

    tableBtn.click();
    await el.updateComplete;

    expect(el.viewMode).toBe('table');
    expect(window.location.search).toContain('view=table');
  });

  it('backToList() 回列表并保留筛选参数', async () => {
    const el = await mountView(null, '/things');
    const statusSelect = el.querySelectorAll<HTMLSelectElement>('select.filter-bar__select')[0]!;
    statusSelect.value = 'online';
    statusSelect.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(window.location.search).toContain('status=online'));

    el.navigateToDevice('x');
    await vi.waitFor(() => expect(el.selectedDevice?.thing?.id).toBe('x'));
    expect(window.location.pathname).toBe('/things/x');

    el.backToList();
    await vi.waitFor(() => expect(el.selectedDevice).toBeNull());

    expect(window.location.pathname).toBe('/things');
    expect(window.location.search).toContain('status=online');
    await vi.waitFor(() =>
      expect(listThingsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'online' }),
      ),
    );
  });
});

describe('物列表 URL 状态 · popstate', () => {
  it('后退（popstate）→ 按 URL 回到列表', async () => {
    const el = await mountView('x', '/things/x');
    await vi.waitFor(() => expect(el.selectedDevice?.thing?.id).toBe('x'));

    window.history.pushState({}, '', '/things?status=online');
    window.dispatchEvent(new PopStateEvent('popstate'));

    await vi.waitFor(() => expect(el.selectedDevice).toBeNull());
    await el.updateComplete;

    expect(window.location.pathname).toBe('/things');
    expect(el.querySelector('.device-list')).toBeTruthy();
    expect(el.filterStatus).toBe('online');
  });
});
