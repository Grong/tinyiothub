import { LitElement, html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { ApiClient } from "../../api/client.js";
import { formatNumber, formatRelative, levelLabel } from "../shared/format.js";
import type {
  DashboardStats,
  ThingStatusDistribution,
  RecentAlarm,
  DashboardMetrics,
  QuickThing,
} from "../../types/index.js";

@customElement("view-dashboard")
export class DashboardView extends LitElement {
  @state() loading = true;
  @state() error = "";
  @state() stats?: DashboardStats;
  @state() distribution?: ThingStatusDistribution;
  @state() recentAlarms: RecentAlarm[] = [];
  @state() metrics?: DashboardMetrics;
  @state() quickDevices: QuickThing[] = [];
  @state() alarmsUnavailable = false;

  createRenderRoot() {
    return this;
  }

  async connectedCallback() {
    super.connectedCallback();
    await this.loadData();
  }

  async loadData() {
    this.loading = true;
    this.error = "";
    this.alarmsUnavailable = false;
    try {
      // 每个区块独立降级：单个接口失败不应让整页空白。
      const [statsRes, distRes, alarmsRes, devicesRes, metricsRes] = await Promise.all([
        ApiClient.get<any>("/monitoring/stats").catch(() => null),
        ApiClient.get<any>("/things/admin/distribution").catch(() => null),
        ApiClient.get<any>("/alarms/recent", { limit: 10 }).catch(() => null),
        ApiClient.get<any>("/things/admin/quick", { limit: 8 }).catch(() => null),
        ApiClient.get<any>("/monitoring/metrics").catch(() => null),
      ]);

      if (!statsRes) throw new Error("加载监控概览失败");
      this.alarmsUnavailable = !alarmsRes;

      this.stats = statsRes.result || undefined;
      this.distribution = distRes?.result || undefined;
      this.recentAlarms = (alarmsRes?.result || []).map((a: any) => ({
        id: a.id,
        thingId: a.thingId,
        deviceName: a.deviceName,
        level: a.level,
        message: a.message,
        createdAt: a.createdAt,
        status: a.status,
      }));
      this.quickDevices = (devicesRes?.result || []).map((d: any) => ({
        id: d.id,
        name: d.name,
        status: d.status,
        lastSeen: d.lastSeen,
        category: d.category || d.type || "unknown",
      }));
      this.metrics = metricsRes?.result || undefined;
    } catch (err: any) {
      this.error = err.message || "加载仪表盘失败";
    } finally {
      this.loading = false;
    }
  }

  formatUptime(seconds: number): string {
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    if (d > 0) return `${d}天 ${h}小时`;
    return `${h}小时`;
  }

  render() {
    if (this.loading) {
      return html`
        <div style="display: flex; align-items: center; justify-content: center; padding: 60px;">
          <span class="loading-spinner"></span>
          <span style="margin-left: 8px; color: var(--muted);">加载仪表盘...</span>
        </div>
      `;
    }

    if (this.error) {
      return html`
        <div style="text-align: center; padding: 60px;">
          <div style="color: var(--danger); margin-bottom: 12px;">${this.error}</div>
          <button class="btn btn--primary" @click=${this.loadData}>重试</button>
        </div>
      `;
    }

    return html`
      ${this.renderStatsCards()}
      <div class="grid grid-cols-2" style="margin-top: 16px;">
        ${this.renderDeviceDistribution()}
        ${this.renderSystemMetrics()}
      </div>
      <div class="grid grid-cols-2" style="margin-top: 16px;">
        ${this.renderRecentAlarms()}
        ${this.renderQuickDevices()}
      </div>
    `;
  }

  dotClassForStatus(status?: string): string {
    if (status === 'healthy' || status === 'online') return 'status-dot status-dot--success';
    if (status === 'warning') return 'status-dot status-dot--warning';
    if (status === 'danger' || status === 'error' || status === 'critical') return 'status-dot status-dot--danger';
    return 'status-dot';
  }

  dotClassForLevel(level?: string): string {
    if (level === 'critical' || level === 'error') return 'status-dot status-dot--danger';
    if (level === 'warning') return 'status-dot status-dot--warning';
    return 'status-dot status-dot--glow';
  }

  renderStatsCards() {
    const s = this.stats;
    return html`
      <div class="stats-grid">
        <div class="card stat-card">
          <div class="stat-card__label">物总数</div>
          <div class="stat-card__value">${formatNumber(s?.totalThings)}</div>
          <div class="stat-card__meta" style="color: var(--success);">${formatNumber(s?.onlineThings)} 在线</div>
        </div>
        <div class="card stat-card">
          <div class="stat-card__label">活跃告警</div>
          <div class="stat-card__value" style="color: ${(s?.activeAlarms ?? 0) > 0 ? 'var(--danger)' : 'inherit'};">
            ${formatNumber(s?.activeAlarms)}
          </div>
          <div class="stat-card__meta">需要处理</div>
        </div>
        <div class="card stat-card">
          <div class="stat-card__label">今日消息</div>
          <div class="stat-card__value">${formatNumber(s?.todayMessages)}</div>
          <div class="stat-card__meta">
            ${s?.monthlyGrowth?.messages != null ? `月增长 ${s.monthlyGrowth.messages}%` : ""}
          </div>
        </div>
        <div class="card stat-card">
          <div class="stat-card__label">系统状态</div>
          <div class="stat-card__value" style="color: ${s?.systemStatus === 'healthy' ? 'var(--success)' : s?.systemStatus === 'warning' ? 'var(--warning)' : 'var(--danger)'};">
            ${s?.systemStatus === 'healthy' ? '正常' : s?.systemStatus === 'warning' ? '告警' : '异常'}
          </div>
          <div class="stat-card__meta">
            ${s?.systemUptime != null ? `运行 ${this.formatUptime(s.systemUptime)}` : ""}
          </div>
        </div>
      </div>
    `;
  }

  renderDeviceDistribution() {
    const d = this.distribution;
    const total = (d?.online ?? 0) + (d?.offline ?? 0) + (d?.error ?? 0) + (d?.maintenance ?? 0);
    return html`
      <div class="card" style="padding: 20px;">
        <div style="font-weight: 600; margin-bottom: 16px;">物状态分布</div>
        ${d ? html`
          <div style="display: flex; flex-direction: column; gap: 12px;">
            ${this.renderDistBar("在线", d.online, total)}
            ${this.renderDistBar("离线", d.offline, total)}
            ${this.renderDistBar("故障", d.error, total)}
            ${this.renderDistBar("维护", d.maintenance, total)}
          </div>
        ` : html`<div style="color: var(--muted); text-align: center; padding: 20px;">暂无分布数据</div>`}
      </div>
    `;
  }

  renderDistBar(label: string, value: number, total: number) {
    const pct = total > 0 ? (value / total) * 100 : 0;
    return html`
      <div>
        <div class="metric-bar__header">
          <span>${label}</span>
          <span>${value} (${pct.toFixed(1)}%)</span>
        </div>
        <div class="metric-bar__track">
          <div class="metric-bar__fill" style="width: ${pct}%;"></div>
        </div>
      </div>
    `;
  }

  renderSystemMetrics() {
    const m = this.metrics;
    return html`
      <div class="card" style="padding: 20px;">
        <div style="font-weight: 600; margin-bottom: 16px;">系统资源</div>
        ${m ? html`
          <div style="display: flex; flex-direction: column; gap: 12px;">
            ${this.renderMetricBar("CPU", m.cpu)}
            ${this.renderMetricBar("内存", m.memory)}
            ${this.renderMetricBar("磁盘", m.disk)}
          </div>
          <div style="margin-top: 16px; font-size: var(--text-sm); color: var(--muted);">
            网络: ↓ ${formatNumber(m.network?.inbound)} / ↑ ${formatNumber(m.network?.outbound)} bytes
          </div>
        ` : html`<div style="color: var(--muted); text-align: center; padding: 20px;">暂无系统资源数据</div>`}
      </div>
    `;
  }

  renderMetricBar(label: string, value?: number) {
    const v = value ?? 0;
    return html`
      <div>
        <div class="metric-bar__header">
          <span>${label}</span>
          <span>${v.toFixed(1)}%</span>
        </div>
        <div class="metric-bar__track">
          <div class="metric-bar__fill" style="width: ${v}%;"></div>
        </div>
      </div>
    `;
  }

  renderRecentAlarms() {
    const activeAlarms = this.stats?.activeAlarms ?? 0;
    return html`
      <div class="card" style="padding: 20px;">
        <div style="font-weight: 600; margin-bottom: 16px;">最近告警</div>
        ${this.alarmsUnavailable
          ? html`<div class="empty-center">
              <div class="empty-center__text">最近告警加载失败，请稍后重试</div>
            </div>`
          : this.recentAlarms.length === 0
            ? html`
              <div class="empty-center">
                <div class="empty-center__icon">
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/>
                  </svg>
                </div>
                <div class="empty-center__text">
                  ${activeAlarms > 0
                    ? `当前有 ${formatNumber(activeAlarms)} 条活跃告警，最近告警列表为空`
                    : '最近没有新的告警'}
                </div>
                ${activeAlarms > 0
                  ? html`<a class="btn btn--ghost btn--sm" href="/alarms" @click=${(e: Event) => {
                      e.preventDefault();
                      window.history.pushState({}, '', '/alarms');
                      window.dispatchEvent(new PopStateEvent('popstate'));
                    }}>查看告警中心</a>`
                  : ''}
              </div>`
            : html`
            <div style="display: flex; flex-direction: column; gap: 8px;">
              ${this.recentAlarms.slice(0, 5).map(a => html`
                <div class="recent-alarm-row" style="display: flex; align-items: center; gap: 8px; padding: 8px; border-radius: 6px; background: var(--bg-subtle);">
                  <span class="${this.dotClassForLevel(a.level)}" aria-hidden="true"></span>
                  <div style="flex: 1; min-width: 0;">
                    <div style="font-size: var(--text-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${a.message}</div>
                    <div style="font-size: var(--text-xs); color: var(--muted);">${a.deviceName}</div>
                  </div>
                  <span class="recent-alarm-level" style="font-size: var(--text-xs); color: var(--muted); flex-shrink: 0;">${levelLabel(a.level)}</span>
                  <span class="recent-alarm-time" style="font-size: var(--text-xs); color: var(--muted); flex-shrink: 0;">${formatRelative(a.createdAt)}</span>
                </div>
              `)}
            </div>
          `
        }
      </div>
    `;
  }

  renderQuickDevices() {
    return html`
      <div class="card" style="padding: 20px;">
        <div style="font-weight: 600; margin-bottom: 16px;">物快捷入口</div>
        ${this.quickDevices.length === 0
          ? html`
            <div class="empty-center">
              <div class="empty-center__icon">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>
                </svg>
              </div>
              <div class="empty-center__text">还没有物</div>
              <a href="/things" @click=${(e: Event) => { e.preventDefault(); window.history.pushState({}, "", "/things"); window.dispatchEvent(new PopStateEvent("popstate")); }} style="font-size: var(--text-sm); color: var(--accent); text-decoration: none; margin-top: 4px; display: inline-block;">去添加 →</a>
            </div>`
          : html`
            <div style="display: flex; flex-direction: column; gap: 8px;">
              ${this.quickDevices.slice(0, 5).map(d => html`
                <a href="/things/${d.id}"
                  class="device-list-item"
                  @click=${(e: Event) => { e.preventDefault(); window.history.pushState({}, "", `/things/${d.id}`); window.dispatchEvent(new PopStateEvent("popstate")); }}
                >
                  <span class="${this.dotClassForStatus(d.status)}" style="flex-shrink: 0;" aria-hidden="true"></span>
                  <div style="flex: 1;">
                    <div style="font-size: var(--text-sm);">${d.name}</div>
                    <div style="font-size: var(--text-xs); color: var(--muted);">${d.category}</div>
                  </div>
                  <span style="font-size: var(--text-xs); color: var(--muted);">${d.status === 'online' ? '在线' : d.status === 'offline' ? '离线' : d.status === 'error' ? '故障' : '维护'}</span>
                </a>
              `)}
            </div>
          `
        }
      </div>
    `;
  }
}
