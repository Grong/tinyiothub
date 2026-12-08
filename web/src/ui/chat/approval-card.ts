import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { answerApproval } from '../../api/assistant.js';
import { ApiError } from '../../api/client.js';
import type { PendingApproval } from './timeline-model.js';
import { approvalCopy, isDangerousApproval } from './approval-copy.js';

const PARAM_PREVIEW_LINES = 6;
const CONFIRM_WINDOW_MS = 5000;

@customElement('approval-card')
export class ApprovalCard extends LitElement {
  static styles = css`
    :host {
      display: block;
      width: 100%;
      max-width: 760px;
      margin: 0 auto 14px;
    }
    .card {
      padding: 13px 14px;
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      background: var(--card);
    }
    .card[data-danger='true'] {
      border-color: var(--danger);
    }
    .head {
      display: flex;
      align-items: center;
      gap: 7px;
      margin-bottom: 7px;
      color: var(--warn-text);
      font-family: var(--mono);
      font-size: var(--text-2xs);
      letter-spacing: var(--tracking-wide);
      text-transform: uppercase;
    }
    .head::before {
      content: '';
      width: 5px;
      height: 5px;
      background: var(--warn);
    }
    .approval-title {
      color: var(--text);
      font-family: var(--font-body);
      font-size: var(--text-sm);
      line-height: 1.5;
    }
    .approval-params {
      margin-top: 7px;
      color: var(--muted);
      font-family: var(--mono);
      font-size: var(--text-xs);
      line-height: 1.6;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .approval-expand {
      margin-top: 6px;
      padding: 4px 0;
      border: 0;
      background: none;
      color: var(--accent-text);
      cursor: pointer;
      font-family: var(--font-body);
      font-size: var(--text-xs);
    }
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: 7px;
      margin-top: 11px;
    }
    .approval-approve,
    .approval-deny,
    .approval-close {
      min-height: 36px;
      padding: 5px 13px;
      border-radius: 6px;
      cursor: pointer;
      font-family: var(--font-body);
      font-size: var(--text-xs);
      letter-spacing: var(--tracking-label);
    }
    /* Touch targets: global CSS cannot reach into the shadow root. */
    @media (pointer: coarse) {
      .approval-approve,
      .approval-deny,
      .approval-close {
        min-height: 44px;
      }
    }
    .approval-approve {
      border: 1px solid var(--accent);
      background: var(--accent-subtle);
      color: var(--accent-text);
    }
    .card[data-danger='true'] .approval-approve {
      border: 1px solid var(--danger);
      background: var(--danger-subtle);
      color: var(--danger-text);
    }
    .approval-deny {
      border: 1px solid var(--border-strong);
      background: transparent;
      color: var(--text);
    }
    .approval-close {
      border: 1px solid var(--border-strong);
      background: transparent;
      color: var(--text);
    }
    button:disabled {
      opacity: 0.45;
      cursor: default;
    }
    .status {
      margin-top: 6px;
      color: var(--ok-text);
      font-size: var(--text-xs);
    }
    .status--stale {
      color: var(--warn-text);
    }
    .error {
      margin-top: 6px;
      color: var(--danger-text);
      font-size: var(--text-xs);
    }
  `;

  @property({ attribute: false }) sessionKey = '';
  @property({ attribute: false }) pending: PendingApproval | null = null;
  /** `data-danger="true"` forces the two-step approve regardless of the payload. */
  @property({ attribute: 'data-danger' }) dangerFlag = '';

  @state() private submitting = false;
  @state() private done = false;
  /** `gone` = 404 (may have been answered elsewhere), `closed` = 409 (never executed). */
  @state() private stale: 'gone' | 'closed' | null = null;
  @state() private error = '';
  @state() private expanded = false;
  @state() private confirming = false;

  private confirmTimer: number | null = null;

