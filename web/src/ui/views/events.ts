import { LitElement, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { eventApi } from '../../api/events.js';
import type { ThingEvent } from '../../types/index.js';
import { formatDateTime, levelLabel } from '../shared/format.js';

@customElement('view-events')
export class EventsView extends LitElement {
  @state() initialLoading = true;
  @state() refreshing = false;
  @state() listError: string | null = null;
  @state() events: ThingEvent[] = [];
  @state() page = 1;
  @state() pageSize = 20;
  @state() totalPages = 0;
  @state() totalCount = 0;
  @state() filterLevel = '';
  @state() filterType = '';

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.loadData();
  }

  async loadData() {
    if (!this.initialLoading) this.refreshing = true;
    this.listError = null;
    try {
      const res = await eventApi.getEvents({
        page: this.page,
        pageSize: this.pageSize,
        level: this.filterLevel || undefined,
        eventType: this.filterType || undefined,
      });
      const data = res.result;
      if (data) {
        this.events = data.data || [];
        this.totalPages = data.pagination?.totalPages || 0;
        this.totalCount = data.pagination?.totalCount || 0;
      }
    } catch (err) {
      this.listError = err instanceof Error && err.message ? err.message : '加载事件日志失败';
    } finally {
      this.initialLoading = false;
      this.refreshing = false;
    }
  }

  levelColor(level?: string | number): string {
    switch (String(level ?? '').toLowerCase()) {
      case '5':
      case 'critical':
      case '4':
      case 'error':
        return 'var(--danger)';
      case '3':
      case 'warning':
        return 'var(--warning)';
      default:
        return 'var(--muted)';
    }
  }

  eventTypeLabel(type: string): string {
    switch (type) {
      case 'alarm':
        return '告警';
      case 'warning':
        return '警告';
      case 'info':
        return '信息';
      case 'error':
        return '错误';
      case 'status_change':
        return '状态变更';
      case 'command_executed':
        return '命令执行';
      default:
        return type;
    }
  }

  private get hasActiveFilters(): boolean {
    return Boolean(this.filterLevel || this.filterType);
  }

  goToPage(p: number) {
    this.page = p;
    this.loadData();
  }

  private clearFilters() {
    this.filterLevel = '';
    this.filterType = '';
    this.page = 1;
    this.loadData();
  }

  private renderFilters() {
    return html`
      <div class="filter-bar">
        <select
          class="select filter-bar__select"
          .value=${this.filterLevel}
          @change=${(e: Event) => {
            this.filterLevel = (e.target as HTMLSelectElement).value;
            this.page = 1;
            this.loadData();
          }}
        >
          <option value="">全部级别</option>
          <option value="critical">严重</option>
          <option value="error">错误</option>
          <option value="warning">警告</option>
          <option value="info">信息</option>
        </select>
        <select
          class="select filter-bar__select"
          .value=${this.filterType}
          @change=${(e: Event) => {
            this.filterType = (e.target as HTMLSelectElement).value;
            this.page = 1;
            this.loadData();
          }}
        >
          <option value="">全部类型</option>
          <option value="alarm">告警</option>
          <option value="warning">警告</option>
          <option value="info">信息</option>
          <option value="error">错误</option>
          <option value="status_change">状态变更</option>
          <option value="command_executed">命令执行</option>
        </select>
      </div>
    `;
  }

  private renderEmpty() {
    if (this.hasActiveFilters) {
      return html`
        <div class="state-empty state-empty--filtered">
          <div class="state-empty__desc">没有匹配当前筛选条件的事件</div>
          <button class="btn btn--ghost btn--sm state-empty__action" @click=${this.clearFilters}>
            清除筛选
          </button>
        </div>
      `;
    }
    return html`
      <div class="state-empty">
        <div class="state-empty__title">暂无事件</div>
        <div class="state-empty__desc">还没有记录到任何事件</div>
        <button class="btn btn--primary btn--sm state-empty__action" @click=${() => this.loadData()}>
          刷新
        </button>
      </div>
    `;
  }

  private renderTable() {
    return html`
      <div class="card table-container">
        <table class="data-table">
          <caption class="sr-only">
            事件日志列表
          </caption>
          <thead>
            <tr>
              <th scope="col">级别</th>
              <th scope="col">类型</th>
              <th scope="col">标题</th>
              <th scope="col">消息</th>
              <th scope="col">时间</th>
            </tr>
          </thead>
          <tbody>
            ${this.events.map(
              (ev) => html`
                <tr>
                  <td>
                    <span class="status-badge">
                      <span
                        class="status-dot"
                        aria-hidden="true"
                        style="background: ${this.levelColor(ev.level)};"
                      ></span>
                      <span class="status-badge__label">${levelLabel(ev.level)}</span>
                    </span>
                  </td>
                  <td class="data-table__cell-sm">${this.eventTypeLabel(ev.eventType)}</td>
                  <td class="data-table__cell-sm cell-truncate" title=${ev.title}>${ev.title}</td>
                  <td class="data-table__cell-sm cell-truncate" title=${ev.message}>
                    ${ev.message}
                  </td>
                  <td class="cell-muted">${formatDateTime(ev.createdAt)}</td>
                </tr>
              `,
            )}
          </tbody>
        </table>
      </div>
    `;
  }

  private renderBody() {
    if (this.initialLoading) {
      return html`
        <div class="card table-container">
          <div class="page-loading">
            <span class="loading-spinner"></span>
            <span>加载中...</span>
          </div>
        </div>
      `;
    }

    const errorBar = this.listError
      ? html`
          <div class="state-error" role="alert">
            <span class="state-error__message">${this.listError}</span>
            <button class="btn btn--ghost btn--sm state-error__retry" @click=${() => this.loadData()}>
              重试
            </button>
          </div>
        `
      : nothing;
    const refreshingBar = this.refreshing
      ? html`<div class="state-refreshing" role="progressbar" aria-label="刷新中"></div>`
      : nothing;

    if (this.events.length === 0) {
      if (this.listError) return html`${refreshingBar}${errorBar}`;
      return html`${refreshingBar}${errorBar}${this.renderEmpty()}`;
    }

    return html`${refreshingBar}${errorBar}${this.renderTable()}`;
  }

  private renderPagination() {
    if (this.totalPages <= 1) return nothing;
    return html`
      <div class="pagination">
        <button
          class="btn btn--ghost btn--sm"
          ?disabled=${this.page <= 1}
          @click=${() => this.goToPage(this.page - 1)}
        >
          上一页
        </button>
        <span class="pagination-info">第 ${this.page} / ${this.totalPages} 页，共 ${this.totalCount} 条</span>
        <button
          class="btn btn--ghost btn--sm"
          ?disabled=${this.page >= this.totalPages}
          @click=${() => this.goToPage(this.page + 1)}
        >
          下一页
        </button>
      </div>
    `;
  }

  render() {
    return html`
      ${this.renderFilters()} ${this.renderBody()}
      ${this.initialLoading ? nothing : this.renderPagination()}
    `;
  }
}
