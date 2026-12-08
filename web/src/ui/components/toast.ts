import { LitElement, html, css, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { icon, type IconName } from "../icons.js";

export interface Toast {
  id: number;
  type: "success" | "error" | "warn" | "info";
  message: string;
  duration?: number;
  action?: { label: string; onClick: () => void };
}

@customElement("toast-container")
export class ToastContainer extends LitElement {
  static styles = css`
    :host {
      position: fixed;
      bottom: 24px;
      right: 24px;
      z-index: 9999;
      display: flex;
      flex-direction: column;
      gap: 8px;
      pointer-events: none;
    }

    .toast {
      padding: 14px 20px;
      border-radius: 10px;
      background: var(--card, #1a1d25);
      border: 1px solid var(--border, #27272a);
      box-shadow: var(--shadow-lg, 0 8px 24px rgba(0, 0, 0, 0.4));
      animation: slideIn 0.3s ease-out;
      display: flex;
      align-items: center;
      gap: 12px;
      max-width: 380px;
      pointer-events: auto;
      font-size: var(--text-base);
      line-height: 1.5;
      color: var(--text);
    }

    .toast.success { border-left: 4px solid var(--ok, #22c55e); }
    .toast.error   { border-left: 4px solid var(--danger, #ef4444); }
    .toast.warn    { border-left: 4px solid var(--warn, #f59e0b); }
    .toast.info    { border-left: 4px solid var(--info, #3b82f6); }

    .toast-icon {
      font-size: var(--text-xl);
      flex-shrink: 0;
    }

    .toast.success .toast-icon { color: var(--ok, #22c55e); }
    .toast.error   .toast-icon { color: var(--danger, #ef4444); }
    .toast.warn    .toast-icon { color: var(--warn, #f59e0b); }
    .toast.info    .toast-icon { color: var(--info, #3b82f6); }

    .toast-action {
      background: none;
      border: 1px solid var(--border);
      color: var(--text);
      cursor: pointer;
      padding: 4px 12px;
      border-radius: 6px;
      font-size: var(--text-sm);
      font-weight: 600;
      white-space: nowrap;
      transition: background 0.15s;
    }

    .toast-action:hover {
      background: var(--bg-hover);
    }

    .toast-close {
      background: none;
      border: none;
      color: var(--muted);
      cursor: pointer;
      padding: 4px;
      margin-left: auto;
      font-size: var(--text-xl);
      line-height: 1;
      transition: color 0.15s;
    }

    .toast-close:hover {
      color: var(--text);
    }

    @keyframes slideIn {
      from {
        opacity: 0;
        transform: translateX(100%);
      }
      to {
        opacity: 1;
        transform: translateX(0);
      }
    }

    @keyframes slideOut {
      from {
        opacity: 1;
        transform: translateX(0);
      }
      to {
        opacity: 0;
        transform: translateX(100%);
      }
    }

    .toast.removing {
      animation: slideOut 0.3s ease-out forwards;
    }

    @media (max-width: 768px) {
      :host {
        left: 16px;
        right: 16px;
        bottom: 16px;
      }
      .toast {
        max-width: 100%;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .toast {
        animation: none;
      }
      .toast.removing {
        animation: none;
      }
    }
  `;

  @state()
  toasts: Toast[] = [];

  private idCounter = 0;
  private icons: Record<Toast["type"], IconName> = {
    success: "check",
    error: "close",
    warn: "warning",
    info: "info",
  };

  /** 每个 toast 的自动消失计时：remaining 剩余毫秒，handle 为 0 表示暂停中。 */
  private timers = new Map<number, { remaining: number; startedAt: number; handle: number }>();
  /** 指针 / 焦点停留中的 toast，任意一个存在就暂停全部计时。 */
  private holds = new Set<string>();

  connectedCallback() {
    super.connectedCallback();
    this.setAttribute("role", "status");
    this.setAttribute("aria-live", "polite");
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    for (const timer of this.timers.values()) window.clearTimeout(timer.handle);
    this.timers.clear();
    this.holds.clear();
  }

  show(type: Toast["type"], message: string, duration = 4000, action?: { label: string; onClick: () => void }) {
    const id = ++this.idCounter;
    const toast: Toast = { id, type, message, duration, action };

    this.toasts = [...this.toasts, toast];

    if (duration > 0) {
      this.startTimer(id, duration);
    }
  }

  private startTimer(id: number, remaining: number) {
    if (this.holds.size > 0) {
      this.timers.set(id, { remaining, startedAt: 0, handle: 0 });
      return;
    }
    const handle = window.setTimeout(() => this.removeToast(id), Math.max(0, remaining));
    this.timers.set(id, { remaining, startedAt: Date.now(), handle });
  }

  private pauseTimers() {
    for (const [id, timer] of this.timers) {
      if (timer.handle === 0) continue;
      window.clearTimeout(timer.handle);
      const remaining = Math.max(0, timer.remaining - (Date.now() - timer.startedAt));
      this.timers.set(id, { remaining, startedAt: 0, handle: 0 });
    }
  }

  private resumeTimers() {
    if (this.holds.size > 0) return;
    for (const [id, timer] of this.timers) {
      if (timer.handle !== 0) continue;
      this.startTimer(id, timer.remaining);
    }
  }

  private setHold(key: string, on: boolean) {
    if (on) {
      this.holds.add(key);
      this.pauseTimers();
      return;
    }
    this.holds.delete(key);
    if (this.holds.size === 0) this.resumeTimers();
  }

  removeToast(id: number) {
    const timer = this.timers.get(id);
    if (timer) window.clearTimeout(timer.handle);
    this.timers.delete(id);
    this.holds.delete(`hover-${id}`);
    this.holds.delete(`focus-${id}`);
    if (this.holds.size === 0) this.resumeTimers();

    const toast = this.toasts.find(t => t.id === id);
    if (toast) {
      // 添加 removing class 进行动画
      const el = this.shadowRoot?.querySelector(`[data-id="${id}"]`);
      if (el) {
        el.classList.add("removing");
        window.setTimeout(() => {
          this.toasts = this.toasts.filter(t => t.id !== id);
        }, 300);
      } else {
        this.toasts = this.toasts.filter(t => t.id !== id);
      }
    }
  }

  // 静态方法，便于从外部调用
  static show(type: Toast["type"], message: string, duration?: number, action?: { label: string; onClick: () => void }) {
    ensureContainer().show(type, message, duration, action);
  }

  render() {
    return html`
      ${this.toasts.map(toast => html`
        <div
          class="toast ${toast.type}"
          data-id="${toast.id}"
          role="${toast.type === "error" ? "alert" : "status"}"
          @mouseenter=${() => this.setHold(`hover-${toast.id}`, true)}
          @mouseleave=${() => this.setHold(`hover-${toast.id}`, false)}
          @focusin=${() => this.setHold(`focus-${toast.id}`, true)}
          @focusout=${() => this.setHold(`focus-${toast.id}`, false)}
          @click=${() => this.removeToast(toast.id)}
        >
          <span class="toast-icon" aria-hidden="true">${icon(this.icons[toast.type])}</span>
          <span>${toast.message}</span>
          ${toast.action ? html`
            <button class="toast-action" @click=${(e: Event) => {
              e.stopPropagation();
              toast.action!.onClick();
              this.removeToast(toast.id);
            }}>${toast.action.label}</button>
          ` : nothing}
          <button class="toast-close" aria-label="关闭通知" @click=${(e: Event) => {
            e.stopPropagation();
            this.removeToast(toast.id);
          }}><span aria-hidden="true">${icon("x")}</span></button>
        </div>
      `)}
    `;
  }
}

/** 容器不存在时（登录 / 注册等无外壳页面）自建一个挂到 document.body。 */
function ensureContainer(): ToastContainer {
  let container = document.querySelector("toast-container") as ToastContainer | null;
  if (!container) {
    container = document.createElement("toast-container") as ToastContainer;
    document.body.appendChild(container);
  }
  return container;
}

// 全局 toast 函数
export function showToast(type: Toast["type"], message: string, duration?: number, action?: { label: string; onClick: () => void }) {
  ensureContainer().show(type, message, duration, action);
}

export function success(message: string, action?: { label: string; onClick: () => void }) { showToast("success", message, action ? 8000 : undefined, action); }
export function error(message: string) { showToast("error", message); }
export function warn(message: string) { showToast("warn", message); }
export function info(message: string) { showToast("info", message); }
