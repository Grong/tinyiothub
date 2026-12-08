import { LitElement, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';

/**
 * Model-authored confirmation dialog. It never performs an action itself:
 * `confirmFunctionId` is handed to the host `onAction`, whose whitelist
 * decides whether anything may happen.
 */
@customElement('a2ui-confirmation-dialog')
export class A2uiConfirmationDialog extends LitElement {
  @property({ type: Object }) dataModel: Record<string, unknown> = {};
  @property({ attribute: false }) onAction?: (fn: string, args: Record<string, unknown>) => void;

  @state() private dismissed = false;

  private lastFocus: HTMLElement | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.lastFocus = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => {
      this.querySelector<HTMLElement>('.a2ui-btn--secondary')?.focus();
    });
  }

  private dismiss(): void {
    if (this.dismissed) return;
    this.dismissed = true;
    const previous = this.lastFocus;
    this.lastFocus = null;
    requestAnimationFrame(() => previous?.focus?.());
  }

  private onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    this.dismiss();
  }

  render() {
    if (this.dismissed) return nothing;
    const title = String(this.dataModel.title || '确认');
    const message = String(this.dataModel.message || '');
    const confirmFn = this.dataModel.confirmFunctionId as string | undefined;

    return html`
      <div
        class="a2ui-device-card"
        style="border-color: var(--accent);"
        role="dialog"
        aria-modal="false"
        aria-label=${title}
        @keydown=${(event: KeyboardEvent) => this.onKeydown(event)}
      >
        <div class="a2ui-device-card__name">${title}</div>
        <p class="a2ui-text">${message}</p>
        <div style="display: flex; gap: 8px; margin-top: 8px;">
          <button
            class="a2ui-btn a2ui-btn--primary"
            @click=${() => {
              if (confirmFn && this.onAction) this.onAction(confirmFn, {});
              this.dismiss();
            }}
          >
            确认
          </button>
          <button class="a2ui-btn a2ui-btn--secondary" @click=${() => this.dismiss()}>取消</button>
        </div>
      </div>
    `;
  }
}

export function renderConfirmationDialog(
  data: Record<string, unknown>,
  onAction?: (fn: string, args: Record<string, unknown>) => void,
): TemplateResult {
  return html`<a2ui-confirmation-dialog
    .dataModel=${data}
    .onAction=${onAction}
  ></a2ui-confirmation-dialog>`;
}
