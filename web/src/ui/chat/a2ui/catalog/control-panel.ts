import { html, type TemplateResult } from "lit";
import { safeStr } from "./utils.js";

export function renderControlPanel(
  data: Record<string, unknown>,
  onAction?: (fn: string, args: Record<string, unknown>) => void,
): TemplateResult {
  const deviceName = safeStr(data.thingName || data.deviceName || data.thingId || data.deviceId, "");
  const controls = (data.controls as Array<Record<string, unknown>>) || [];

  return html`
    <div class="a2ui-control-panel">
      <div class="a2ui-control-panel__header">控制面板: ${deviceName}</div>
      <div
        class="a2ui-control-panel__notice"
        style="margin: -6px 0 12px; font-size: var(--text-2xs); color: var(--muted);"
      >此面板由 AI 生成，操作需经审批</div>

      ${controls.map((ctrl) => {
        const type = safeStr(ctrl.type, "button");
        const label = safeStr(ctrl.label || ctrl.id, "");
        const id = safeStr(ctrl.id, "");

        if (type === "slider") {
          const min = Number(ctrl.min ?? 0);
          const max = Number(ctrl.max ?? 100);
          const step = Number(ctrl.step ?? 1);
          const value = Number(ctrl.value ?? min);
          const unit = safeStr(ctrl.unit, "");

          return html`
            <div class="a2ui-control-panel__field">
              <label class="a2ui-control-panel__label">${label}</label>
              <div class="a2ui-control-panel__slider-row">
                <span class="a2ui-control-panel__range-label">${min}${unit}</span>
                <input type="range" class="a2ui-control-panel__slider"
                       min=${min} max=${max} step=${step} value=${value}
                       @change=${(e: Event) => {
                         if (onAction) onAction(id, { value: parseFloat((e.target as HTMLInputElement).value) });
                       }} />
                <span class="a2ui-control-panel__range-label">${max}${unit}</span>
              </div>
            </div>
          `;
        }

        if (type === "toggle") {
          const checked = Boolean(ctrl.checked);

          return html`
            <div class="a2ui-control-panel__field">
              <label class="a2ui-control-panel__toggle">
                <input type="checkbox"
                       ?checked=${checked}
                       @change=${(e: Event) => {
                         if (onAction) onAction(id, { checked: (e.target as HTMLInputElement).checked });
                       }} />
                <span class="a2ui-control-panel__toggle-slider"></span>
                <span class="a2ui-control-panel__toggle-label">${label}</span>
              </label>
            </div>
          `;
        }

        if (type === "choice") {
          const options = (ctrl.options as Array<{ label: string; value: string }>) || [];
          const selected = safeStr(ctrl.selected, "");

          return html`
            <div class="a2ui-control-panel__field">
              <label class="a2ui-control-panel__label">${label}</label>
              <div class="a2ui-control-panel__choices">
                ${options.map((opt) => html`
                  <label class="a2ui-control-panel__choice">
                    <input type="radio" name=${id} value=${opt.value}
                           ?checked=${opt.value === selected}
                           @change=${() => { if (onAction) onAction(id, { value: opt.value }); }} />
                    <span>${opt.label}</span>
                  </label>
                `)}
              </div>
            </div>
          `;
        }

        // Default: button
        const variant = safeStr(ctrl.variant, "primary");

        return html`
          <div class="a2ui-control-panel__field">
            <button class="a2ui-btn a2ui-btn--${variant}"
                    @click=${() => {
                      // No native confirm(): the model writes the copy. The action
                      // id goes to the host whitelist, which refuses anything that
                      // is not a navigation and shows a system notice instead.
                      if (onAction) onAction(id, { value: null });
                    }}>
              ${label}
            </button>
          </div>
        `;
      })}
    </div>
  `;
}
