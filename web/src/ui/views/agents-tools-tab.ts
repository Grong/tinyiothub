import { html, nothing, type TemplateResult } from "lit";
import type { AgentsState } from "../controllers/agents.js";
import type { ToolCatalogEntry, ToolCatalogGroup } from "../types.js";
import { attachModalShell } from "../shared/modal-shell.js";

const DANGEROUS_TOOLS = new Set(["device_delete", "workspace_delete", "agent_delete", "batch_delete"]);

type BulkKind = "enable" | "disable";

/** 宿主是 async：批量操作必须等每个开关落库并逐个汇总失败，不能静默吞错 */
type ToggleTool = (name: string, enabled: boolean) => void | Promise<void>;

/**
 * 「全部启用 / 全部禁用」确认弹层（命令式 DOM：不受宿主重绘影响）。
 * 确认后逐个调用 onToggleTool，失败项汇总在弹层内展示。
 */
function openBulkConfirm(
  kind: BulkKind,
  entries: Array<{ tool: ToolCatalogEntry }>,
  onToggleTool: ToggleTool,
): void {
  const verb = kind === "enable" ? "启用" : "禁用";
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";

  const box = document.createElement("div");
  box.className = "modal-box";

  const header = document.createElement("div");
  header.className = "modal-header";
  const title = document.createElement("h3");
  title.textContent = `确认全部${verb}`;
  const closeBtn = document.createElement("button");
  closeBtn.className = "modal-close";
  closeBtn.setAttribute("aria-label", "关闭");
  closeBtn.textContent = "×";
  header.append(title, closeBtn);

  const body = document.createElement("div");
  body.className = "modal-body";
  const desc = document.createElement("p");
  desc.className = "modal-desc";
  desc.textContent = `将${verb}当前筛选下的 ${entries.length} 个工具，立即生效。`;
  body.append(desc);

  const dangerous = entries.filter(({ tool }) => DANGEROUS_TOOLS.has(tool.id));
  if (dangerous.length > 0) {
    const warning = document.createElement("p");
    warning.className = "modal-warning";
    const names = dangerous.slice(0, 5).map(({ tool }) => tool.label || tool.id);
    warning.textContent = `其中 ${dangerous.length} 个是危险工具（${names.join("、")}${dangerous.length > 5 ? " 等" : ""}），${verb}后 Agent 可直接调用。`;
    body.append(warning);
  }

  const status = document.createElement("div");
  status.className = "form-error";
  status.setAttribute("role", "alert");
  status.hidden = true;
  body.append(status);

  const footer = document.createElement("div");
  footer.className = "modal-footer";
  const cancelBtn = document.createElement("button");
  cancelBtn.className = "btn-secondary";
  cancelBtn.textContent = "取消";
  const confirmBtn = document.createElement("button");
  confirmBtn.className = "submit-btn";
  confirmBtn.textContent = `确认${verb}`;
  footer.append(cancelBtn, confirmBtn);

  box.append(header, body, footer);
  overlay.append(box);

  let detach: (() => void) | null = null;
  let closed = false;
  const close = () => {
    closed = true;
    detach?.();
    detach = null;
    overlay.remove();
  };
  closeBtn.addEventListener("click", close);
  cancelBtn.addEventListener("click", close);

  confirmBtn.addEventListener("click", async () => {
    confirmBtn.disabled = true;
    cancelBtn.disabled = true;
    const failures: string[] = [];
    for (const { tool } of entries) {
      if (closed) return;
      try {
        await Promise.resolve(onToggleTool(tool.id, kind === "enable"));
      } catch (error) {
        failures.push(`${tool.label || tool.id}：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (closed) return;
    if (failures.length === 0) {
      close();
      return;
    }
    status.hidden = false;
    status.textContent = `成功 ${entries.length - failures.length} 个，失败 ${failures.length} 个：`;
    const list = document.createElement("ul");
    for (const failure of failures) {
      const item = document.createElement("li");
      item.textContent = failure;
      list.append(item);
    }
    body.append(list);
    confirmBtn.remove();
    cancelBtn.disabled = false;
    cancelBtn.textContent = "关闭";
  });

  document.body.append(overlay);
  detach = attachModalShell(box, { label: `确认全部${verb}`, onClose: close });
}

export function renderToolsTab(
  state: AgentsState,
  searchFilter: string,
  onSearchChange: (v: string) => void,
  onToggleTool: ToggleTool,
): TemplateResult {
  if (state.toolsCatalogLoading) {
    return html`<div class="callout info">加载工具目录...</div>`;
  }

  const groups = state.toolsCatalog || [];
  const filter = searchFilter.toLowerCase();
  const toolEntries: Array<{ section: ToolCatalogGroup; tool: ToolCatalogEntry }> = [];

  let totalCount = 0;
  let filteredCount = 0;
  for (const group of groups) {
    for (const tool of group.tools || [] as ToolCatalogEntry[]) {
      totalCount++;
      if (!filter || (tool.label || tool.id || "").toLowerCase().includes(filter) || (tool.description || "").toLowerCase().includes(filter)) {
        filteredCount++;
        toolEntries.push({ section: group, tool });
      }
    }
  }

  if (!groups.length) {
    return html`<div class="callout info">暂无可用工具</div>`;
  }

  return html`
    <section class="card">
      <div class="row" style="justify-content: space-between; flex-wrap: wrap;">
        <div style="min-width: 0;">
          <div class="card-title">工具访问</div>
          <div class="card-sub">
            为当前 Agent 配置可使用的工具。开关即时生效。
            <span class="mono">${filteredCount}/${totalCount}</span> 个工具已加载。
          </div>
        </div>
        <div class="row" style="gap: 8px; flex-wrap: wrap;">
          <button class="btn btn--sm" @click=${() => openBulkConfirm("enable", toolEntries, onToggleTool)}>全部启用</button>
          <button class="btn btn--sm" @click=${() => openBulkConfirm("disable", toolEntries, onToggleTool)}>全部禁用</button>
        </div>
      </div>

      <div class="filters" style="margin-top: 14px;">
        <div class="field" style="flex: 1;">
          <input
            type="text"
            .value=${searchFilter}
            @input=${(e: Event) => onSearchChange((e.target as HTMLInputElement).value)}
            placeholder="搜索工具名称或描述..."
          />
        </div>
        <span class="muted">${filteredCount} 个结果</span>
      </div>

      <div class="agent-tools-grid" style="margin-top: 20px;">
        ${groups.map((group) => {
          const filtered = (group.tools || []).filter((t: ToolCatalogEntry) =>
            !filter || (t.label || t.id || "").toLowerCase().includes(filter) || (t.description || "").toLowerCase().includes(filter)
          );
          if (!filtered.length) return nothing;

          return html`
            <div class="agent-tools-section">
              <div class="agent-tools-header">
                ${group.label}
                ${group.source === "plugin" && group.pluginId
                  ? html`<span class="agent-pill" style="margin-left: 8px;">plugin:${group.pluginId}</span>`
                  : nothing}
              </div>
              <div class="agent-tools-list">
                ${filtered.map((tool) => {
                  const enabled = tool.enabled ?? true;
                  return html`
                    <div class="agent-tool-row ${DANGEROUS_TOOLS.has(tool.id) ? 'agent-tool-item--danger' : ''}">
                      <div>
                        <div class="agent-tool-title mono">${tool.label || tool.id}</div>
                        <div class="agent-tool-sub">${tool.description || ""}</div>
                        <div style="display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px;">
                          ${tool.source === "plugin" ? html`<span class="agent-pill">plugin:${tool.pluginId || ""}</span>` : nothing}
                          ${tool.source === "core" ? html`<span class="agent-pill">core</span>` : nothing}
                          ${tool.optional ? html`<span class="agent-pill muted">optional</span>` : nothing}
                          ${DANGEROUS_TOOLS.has(tool.id) ? html`<span class="agent-pill warn">dangerous</span>` : nothing}
                        </div>
                      </div>
                      <label class="cfg-toggle">
                        <input
                          type="checkbox"
                          .checked=${enabled}
                          @change=${(e: Event) => onToggleTool(tool.id, (e.target as HTMLInputElement).checked)}
                        />
                        <span class="cfg-toggle__track"></span>
                      </label>
                    </div>
                  `;
                })}
              </div>
            </div>
          `;
        })}
      </div>
    </section>
  `;
}