  private get danger(): boolean {
    if (this.dangerFlag === 'true') return true;
    return this.pending ? isDangerousApproval(this.pending) : false;
  }

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has('pending') && this.pending) {
      this.submitting = false;
      this.done = false;
      this.stale = null;
      this.error = '';
      this.expanded = false;
      this.clearConfirm();
    }
    // The host-level danger outline lives in codex.css; keep the attribute in
    // sync with the effective danger so the rendered card and the outline agree.
    if (this.danger) {
      if (this.getAttribute('data-danger') !== 'true') this.setAttribute('data-danger', 'true');
    } else if (this.getAttribute('data-danger') === 'true') {
      this.removeAttribute('data-danger');
    }
  }

  protected firstUpdated(): void {
    // Deny is the safe default: a stray Enter must never approve a device action.
    this.shadowRoot?.querySelector<HTMLButtonElement>('.approval-deny')?.focus();
  }

  disconnectedCallback(): void {
    this.clearConfirm();
    super.disconnectedCallback();
  }

  private clearConfirm(): void {
    if (this.confirmTimer !== null) {
      window.clearTimeout(this.confirmTimer);
      this.confirmTimer = null;
    }
    this.confirming = false;
  }

  private onApprove(): void {
    if (this.danger && !this.confirming) {
      this.confirming = true;
      this.confirmTimer = window.setTimeout(() => {
        this.confirmTimer = null;
        this.confirming = false;
      }, CONFIRM_WINDOW_MS);
      return;
    }
    this.clearConfirm();
    void this.decide('approved');
  }

  private async decide(decision: 'approved' | 'denied'): Promise<void> {
    if (!this.pending || this.submitting) return;
    const approvalId = this.pending.approvalId;
    this.submitting = true;
    this.error = '';
    try {
      await answerApproval(this.sessionKey, approvalId, decision);
      if (this.pending?.approvalId !== approvalId) return;
      this.done = true;
      this.stale = null;
      this.dispatchEvent(new CustomEvent('answered', { detail: approvalId }));
    } catch (error) {
      if (this.pending?.approvalId !== approvalId) return;
      if (error instanceof ApiError && (error.code === 404 || error.code === 409)) {
        // Keep the card in place: it must say what happened before it goes away,
        // and a 404 may mean another operator already answered this approval.
        this.stale = error.code === 404 ? 'gone' : 'closed';
        this.done = true;
      } else {
        this.error = (error as Error).message || '提交审批失败';
      }
    } finally {
      if (this.pending?.approvalId === approvalId) this.submitting = false;
    }
  }

  private closeStale(): void {
    const approvalId = this.pending?.approvalId;
    if (!approvalId) return;
    this.dispatchEvent(new CustomEvent('answered', { detail: approvalId }));
  }

  private statusText(): string {
    if (!this.done) return '';
    if (this.stale === 'gone') return '审批已失效，请刷新会话确认执行结果';
    if (this.stale === 'closed') {
      return '该审批已失效（会话已取消或服务重启），未执行任何操作';
    }
    return '已处理，等待大脑继续';
  }

  render() {
    if (!this.pending) return html``;
    const copy = approvalCopy(this.pending);
    const lines = copy.description.split('\n');
    const visible = this.expanded ? lines : lines.slice(0, PARAM_PREVIEW_LINES);
    const danger = this.danger;
    return html`
      <section
        class="card"
        role="alertdialog"
        aria-modal="false"
        aria-labelledby="approval-title"
        aria-describedby="approval-params"
        data-danger=${danger ? 'true' : 'false'}
        aria-label="需要审批"
      >
        <div class="head">需要你的批准</div>
        <div class="approval-title" id="approval-title">${copy.title}</div>
        <div class="approval-params" id="approval-params">${visible.join('\n')}</div>
        ${
          lines.length > PARAM_PREVIEW_LINES && !this.expanded
            ? html`<button
                class="approval-expand"
                @click=${() => {
                  this.expanded = true;
                }}
              >
                展开全部参数（${lines.length} 行）
              </button>`
            : nothing
        }
        ${this.error ? html`<div class="error">${this.error}</div>` : ''}
        <div class="status ${this.stale ? 'status--stale' : ''}" aria-live="assertive">
          ${this.statusText()}
        </div>
        ${
          this.stale
            ? html`<div class="actions">
                <button class="approval-close" @click=${() => this.closeStale()}>关闭</button>
              </div>`
            : nothing
        }
        ${
          this.done
            ? nothing
            : html`
                <div class="actions">
                  <button
                    class="approval-deny"
                    ?disabled=${this.submitting}
                    @click=${() => this.decide('denied')}
                  >
                    拒绝
                  </button>
                  <button
                    class="approval-approve"
                    ?disabled=${this.submitting}
                    @click=${() => this.onApprove()}
                  >
                    ${this.confirming ? '再点一次确认执行' : '批准'}
                  </button>
                </div>
              `
        }
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'approval-card': ApprovalCard;
  }
}
