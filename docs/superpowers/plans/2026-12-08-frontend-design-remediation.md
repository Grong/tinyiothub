# 前端设计评审整改实施计划（web/）

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 2026-12-08 前端设计评审发现的约 40 项问题全部落地：先修「看得见的破损」（按钮 / 状态点 / 对比度 / 字号），再修安全关键的 Agent 接管链路（审批 / 权限 / A2UI / 回读），然后统一交互约定（列表状态 / 弹层 / 确认 / URL 状态 / 反馈），最后清理令牌体系、图标、移动端与国际化基础。

**Architecture:** 四阶段推进，阶段内按「文件所有权」拆分任务并行；每个任务只改自己列出的文件。令牌先行：阶段 1 在 `base.css` 定义所有新令牌，后续任务只消费不改名。共享模块（`modal-shell` / `format` / `list-states.css`）先于使用方创建。

**Tech Stack:** Lit 3 + TypeScript + Vite 7；样式为全局 CSS（多数组件 `createRenderRoot(){return this}`，少数 Shadow DOM）；测试 vitest（jsdom）+ `lit` 的 `render`；静态检查 `tsc --noEmit` / `eslint` / `prettier`。

**Spec:** 本计划即规范（评审结论已内联到各任务）。无独立 spec 文件；`web/DESIGN_SYSTEM.md` 与根 `DESIGN.md` 是既有设计基准，与本计划冲突时以本计划为准，并在同一任务里更新文档。

## Global Constraints

- 工作目录 `/Users/chenguorong/code/my/tinyiothub`，前端在 `web/`。当前分支 `feat/context-metering-p0`，**不新建分支、不推送、不开 PR**。
- **实现者不执行任何 git 写操作**（不 `add` / `commit` / `stash` / `checkout` / `restore`）。提交由控制器在每个 wave 末尾按文件清单执行。
- 工作区有用户未提交改动，本轮不得触碰：`apps/cloud/src/domains/alarm/**`、`apps/cloud/src/domains/mcp/tools/alarm_mcp.rs`、`web/src/ui/tool-views/misc-views.ts` 与 `web/src/ui/tool-views/tool-views.test.ts` 中**已有的那两处改动**（`alarmActionView` 的 `alreadyAcknowledged` 分支及其测试）。允许在同一文件的其他区域改动；控制器提交时会用补丁过滤掉用户的那两处。
- 不改后端（`apps/**`、`crates/**`）、不改 `web/e2e/**`、不改 `.github/**`、不改 `web/package.json`（不新增依赖）。
- 守卫 `scripts/guards/legacy-writers.sh` 禁止前端新增手写状态 / 工具白名单（变量名命中 `const associatedTools|toolEvents|readOnlyTools|eventTitles|taskStatusLabels|taskStatusTones|taskStatuses|jobStates|approvalStates|terminalTasks|pausableStatuses|cancellableStatuses|terminalStatuses`）。状态文案只能在 `web/src/ui/components/global-hud.ts` 与 `web/src/ui/chat/timeline-render.ts` 里单点维护，其他文件 import 复用，**不新建第三个文案表文件**。
- 组件内禁止 `fetch()`（走 `web/src/api/`）；路由跳转用 `navigate()` 或 `history.pushState` + 事件，不用 `window.location`。
- CSS 令牌优先：颜色、字号、间距、圆角、阴影一律用 `var(--*)`；新增硬编码值必须同时在 `base.css` 加令牌。
- 界面文案保持中文；不引入英文标签（`Add Gateway` 这类已有英文不算新引入，但本轮会修）。
- 可访问性：新增可交互元素必须是 `<button>` / `<a>` 或带 `role` + `tabindex` + 键盘处理；图标按钮必须有 `aria-label`。
- 验证命令（实现者只用这些，**不要跑 `vite build` / `pnpm build`**，构建产物由控制器在 wave 末统一跑）：
  - 类型：`cd web && npx tsc --noEmit`
  - 单测：`cd web && npx vitest run <测试文件路径>`
  - lint：`cd web && npx eslint <改动的文件>`
  - 格式：`cd web && npx prettier --check <改动的文件>`（不通过就 `--write` 自己改的文件）
- 每个任务只改「Files」列出的文件；需要新文件时用计划给定的路径，不要自行拆分或新建目录。
- 不做计划外的重构：不顺手改命名、不删「看起来没用」的代码（死代码清理只在 Task 4.6 做）。

## Review Focus

| 可能咬人的输入 | 期望行为 | 覆盖任务 |
|---|---|---|
| 用户在浅色主题下打开任意页 | 链接 / 选中导航 / 语义色文字对比度 ≥ 4.5:1；主按钮文字在整条品牌渐变上 ≥ 4.5:1 | Task 1.3 |
| 访问过工单页后回到其他页 | 全站按钮外观不变（tickets.css 不再泄漏全局 `.btn`） | Task 1.1 |
| 概览页有告警 | 「最近告警」每行左侧的严重度圆点可见（红 / 橙 / 青） | Task 1.2 |
| 会话里有待审批项，用户往上翻历史 | 待审批卡片仍吸顶可见；点「跳到最新」能回到底部 | Task 2.2 |
| 审批请求对应的 turn 已取消 / 服务重启（decide 返回 404 / 409） | 卡片明确显示「审批已失效，未执行任何操作」，不显示「已处理」 | Task 2.1 |
| 用户把某会话单独设为只读，刷新页面 | 会话保持只读，不被工作区策略覆盖 | Task 2.2 |
| 模型在 A2UI 里输出「紧急停机」按钮 | 不会直接产生设备动作；未知 functionId 被拒绝并给出提示 | Task 2.2 |
| 设备写动作成功 | 工具卡显示回读事实（已回读确认 / 已提交未回读）与目标设备 | Task 2.4 |
| 用户搜索用户列表时连续输入 | 输入框不消失、焦点不丢、能输入多个字符 | Task 3.1 |
| 工单接口 500 | 显示错误条 + 重试，不显示「Agent 都搞定了」 | Task 3.1 |
| 定时任务保存成功 | 弹窗直接关闭，不弹「放弃未保存的更改」 | Task 3.2 |
| 在 `/things/:id` 按浏览器后退 | 回到列表，筛选 / 分页 / 视图模式保持 | Task 3.5 |
| 键盘用户打开任意模态框 | Esc 可关、Tab 不跑到背景、关闭后焦点回到触发元素 | Task 3.0 / 3.1 / 3.2 / 3.3 |
| 读屏用户操作失败 | toast 通过 `aria-live` 播报；登录页的 toast 也能显示 | Task 3.4 |
| 手机（390px）打开告警页 | 表格可横向滚动、「确认 / 解决」可达；页面标题可见；导航可发现 | Task 4.3 |
| 触屏设备上长按物卡片 | 编辑 / 删除按钮可见可点（不再 hover-only） | Task 4.3 |
| 英文浏览器打开应用 | `lang` 与实际语言一致；不缺 key 时不显示点分 key | Task 4.5 |

---

## Phase 1 · 视觉破损（纯 CSS + 令牌）

### Task 1.1: 按钮变体归位

**Files:**
- Modify: `web/src/styles/components/buttons.css`
- Modify: `web/src/styles/components/forms.css`（删除 `:root[data-theme="light"] .btn*` 整段，约 600-618 行）
- Modify: `web/src/styles/components/agents.css`（删除 1716-1731 的 `!important` 复位块）
- Modify: `web/src/styles/base.css`（新增 `:where(button:not(.unstyled)) { border: none; }`）
- Modify: `web/src/ui/views/tickets.css`（把全局 `.btn` / `.btn--primary` / `.btn--ghost` 限定到 `.tickets-page`，并把 `--surface` / `--bg-soft` 换成令牌）
- Create: `web/src/styles/css-test-utils.ts`（非测试模块，导出测试辅助）
- Test: `web/src/styles/styles.test.ts`（新建，Task 1.1 创建；Task 1.2 / 1.3 / 1.5 往这个文件追加断言）

**Interfaces:**
- Produces: `web/src/styles/css-test-utils.ts` 导出 `readCss(relPath): string`、`parseTopLevelRules(css): Array<{ selector: string; body: string }>`、`listCssFiles(): string[]`（只做顶层规则切分，够用即可，不引入依赖）。后续 Task 1.2 / 1.3 / 1.5 / 4.1 / 4.3 / 4.6 的测试都从这里 import，**不要 import `styles.test.ts`**（vitest 会把被 import 的测试再跑一遍）。
- Produces: `buttons.css` 中 `.btn--primary` / `.btn--ghost` / `.btn--outline` / `.btn--secondary` / `.btn--danger` / `.btn--active` / `.btn--xs` / `.btn--lg` 的定义（`.btn--sm` / `.btn--icon` 已存在，保留）。

- [ ] **Step 1: 写失败测试**

在 `web/src/styles/styles.test.ts` 里断言：
- `buttons.css` 顶层存在选择器 `.btn--primary`，其 body 含 `var(--accent-gradient)`；
- `buttons.css` 顶层存在 `.btn--ghost`，其 body 的 `background` 为 `transparent`；
- `tickets.css` 中不存在未限定作用域的 `.btn` / `.btn--primary` / `.btn--ghost` 规则（选择器必须以 `.tickets-page` 开头）；
- `tickets.css` 不再出现 `var(--surface` 与 `var(--bg-soft`；
- `agents.css` 与 `forms.css` 中不再出现 `!important` 的 `.btn` / `button` 规则。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/styles/styles.test.ts`
Expected: FAIL（规则尚不存在 / 仍泄漏）。

- [ ] **Step 3: 在 `buttons.css` 定义 BEM 变体**

以现有 `.btn.primary`（125-130 行）为蓝本，新增（`.btn.primary` 保留为别名，避免破坏 9 处 `class="btn primary"`）：
- `.btn--primary, .btn.primary`：`background: var(--accent-gradient); color: var(--primary-foreground); box-shadow: 0 2px 10px var(--accent-glow);`；hover 用 `--accent-gradient-soft` + `0 4px 16px var(--accent-glow-strong)`；
- `.btn--ghost`：`background: transparent; box-shadow: none;`；hover `background: var(--bg-hover)`；
- `.btn--outline`：`background: transparent; border: 1px solid var(--border-strong);`；
- `.btn--secondary`：`background: var(--secondary); color: var(--secondary-foreground);`；
- `.btn--danger`：`background: var(--danger-subtle); color: var(--danger-text);`；
- `.btn--active`：`background: var(--accent-subtle); color: var(--accent-text);`；
- `.btn--xs`：`padding: 4px var(--space-2); font-size: var(--text-2xs);`；`.btn--lg`：`padding: 11px var(--space-5); font-size: var(--text-base);`。
- 变体定义放在 `.btn` 基础规则之后，顺序为 base → 尺寸（sm/xs/lg/icon）→ 语义（primary/secondary/ghost/outline/danger/active）。
- `btn--danger-text`（`views/shared.css`）与 `btn--success-text`（`views/monitoring.css`）已存在，不要搬动。
- 只在一个视图里使用且属于该视图语义的变体（`btn--create` / `btn--bound` / `btn--unbound` / `btn--edit-card` / `btn--edit` / `btn--arrow`）先 grep 确认：若全仓库无定义，则在 `buttons.css` 补最小定义（透明底 + 文字色 + hover 底色）；若只有某视图用且该视图 CSS 已有定义，保持原样并在报告里列出。

- [ ] **Step 4: 删除覆盖与泄漏**

- `forms.css`：删除 `:root[data-theme="light"] .btn` / `.btn:hover` / `.btn.active` / `.btn.primary` 整段（600-618）。亮色主题走同一套令牌（`DESIGN_SYSTEM.md` §5.3）。
- `agents.css`：删除 `.btn, button:not(.unstyled) { border: none !important; border-radius: … !important; }`、`.btn.primary, button.primary { box-shadow: … !important; }`、`.btn:hover:not(:disabled), … { box-shadow: … !important; }`。在 `base.css` 的 `button, input, textarea, select { font: inherit; color: inherit; }` 附近加 `:where(button:not(.unstyled)) { border: none; }`（用 `:where()` 保持特异性为 0，让 `.btn--outline` 的边框能生效）。
- `tickets.css`：把 `.btn` / `.btn--primary` / `.btn--ghost` 三条规则的选择器改为 `.tickets-page .btn` 等；`var(--surface, #fff)` → `var(--card)`；`var(--bg-soft, #f9fafb)` → `var(--bg-elevated)`；`--ticket-open/doing/done/closed` 改为 `var(--warn)` / `var(--warn-muted)` / `var(--ok)` / `var(--muted)`；`.resolve__error` 的 `#b91c1c` → `var(--danger-text)`。

- [ ] **Step 5: 运行测试 + 类型 + lint**

Run: `cd web && npx vitest run src/styles/styles.test.ts && npx eslint src/styles/styles.test.ts && npx prettier --check src/styles/styles.test.ts src/styles/components/buttons.css src/styles/components/forms.css src/styles/components/agents.css src/styles/base.css src/ui/views/tickets.css`
Expected: 测试 PASS；eslint 无 error；prettier 通过（不通过就 `--write`）。

- [ ] **Step 6: 报告**

报告里列出：`btn--*` 全量使用清单与定义位置对照表；`tickets.css` 改动前后；未处理的变体及原因。

---

### Task 1.2: 状态点与光晕修复

**Files:**
- Modify: `web/src/styles/views/shared.css`（2-28 行 `.status-dot` 块；267-273 行 `.history-chart-container canvas`）
- Modify: `web/src/styles/base.css`（新增 `--ok-glow-color` / `--warn-glow-color` / `--danger-glow-color` / `--accent-glow-color` 颜色令牌）
- Modify: `web/src/styles/components/buttons.css`（272、289 行 toggle 光晕）
- Modify: `web/src/styles/views/cron.css`（333、338 行）
- Test: `web/src/styles/styles.test.ts`

**Interfaces:**
- Consumes: `readCss` / `parseTopLevelRules`（Task 1.1）。
- Produces: `--ok-glow-color: rgba(34, 197, 94, 0.5)`（亮色 `rgba(22, 163, 74, 0.5)`）、`--warn-glow-color: rgba(245, 158, 11, 0.5)`、`--danger-glow-color: rgba(239, 68, 68, 0.5)`、`--accent-glow-color: rgba(0, 152, 255, 0.5)`。

- [ ] **Step 1: 写失败测试**

在 `styles.test.ts` 追加断言：
- `shared.css` 顶层存在 `.status-dot`，body 含 `border-radius: 50%`；顶层存在 `.status-dot--success` / `--warning` / `--danger` / `--glow` 四条规则；
- 全仓库 `src/styles/**/*.css` 中不存在 `box-shadow` 值里直接引用 `--ok-glow-sm` / `--warn-glow-sm` / `--danger-glow-sm` / `--accent-glow-sm` / `--info-glow-sm` 的声明（这些是完整阴影，不能当颜色拼）。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/styles/styles.test.ts`
Expected: FAIL。

- [ ] **Step 3: 修 `.status-dot`**

把 4 个变体移出 `.status-dot` 声明块，块内只留 `width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0;`。变体各自独立成规则：
- `--glow`：`background: var(--accent-gradient); box-shadow: 0 0 8px var(--accent-glow-color); animation: pulse-glow 2s ease-in-out infinite;`
- `--success`：`background: linear-gradient(135deg, #00d4ff 0%, var(--ok) 100%); box-shadow: 0 0 8px rgba(0, 212, 255, 0.5); animation: pulse-glow 2s ease-in-out infinite;`
- `--warning`：`background: linear-gradient(135deg, var(--warn) 0%, var(--danger) 100%); box-shadow: 0 0 8px var(--warn-glow-color);`
- `--danger`：`background: linear-gradient(135deg, var(--danger) 0%, #dc2626 100%); box-shadow: 0 0 8px var(--danger-glow-color);`
- 同文件 267-273 行 `.history-chart-container` 里的 `canvas { width: 100%; height: 100%; }` 同样移出为独立规则。
- 保留 `shared.css` 里 `.status-dot--sm` / `.status-dot--stale`（在 `devices.css`）不动。

- [ ] **Step 4: 修 6 处非法 box-shadow**

`buttons.css:272`、`:289`（toggle 开态）、`shared.css:19`、`:24`（已被 Step 3 覆盖）、`cron.css:333`、`:338`：把 `var(--*-glow-sm)` 换成对应的 `var(--*-glow-color)`。`core.css:259/265/271` 用的是 `box-shadow: var(--*-glow-sm)`（整体作为阴影），合法，不动。

- [ ] **Step 5: 运行测试 + lint + prettier**

Run: `cd web && npx vitest run src/styles/styles.test.ts && npx eslint src/styles/styles.test.ts && npx prettier --check src/styles/views/shared.css src/styles/base.css src/styles/components/buttons.css src/styles/views/cron.css`
Expected: PASS。

- [ ] **Step 6: 报告**

说明 `.status-dot` 修复前后浏览器解析结果（可用 `node -e` + 简单括号扫描，或直接贴测试输出）。

---

### Task 1.3: 对比度令牌与文字色分离

**Files:**
- Modify: `web/src/styles/base.css`（暗 / 亮两套令牌）
- Modify: `web/src/styles/layout.css`（`.nav-item.active`、`.nav-item__badge` 用 `--accent-text`）
- Modify: `web/src/styles/components/buttons.css`（`.btn.active`、`.btn.danger`、`.btn.success`、`.btn.warning` 文字色）
- Modify: `web/src/styles/components/core.css`（`.tag-pill.danger` 等语义文字色）
- Modify: `web/src/styles/components/forms.css`（输入框边框用 `--border-input`）
- Test: `web/src/styles/styles.test.ts`

**Interfaces:**
- Produces（令牌名与值，后续任务与 Task 4.x 只消费不改名）：

```css
/* :root（暗） */
--muted: #9a9aa3;            /* card 上 6.1:1 */
--muted-foreground: var(--muted);
--muted-strong: #8b8b94;     /* card 上 5.1:1 */
--accent-text: #0098FF;      /* card 上 5.7:1 */
--ok-text: #22c55e; --warn-text: #f59e0b; --danger-text: #ef4444; --info-text: #3b82f6;
--border-input: #6b6b76;     /* card 上 ≈3.5:1 */
--primary-foreground: #0b1220;   /* 深色文字压在品牌渐变上：青端 10.6:1 / 中站 6.2:1 / 紫端 4.45:1 */

/* :root[data-theme="light"] */
--muted: #63636b;            /* 白上 5.95:1 */
--muted-strong: #52525b;
--accent-text: #0066CC;      /* 白上 5.56:1 */
--ok-text: #15803d; --warn-text: #b45309; --danger-text: #b91c1c; --info-text: #1d4ed8;
--border-input: #8f8f99;     /* 白上 ≈3.2:1 */
--primary-foreground: #0b1220;
```

- [ ] **Step 1: 写失败测试**

在 `styles.test.ts` 追加一个 WCAG 对比度计算函数（相对亮度公式）与断言：
- 暗色：`--muted` on `--card` ≥ 4.5；`--muted-strong` on `--card` ≥ 4.5；`--accent-text` / `--ok-text` / `--warn-text` / `--danger-text` / `--info-text` on `--card` ≥ 4.5；`--border-input` on `--card` ≥ 3；`--primary-foreground` on `#00d4ff` / `#0098FF` / `#7b61ff` 均 ≥ 4.5。
- 亮色：同样五组文字色 on `#ffffff` ≥ 4.5；`--border-input` on `#ffffff` ≥ 3；`--primary-foreground` 同上。
- 断言从 `base.css` 文本里解析令牌值（正则 `--name:\s*(#[0-9a-fA-F]{3,8})`），不要把期望值写死成常量——这样以后改令牌值测试会跟着走。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/styles/styles.test.ts`
Expected: FAIL（当前 `--muted` 3.57:1 等）。

- [ ] **Step 3: 改令牌**

按 Interfaces 的值改 `base.css` 的 `:root` 与 `:root[data-theme="light"]`。`--primary-foreground` 在两个主题都设为 `#0b1220`（品牌渐变上白字在青端只有 1.77:1）。`--accent-foreground` 不动（它被用在 `--accent-subtle` 底色的徽章上，Task 2.1 会单独处理审批按钮）。

- [ ] **Step 4: 把「文字态」切到文字色令牌**

- `base.css`：`a { color: var(--accent-text); }`；
- `layout.css`：`.nav-item.active` 的 `color`、`.nav-item__badge` 的 `color` → `var(--accent-text)`；
- `buttons.css`：`.btn.active` → `--accent-text`；`.btn.danger` / `.btn.success` / `.btn.warning` 的文字色 → `--danger-text` / `--ok-text` / `--warn-text`；
- `core.css` / `views/shared.css` 中 `.tag-pill.danger` 等语义文字色 → 对应 `*-text`；
- `forms.css`：`.form-input` / `.field input` / `select` / `textarea` 的边框色 → `var(--border-input)`（1px），focus 保持 `0 0 0 3px var(--accent-subtle)`。
- 不要改 `--accent` / `--ok` / `--warn` / `--danger` / `--info` 本身（它们继续用于填充、光晕、图标、焦点环）。

- [ ] **Step 5: 运行测试 + lint + prettier**

Run: `cd web && npx vitest run src/styles/styles.test.ts && npx prettier --check src/styles/base.css src/styles/layout.css src/styles/components/buttons.css src/styles/components/core.css src/styles/components/forms.css src/styles/views/shared.css`
Expected: PASS。

- [ ] **Step 6: 报告**

贴出测试里的对比度表格（暗 / 亮 × 各令牌），以及被切换到 `*-text` 的选择器清单。

---

### Task 1.4a: 字号与字距令牌定义（Wave 1）

**Files:**
- Modify: `web/src/styles/base.css`（令牌 + `body` / 标题字距）
- Test: `web/src/styles/styles.test.ts`（追加）

**Interfaces:**
- Produces: `--text-2xs … --text-display`、`--tracking-display / --tracking-tight / --tracking-label`（值见下）。Phase 2 / 3 的任务会直接引用这些令牌，所以本任务必须先落地。

- [ ] **Step 1: 写失败测试**

断言 `base.css` 定义了 9 个字号令牌与 3 个字距令牌，且 `body` 的 `font` 简写用 `var(--text-base)`。

- [ ] **Step 2: 运行测试确认失败** — `cd web && npx vitest run src/styles/styles.test.ts` → FAIL。

- [ ] **Step 3: 加令牌**

```css
--text-2xs: 11px; --text-xs: 12px; --text-sm: 13px; --text-base: 14px;
--text-lg: 15px; --text-xl: 18px; --text-2xl: 24px; --text-3xl: 32px; --text-display: 48px;
--tracking-display: -0.03em; --tracking-tight: -0.02em; --tracking-label: 0.04em;
```

`body { font: 400 var(--text-base)/1.55 var(--font-body); }`；`h1, h2, h3, .page-title` 的 `letter-spacing` → `var(--tracking-display)`；`.stat-value, .stat-card__value, …` → `var(--tracking-tight)`。

- [ ] **Step 4: 运行测试 + prettier** — PASS。

- [ ] **Step 5: 报告** — 贴出令牌清单。

---

### Task 1.4b: 字号与字距机械替换（Wave 1 之后单独执行）

**Files:**
- Modify: `web/src/styles/**/*.css`（全部 `font-size` / `letter-spacing` 裸值）
- Modify: `web/src/ui/**/*.ts`（组件内联 `font-size:` / `letter-spacing:`，约 104 处，不含 `*.test.ts`）
- Test: `web/src/styles/styles-fontsize.test.ts`（新建）

**Interfaces:**
- Consumes: `readCss` / `listCssFiles`（`css-test-utils.ts`）、Task 1.4a 的令牌。

**Interfaces:**
- Produces:

```css
--text-2xs: 11px; --text-xs: 12px; --text-sm: 13px; --text-base: 14px;
--text-lg: 15px; --text-xl: 18px; --text-2xl: 24px; --text-3xl: 32px; --text-display: 48px;
--tracking-display: -0.03em; --tracking-tight: -0.02em; --tracking-label: 0.04em;
```

映射规则（就近取档，**不允许低于 11px**）：8 / 8.5 / 9 / 9.5 / 10 / 10.5 / 11 → `--text-2xs`；12 / 12.5 → `--text-xs`；13 → `--text-sm`；14 → `--text-base`；15 / 16 / 17 → `--text-lg` / `--text-xl`（16、17 → `--text-xl`）；18 / 20 / 22 → `--text-xl`；24 / 26 / 28 → `--text-2xl`；32 / 36 / 42 → `--text-3xl`；48 及以上 → `--text-display`。
`letter-spacing`：`0` 保持；`-0.03em` → `--tracking-display`；`-0.02em` / `-0.01em` → `--tracking-tight`；`0.03em` / `0.04em` / `0.05em` / `0.5px` / `0.3px` → `--tracking-label`（像素值一律换成 `0.04em`）。

- [ ] **Step 1: 写失败测试**

在 `styles-fontsize.test.ts`：
- `src/styles/**/*.css` 与 `src/ui/**/*.ts`（排除 `*.test.ts`）中不存在 `font-size` 裸 `px` 值（允许 `var(--text-*)`，允许 `font-size: 0`、`100%`、`inherit`、`1em` 等非 px 值），也不存在小于 11px 的 px 值；
- 不存在 `letter-spacing` 裸 `px` 值。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/styles/styles-fontsize.test.ts`
Expected: FAIL。

- [ ] **Step 3: 机械替换**

映射规则（就近取档，**不允许低于 11px**）：8 / 8.5 / 9 / 9.5 / 10 / 10.5 / 11 → `--text-2xs`；12 / 12.5 → `--text-xs`；13 → `--text-sm`；14 → `--text-base`；15 → `--text-lg`；16 / 17 / 18 / 20 / 22 → `--text-xl`；24 / 26 / 28 → `--text-2xl`；32 / 36 / 42 → `--text-3xl`；48 及以上 → `--text-display`。
`letter-spacing`：`0` 保持；`-0.03em` → `--tracking-display`；`-0.02em` / `-0.01em` → `--tracking-tight`；`0.03em` / `0.04em` / `0.05em` / `0.5px` / `0.3px` → `--tracking-label`（像素值一律换成 `0.04em`）。

- 用脚本（`node -e`，不要提交脚本）对 `src/styles/**/*.css` 与 `src/ui/**/*.ts` 做正则替换：`font-size:\s*(\d+(\.\d+)?)px` → 映射后的 `var(--text-*)`；`letter-spacing:\s*-?[\d.]+(px|em)` → 映射后的 `var(--tracking-*)`（`0` 除外）。
- 替换后人工抽查 5 个文件（`chat/codex.css`、`views/story.css`、`views/story-map.css`、`components/agents.css`、`ui/chat/approval-card.ts`），确认没有把 `font-size` 写进 `calc()` 之类的地方被误改；若出现 `calc(… var(--text-xs) …)` 这类不合理结果，改回具体 px 并在报告里列出。
- `src/ui/**/*.ts` 里内联 style 字符串中的 `font-size` 同样替换（light DOM 与 Shadow DOM 都能用全局令牌，CSS 自定义属性穿透 Shadow DOM）。
- **本任务必须在没有其他代理同时改文件的时段单独执行**（Wave 1 全部结束后、Wave 2 开始前）。

- [ ] **Step 4: 运行测试 + 类型 + lint + prettier**

Run: `cd web && npx vitest run src/styles/styles-fontsize.test.ts && npx tsc --noEmit && npx prettier --check "src/styles/**/*.css" "src/ui/**/*.ts"`
Expected: PASS；`tsc` 无新增错误；prettier 通过（不通过就 `--write` 改动文件）。

- [ ] **Step 5: 报告**

给出：替换总数（按文件 Top 10）、被提升到 11px 的数量、异常项。

---

### Task 1.5: 焦点环改为 outline

**Files:**
- Modify: `web/src/styles/base.css`（528-531 行 `:focus-visible`；新增 `forced-colors` 块）
- Modify: `web/src/styles/utilities.css`（498-501 行 `*:focus-visible`）
- Test: `web/src/styles/styles.test.ts`

- [ ] **Step 1: 写失败测试**

断言 `base.css` 的 `:focus-visible` 规则使用 `outline`（含 `outline-offset`），且存在 `@media (forced-colors: active)` 块；`utilities.css` 不再有 `*:focus-visible { … box-shadow … }`。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/styles/styles.test.ts`
Expected: FAIL。

- [ ] **Step 3: 改焦点指示**

`base.css`：

```css
:is(a, button, input, select, textarea, summary, [tabindex]):focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 2px;
}
@media (forced-colors: active) {
  :focus-visible { outline: 2px solid Highlight; }
}
```

删除 `outline: none; box-shadow: var(--focus-ring);` 的旧写法；`utilities.css` 的 `*:focus-visible` 块删除（`--focus-ring` / `--focus-glow` 令牌保留给其他组件用）。原因：`box-shadow` 版焦点环会被 `.btn.primary`（0,2,0）这类类级 `box-shadow` 覆盖，且在 Windows 高对比度模式下不渲染。

- [ ] **Step 4: 运行测试 + prettier**

Run: `cd web && npx vitest run src/styles/styles.test.ts && npx prettier --check src/styles/base.css src/styles/utilities.css`
Expected: PASS。

- [ ] **Step 5: 报告**

列出仍在自己组件里用 `box-shadow` 做焦点指示的位置（grep `focus-visible` 于 `src/ui/**/*.ts`），只列出不改。

---

## Phase 2 · 安全关键交互（Agent 接管链路）

### Task 2.1: 审批卡与提问卡重做

**Files:**
- Modify: `web/src/ui/chat/approval-card.ts`
- Modify: `web/src/ui/chat/approval-copy.ts`
- Modify: `web/src/ui/chat/question-card.ts`
- Modify: `web/src/styles/chat/codex.css`（只改 `.approval-*` / `.question-*` / `.card` 相关规则）
- Test: `web/src/ui/chat/approval-card.test.ts`（新建）、`web/src/ui/chat/question-card.test.ts`（新建）

**Interfaces:**
- Consumes: `--danger-text` / `--warn-text` / `--text-2xs` 等令牌（Phase 1）。
- Produces: `approval-card` 的 DOM 契约——根元素 `role="alertdialog"` + `aria-modal="false"` + `aria-labelledby` 指向标题 + `aria-describedby` 指向参数区；两个按钮 `approval-deny`（左）与 `approval-approve`（右）尺寸相同、都是描边按钮，approve 用 `--accent` 描边 + `--accent-text` 文字（不用渐变实心）；`data-danger="true"` 时 approve 变为 `--danger` 描边 + `--danger-text` 文字并要求二次确认。

- [ ] **Step 1: 写失败测试**

`approval-card.test.ts`（用 `lit` 的 `render` + jsdom，参考 `src/ui/chat/timeline-render.test.ts` 的写法）：
- 渲染后根元素 `getAttribute('role') === 'alertdialog'`，且有 `aria-labelledby` 指向存在的标题元素；
- `.approval-deny` 与 `.approval-approve` 都存在，且 `deny` 在 DOM 中位于 `approve` 之前；
- 参数超过 6 行时，参数区不出现内层滚动（断言参数容器没有 `overflow: auto` 的类名 / 断言存在「展开全部参数」按钮）；
- `decide()` 遇到 404 / 409 时，卡片文案包含「未执行任何操作」，不包含「已处理」；
- 标题包含设备显示名（payload 有 `thingName` / `displayName` 时），不显示裸 `thingId`。
- `data-danger="true"` 时，第一次点击批准不会发出 `approval-decide` 事件，而是显示确认步骤；第二次点击才发出。

`question-card.test.ts`：
- 提交按钮不在滚动容器内（断言 `.footer` 不在带 `overflow-y: auto` 的 `.card` 内，或 `.footer` 为 `position: sticky`）；
- 选项组有 `role="group"` + `aria-labelledby`；
- 挂载后焦点落在第一个选项上。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/ui/chat/approval-card.test.ts src/ui/chat/question-card.test.ts`
Expected: FAIL。

- [ ] **Step 3: 改 `approval-card.ts`**

- 根元素加 `role="alertdialog"`、`aria-labelledby`、`aria-describedby`；挂载后 `firstUpdated` 里对「拒绝」按钮 `focus()`（拒绝是安全默认）；加 `aria-live="assertive"` 的状态行。
- 按钮：拒绝在前、批准在后；两者 `min-height: 36px`（触屏 `@media (pointer: coarse)` 下 44px，见 Task 4.3 统一处理，这里先写 36px）；字号从 10.5px 提到 `var(--text-xs)`；字体从 `--mono` 改为 `var(--font-body)`；拒绝 `border: 1px solid var(--border-strong); color: var(--text)`；批准 `border: 1px solid var(--accent); color: var(--accent-text); background: var(--accent-subtle)`。
- 去掉 `.summary { max-height: 132px; overflow: auto }`；参数区默认显示前 6 行，超出时显示「展开全部参数（N 行）」按钮，展开后全部显示。
- `danger` 判定：payload / 工具元数据里 `danger === true`（或工具名在 `apps/cloud/src/domains/agent/tools/catalog.rs` 标了 danger 的集合——**只读该文件**，把集合写成 `const DANGER_VIEW_KEYS` 会命中守卫吗？不会，守卫只拦那 13 个变量名；但为避免手写白名单，改为由 `approval-copy.ts` 根据 `viewKey` 前缀判断：`device.write` / `device.action` / `device.stop` / `composite.run` 视为 danger）。二次确认：第一次点击把按钮文案换成「再点一次确认执行」并在 5 秒后自动复原。
- `decide()` 的 404 / 409 分支：文案改为「该审批已失效（会话已取消或服务重启），未执行任何操作」；`done` 仍为 true 但状态样式用 warn。
- `approval-copy.ts`：标题优先用 `thingName` / `displayName` / `name`，回退到 `thingId`；动作名用已有的 `ACTION_LABELS`（没有就按 `viewKey` 映射到中文动作名，不新增英文）。

- [ ] **Step 4: 改 `question-card.ts`**

- `.footer` 移出滚动容器：把 `.card` 的滚动改为 `.card__body { max-height: min(40vh, 340px); overflow-y: auto }`，`.footer` 放在 `.card` 末尾且 `position: sticky; bottom: 0; background: var(--card)`；
- 每个选项组加 `role="group"` + `aria-labelledby` 指向问题文本 id；
- `firstUpdated` 聚焦第一个选项；
- 若 pending question 有 `expiresAt` / `deadline` 字段则显示剩余时间，没有就显示「不回答则本轮按超时继续」。

- [ ] **Step 5: 运行测试 + 类型 + lint**

Run: `cd web && npx vitest run src/ui/chat/approval-card.test.ts src/ui/chat/question-card.test.ts && npx tsc --noEmit && npx eslint src/ui/chat/approval-card.ts src/ui/chat/approval-copy.ts src/ui/chat/question-card.ts`
Expected: PASS。

- [ ] **Step 6: 报告**

贴出改动前后按钮样式对照、404/409 文案、danger 工具的 viewKey 列表。

---

### Task 2.2: 待办 dock、跳到最新、权限模式确认、A2UI 动作白名单

**Files:**
- Modify: `web/src/ui/views/chat.ts`
- Modify: `web/src/ui/chat/timeline-render.ts`
- Modify: `web/src/ui/chat/timeline-model.ts`（只在需要时）
- Modify: `web/src/ui/chat/a2ui/catalog/control-panel.ts`
- Modify: `web/src/ui/chat/a2ui/catalog/confirmation-dialog.ts`
- Modify: `web/src/styles/chat/codex.css`
- Test: `web/src/ui/views/chat.test.ts`（已存在，追加）、`web/src/ui/chat/timeline-render.test.ts`（已存在，追加）

**Interfaces:**
- Consumes: `approval-card` / `question-card` 的新 DOM 契约（Task 2.1）。
- Produces: `renderPendingDock(pendingApprovals, pendingQuestion): TemplateResult | typeof nothing` 从 `timeline-render.ts` 导出；`chat.ts` 在时间线**之外**渲染它（不依赖 `lastTurn`）。

- [ ] **Step 1: 写失败测试**

`timeline-render.test.ts` 追加：
- `renderPendingDock` 在 `pendingApprovals.length > 0` 时返回模板，且模板里包含 `approval-card`；在两者都为空时返回 `nothing`；
- `renderTimeline` 不再把 `turnActions` 作为最后一轮 footer 的一部分渲染（断言 footer 里没有 `turn-actions`）。

`chat.test.ts` 追加（参考现有测试的挂载方式）：
- 存在「跳到最新」按钮；`stickToBottom === false` 时可见，点击后 `thread.scrollTop === thread.scrollHeight`；
- 权限模式切到 `full_access` 时，第一次点击不调用 `updateWorkspacePermissionPolicy` / `updateSessionPermission`，而是显示确认；确认后才调用；
- `syncWorkspacePolicy` 不覆盖会话已有的显式模式（构造会话 `permissionMode: 'read_only'` + 工作区 `full_access`，加载后会话仍为 `read_only`）；
- `handleA2uiAction('anythingElse', {})` 不发送聊天消息；`handleA2uiAction('viewDevice', { thingId: 'x' })` 仍然跳转。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/ui/views/chat.test.ts src/ui/chat/timeline-render.test.ts`
Expected: FAIL。

- [ ] **Step 3: 待办 dock 与跳到最新**

- `timeline-render.ts`：新增导出 `renderPendingDock`；`renderTurnFooter` 去掉 `turnActions` 参数与 `.turn-actions` 容器（调用方同步改）。
- `chat.ts`：在 `.assistant-thread` 之后、composer 之前渲染 `${renderPendingDock(this.timeline.pendingApprovals, this.timeline.pendingQuestion)}`；dock 用 `position: sticky; bottom: 0`（桌面与移动一致），带「N 件等你确认」标题；把 `codex.css` 里只在 `@media (max-width: 860px)` 生效的 `.turn-actions` sticky 规则删掉，改为 `.pending-dock` 的通用规则。
- 「跳到最新」：`stickToBottom === false` 且有新内容时，在线程右下角显示胶囊按钮（文案「跳到最新」+ 未读条数），点击后 `thread.scrollTop = thread.scrollHeight` 并把 `stickToBottom` 置 true。`views/story.ts:783-785` 有可参考的实现。
- 待审批计数目前从 `fetchSessionEvents(key, 0, 200, { turns: 5 })` 的窗口重建；窗口外的审批会漏。改为：若 `SessionProjectionView`（`src/api/assistant.ts`）里没有 pending 字段，则在 `chat.ts` 额外调用一次现有的会话 projection 端点拿 pending（先读 `src/api/assistant.ts` 与 `src/api/chat.ts` 确认可用端点；**不要新增后端接口**）。若确实没有可用端点，在报告里说明并保留窗口方案 + 把窗口 `turns` 提到 20。

- [ ] **Step 4: 权限模式确认**

- `handlePermissionChange('full_access')`：第一次点击只把按钮切到「再点一次开启完全访问」状态（5 秒自动复原），第二次点击才执行；提示文案说明「完全访问会关闭逐次审批，对整个工作区生效」。
- 默认只改**会话**（`updateSessionPermission`）；工作区级策略（`updateWorkspacePermissionPolicy`）改为独立动作：只有在用户点了「同时设为工作区默认」时才调用。
- `syncWorkspacePolicy`：仅当会话没有显式模式（`session.permissionMode` 为空 / undefined）时才套用工作区策略。
- 开启后在会话线程顶部常驻横幅「完全访问已开启：设备动作不再逐次审批」+ 关闭按钮。

- [ ] **Step 5: A2UI 动作白名单**

- `handleA2uiAction`：只接受 `viewDevice` / `controlDevice`（跳转）与 `selectDevice`（等同 `viewDevice`）；其他 `functionId` 一律不发聊天消息，改为在消息流里插入一条系统提示「此操作暂不支持（functionId）」并 `console.warn`。
- `control-panel.ts`：删除 `confirm(confirmMsg)`（模型可控文案的原生弹窗）；按钮型控件点击后调用 `onAction(id, { value: null })` 并由 `handleA2uiAction` 走白名单；控件标题区加一行小字「此面板由 AI 生成，操作需经审批」。
- `confirmation-dialog.ts`：补 `role="dialog"` + `aria-label` + Esc 关闭 + 焦点归还（参考 `confirm-modal.ts` 的实现）；`confirmFunctionId` 不再直接使用，改为交给 `handleA2uiAction` 白名单。

- [ ] **Step 6: 运行测试 + 类型 + lint**

Run: `cd web && npx vitest run src/ui/views/chat.test.ts src/ui/chat/timeline-render.test.ts src/ui/chat && npx tsc --noEmit && npx eslint src/ui/views/chat.ts src/ui/chat/timeline-render.ts src/ui/chat/a2ui/catalog/control-panel.ts src/ui/chat/a2ui/catalog/confirmation-dialog.ts`
Expected: PASS。

- [ ] **Step 7: 报告**

说明 pending 数据来源（端点 / 窗口）、权限模式的状态机、A2UI 白名单后的行为。

---

### Task 2.3: HUD 等待态可区分、可点击

**Files:**
- Modify: `web/src/ui/components/global-hud.ts`
- Test: `web/src/ui/components/global-hud.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

- `waiting_for_user` 与 `working` 两种状态下，`.beacon` 的类名不同，且 `waiting_for_user` 的 `.beacon` 带 `beacon--waiting`（静态、不脉冲）；
- 状态值文案在 `waiting_for_user` 且 `pending.total > 0` 时包含数字（如「等待你 · 2」）；
- pending 读数是一个 `<a>` 或带 `role="link"` 的按钮，`href` / `data-href` 指向 `#/assistant`（有会话 key 时指向 `#/assistant/sessions/{encodeURIComponent(key)}`）；
- 状态文案仍从 `global-hud.ts` 导出（不新建文案表）。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/ui/components/global-hud.test.ts`
Expected: FAIL。

- [ ] **Step 3: 改 HUD**

- `.beacon--waiting_for_user`：`background: var(--warn)`，`animation: none`，加 1px `--warn` 外环；`.beacon--working` 保持 `--accent` 脉冲。
- `.status__value` 在等待态用 `var(--warn-text)`。
- 计数文案：`pending = questions + approvals`，`> 0` 时显示「等待你 · N」；为 0 时显示「等待你」。
- pending 读数从整条 rail 的 `<button>` 里移出，做成独立链接：有 `recentEvents` 里的会话 key 就深链到该会话，否则 `#/assistant`。
- 去掉覆盖全部可见文本的 `aria-label="展开全局状态"`（改用 `aria-labelledby` 指向状态值 + 读数容器），`aria-expanded` 补 `aria-controls`。
- 保持 `global-hud.ts` 作为 assistant 状态文案的单点来源（守卫要求），只在此文件内改文案。

- [ ] **Step 4: 运行测试 + 类型 + lint**

Run: `cd web && npx vitest run src/ui/components/global-hud.test.ts && npx tsc --noEmit && npx eslint src/ui/components/global-hud.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

贴出两种状态的样式对照与文案。

---

### Task 2.4: 写动作回读与工具视图补全

**Files:**
- Modify: `web/src/ui/tool-views/device-view.ts`
- Modify: `web/src/ui/tool-views/misc-views.ts`（**避开 `alarmActionView` 区域**）
- Modify: `web/src/ui/tool-views/registry.ts`
- Test: `web/src/ui/tool-views/tool-views.test.ts`（**只在文件末尾追加，不动用户已有用例**）

**Interfaces:**
- Consumes: `presentTool()` / `ToolView`（`registry.ts`）。
- Produces: `device.action` / `device.write` 视图在 `details` 里输出 `{ label: '回读', value: '已回读确认：<属性> <前值> → <后值>' | '已提交，未回读' }`；`device.stop` / `composite.run` 的 `title` / `summary` 含目标设备名；`watch.remove` 在 `VIEWS` 里有条目。

- [ ] **Step 1: 写失败测试**

在 `tool-views.test.ts` 末尾追加：
- `presentTool({ name: 'set_device', viewKey: 'device.write', args: { thingId: 't1', property: 'brightness', value: 80 }, result: JSON.stringify({ success: true, readback: { property: 'brightness', before: 0, after: 80 } }), status: 'ok' })` → `summary` 含「已回读」且 `details` 含「80」；
- 同样的输入但 `result` 无 `readback` → `summary` 含「未回读」；
- `presentTool({ name: 'call_device', viewKey: 'device.action', ... })` 的 `details` 含目标 `thingId` 或 `thingName`；
- `presentTool({ name: 'stop', viewKey: 'device.stop', args: { thingId: 't1' }, result: '...', status: 'ok' })` → `title` 或 `summary` 含设备标识（`t1` 或名称）；
- `presentTool({ name: 'run_composite', viewKey: 'composite.run', ... })` → `details` 含步骤数或步骤列表；
- `presentTool({ name: 'unwatch', viewKey: 'watch.remove', ... })` → 不落 `genericView`（`view.title` 不等于 `'unwatch'`）。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/ui/tool-views/tool-views.test.ts`
Expected: FAIL（新增用例失败；用户已有用例仍 PASS）。

- [ ] **Step 3: 实现**

- 先读 `apps/cloud/src/domains/agent/tools/catalog.rs` 与 `apps/cloud/src/domains/agent/session/handler.rs` 里 `tool/result` 的实际 payload 形状，确认回读字段名（可能是 `readback` / `verified` / `after` / `evidence`）；以真实字段为准，测试里的 fixture 跟着改成真实形状。
- `device-view.ts`：`deviceActionView` / `deviceWriteView` 成功时 `summary` 区分「已回读确认」与「已提交，未回读」；`details` 增加「目标」「回读」两行。
- `misc-views.ts`：`deviceStopView` 标题与 summary 带目标；`compositeView` 对 `run_composite` 输出步骤数与每步结果（最多 5 步，更多折叠为「…等 N 步」）。**不要改 `alarmActionView`**。
- `registry.ts`：`VIEWS` 增加 `'watch.remove'`（复用 `watchView` 的结构，去掉 `input.name === 'unwatch'` 死分支）。
- 不要在 `timeline-render.ts` 里加任何按工具名的分支（AGENTS.md 禁止）。

- [ ] **Step 4: 运行测试 + 类型 + lint**

Run: `cd web && npx vitest run src/ui/tool-views/tool-views.test.ts && npx tsc --noEmit && npx eslint src/ui/tool-views/device-view.ts src/ui/tool-views/misc-views.ts src/ui/tool-views/registry.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

贴出真实回读 payload 字段、每个视图改动前后的 summary/details。

---

## Phase 3 · 交互约定

### Task 3.0: 共享模块（modal-shell / format / list-states）

**Files:**
- Create: `web/src/ui/shared/modal-shell.ts`
- Create: `web/src/ui/shared/format.ts`
- Create: `web/src/styles/views/list-states.css`
- Modify: `web/src/styles.css`（在 `views/shared.css` 之后追加 `@import "./styles/views/list-states.css";`）
- Test: `web/src/ui/shared/modal-shell.test.ts`、`web/src/ui/shared/format.test.ts`

**Interfaces:**
- Produces（后续 Task 3.1 / 3.2 / 3.3 / 3.4 / 4.4 只消费，不改签名）：

```ts
// modal-shell.ts
export interface ModalShellOptions {
  label: string;                 // aria-label
  onClose: () => void;
  closeOnBackdrop?: boolean;     // 默认 false（与 confirm-modal 一致）
  initialFocus?: 'first' | HTMLElement | 'none';  // 默认 'first'
}
export function attachModalShell(overlay: HTMLElement, options: ModalShellOptions): () => void;
// 返回 detach：移除监听、归还焦点。attach 时：记录 document.activeElement、给背景兄弟节点加 inert、
// 监听 Esc、Tab 焦点圈禁、focus 首个可聚焦元素。

// format.ts
export function formatDateTime(iso: string | undefined | null): string;   // Intl.DateTimeFormat(i18n.getLocale(), { dateStyle: 'short', timeStyle: 'short' })，空值返回 '—'
export function formatRelative(iso: string | undefined | null): string;   // Intl.RelativeTimeFormat，7 天内用相对时间，超出用 formatDateTime
export function formatNumber(n: number | undefined | null): string;       // Intl.NumberFormat(i18n.getLocale())
export function levelLabel(level: string | number | undefined): string;   // critical/error→'严重'，warning→'警告'，info→'信息'，数字 1/2/3 按 catalog 映射，未知→'未知'
```

`list-states.css` 提供：`.state-error`（行内错误条：图标 + 文案 + `.state-error__retry` 按钮）、`.state-empty`（居中：标题 + 说明 + `.state-empty__action` 主按钮）、`.state-empty--filtered`（筛选无结果：说明 + 「清除筛选」按钮）、`.state-refreshing`（表格区顶部的细进度条，不替换内容）。

- [ ] **Step 1: 写失败测试**

`modal-shell.test.ts`：
- `attach` 后，overlay 内第一个可聚焦元素获得焦点；
- 按 Esc 调用 `onClose`；
- Tab / Shift+Tab 在 overlay 内循环（最后一个按 Tab 回到第一个）；
- 背景兄弟节点带 `inert`；`detach` 后 `inert` 移除、`document.activeElement` 回到 attach 前的元素；
- `closeOnBackdrop: true` 时点击遮罩调用 `onClose`，默认不调用。

`format.test.ts`：
- `formatDateTime('2026-12-08T04:06:23Z')` 在 `zh-CN` 下输出含「2026」与「12」；`formatDateTime(undefined)` === `'—'`；
- `formatRelative` 对 5 分钟前返回含「分钟」；对 30 天前返回绝对时间；
- `formatNumber(1250)` 在 `zh-CN` 下 === `'1,250'`；
- `levelLabel('critical')` === `'严重'`，`levelLabel(2)` 有确定中文标签（不是 `'2'`），`levelLabel('weird')` === `'未知'`。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/ui/shared/modal-shell.test.ts src/ui/shared/format.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现三个模块**

- `modal-shell.ts`：只用原生 DOM API；`inert` 用 `el.inert = true`（jsdom 26+ 支持；不支持时回退到手写 Tab 圈禁）。参考 `things.ts:474-512` 的 `handleModalKeydown` + `focusFirst` 与 `confirm-modal.ts:38-57` 的 `_lastFocus`。
- `format.ts`：`import { i18n } from '../../i18n/index.js'`（先读该文件的导出确认名字）；时间用 `Intl.DateTimeFormat`。
- `list-states.css`：只用现有令牌（`--card` / `--border` / `--text` / `--muted` / `--danger-text` / `--accent-text` / `--space-*` / `--radius-*` / `--text-*`）。

- [ ] **Step 4: 运行测试 + 类型 + lint + prettier**

Run: `cd web && npx vitest run src/ui/shared && npx tsc --noEmit && npx eslint src/ui/shared && npx prettier --check src/ui/shared src/styles/views/list-states.css src/styles.css`
Expected: PASS。

- [ ] **Step 5: 报告**

贴出三个模块的公开签名与 `list-states.css` 的类名清单。

---

### Task 3.1: 用户 / 工单 / 告警 / 事件 四页状态与弹层

**Files:**
- Modify: `web/src/ui/views/users.ts`
- Modify: `web/src/ui/views/tickets.ts`
- Modify: `web/src/ui/views/alarms.ts`
- Modify: `web/src/ui/views/events.ts`
- Test: `web/src/ui/views/users.test.ts`（新建）、`web/src/ui/views/tickets.test.ts`（新建；注意仓库已有 `tickets.test.ts`？先 `ls`，若有则追加）、`web/src/ui/views/alarms.test.ts`（新建）

**Interfaces:**
- Consumes: `attachModalShell`（Task 3.0）、`list-states.css` 类名、`formatDateTime` / `levelLabel`（Task 3.0）。

- [ ] **Step 1: 写失败测试**

`users.test.ts`：
- 连续触发两次 `input` 事件（输入「ab」）后，搜索框仍在 DOM 中且 `document.activeElement` 是它（不被 loading 卸载）；
- 搜索请求做了防抖（250ms）：两次输入只发一次 `loadData`（用 `vi.useFakeTimers()` + spy）；
- `loadData` 失败时渲染 `.state-error` + `.state-error__retry`，且不渲染「暂无数据」空态；
- 新建 / 编辑用户模态框：Esc 关闭、Tab 圈禁、关闭后焦点回到「新建用户」按钮（用 `attachModalShell` 断言 `inert` 与焦点）；
- 启用 / 禁用、删除改用 `confirm-modal`（断言不再调用 `window.confirm`：用 `vi.spyOn(window, 'confirm')` 断言未被调用）。

`tickets.test.ts`：
- `loadList` 抛错时渲染 `.state-error`，且页面不出现「Agent 都搞定了」；
- 成功且为空时仍显示「暂无待办工单——Agent 都搞定了」；
- 错误态点「重试」会再次调用 `loadList`。

`alarms.test.ts`：
- 确认 / 解决模态框 Esc 可关、焦点圈禁、关闭后焦点归还；
- 「确认」「解决」按钮在 `@media (pointer: coarse)` 下 `min-height: 44px`（通过类名 / CSS 变量断言，样式本身在 Task 4.3）；
- 表格「告警信息」列被截断时，单元格有 `title` 属性（全文可读）。

`events.test.ts`（若已有则追加）：
- 级别列显示中文标签（不显示数字 `2`）；
- 时间列使用 `formatDateTime`（不出现 `T`）。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/ui/views/users.test.ts src/ui/views/tickets.test.ts src/ui/views/alarms.test.ts src/ui/views/events.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 四页统一状态模型：`@state() initialLoading = true`（首屏骨架）/ `@state() refreshing = false`（刷新只替换表格区）/ `@state() listError: string | null = null`。
- 搜索 / 筛选输入：改本地 `searchKeyword` + 250ms 防抖；`loadData` 不再把整页换成 spinner。
- 错误态：`.state-error` + 重试；保留上一次成功数据（若有）。
- 空态：区分「筛选无结果」（`.state-empty--filtered` + 「清除筛选」）与「无数据」（`.state-empty` + 主按钮）。
- 模态框：全部接 `attachModalShell`（alarms 2 个、users 2 个）；`confirm()` 全部换成 `confirm-modal`（users 2 处）；`confirm-modal` 的遮罩行为保持「点击遮罩不关闭」（与其他弹层对齐由 Task 3.0 的 `closeOnBackdrop` 默认值保证）。
- 表格：截断列补 `title`；`th` 补 `scope="col"`；每张表加 `<caption class="sr-only">`（`sr-only` 若不存在则在 `list-states.css` 里加）。
- `events.ts` 级别与时间用 `levelLabel` / `formatDateTime`。
- 行内开关（告警规则等如有）用乐观更新 + 失败回滚。

- [ ] **Step 4: 运行测试 + 类型 + lint**

Run: `cd web && npx vitest run src/ui/views/users.test.ts src/ui/views/tickets.test.ts src/ui/views/alarms.test.ts src/ui/views/events.test.ts && npx tsc --noEmit && npx eslint src/ui/views/users.ts src/ui/views/tickets.ts src/ui/views/alarms.ts src/ui/views/events.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

每页列出：状态字段、模态框清单、替换掉的 `confirm()`、新增测试数。

---

### Task 3.2: 物 / 物详情 / 定时任务

**Files:**
- Modify: `web/src/ui/views/things.ts`
- Modify: `web/src/ui/views/things-detail.ts`
- Modify: `web/src/ui/views/cron.ts`
- Test: `web/src/ui/views/things-detail.test.ts`（已存在，追加）、`web/src/ui/views/cron.test.ts`（新建）

**Interfaces:**
- Consumes: `attachModalShell`、`list-states.css`、`formatDateTime`。

- [ ] **Step 1: 写失败测试**

`cron.test.ts`：
- `saveForm` 成功后：`window.confirm` 未被调用，模态框关闭（`showModal === false`）；
- 用户主动点关闭且表单已改：仍然弹确认（用 `confirm-modal`，断言 `window.confirm` 未被调用）；
- 「立即运行」对 `device_command` 类型任务先弹确认；
- 列表加载失败渲染 `.state-error` + 重试。

`things-detail.test.ts` 追加：
- `overview.activeAlarms` 来自告警接口（mock `alarmApi.getAlarms` 返回 2 条 active → `activeAlarms === 2`）；
- 历史曲线模态框关闭后焦点归还。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/ui/views/cron.test.ts src/ui/views/things-detail.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `cron.ts`：`saveForm` 成功后先 `this.formSnapshot = null` 再 `closeModal()`；`closeModal` 的未保存判断只用于用户主动关闭；`confirm()` 两处换 `confirm-modal`；「运行」对 `device_command` 加确认（说明会直接下发设备命令）；状态模型同 Task 3.1；`triggerType` 显示中文；时间用 `formatDateTime`。
- `things.ts`：`activeAlarms` 改为并行拉 `alarmApi.getAlarms({ thingId, statuses: ['active'] })`（先读 `src/api/alarms.ts` 确认签名）；`loadDeviceDetail` 失败时「重试」按 URL 的 `thingId` 重新拉详情而不是回列表；三处吞错的 catch（873、892、1161）写入 `error` 字段并渲染 `.state-error`；两处组件内直连 `fetch`（2226、2286）改走 `src/api/`（若没有对应 API 封装，用 `ApiClient` 现有方法，**不新增后端接口**）；5 处 `confirm()` 换 `confirm-modal`；3 个模态框接 `attachModalShell`；状态模型同 Task 3.1；三种视图的空态统一。
- `things-detail.ts`：模态框接 `attachModalShell`；`slice(0,16)` 时间换 `formatDateTime`；属性表「属性 / 名称」两列在 `displayName` 缺失时合并显示。

- [ ] **Step 4: 运行测试 + 类型 + lint**

Run: `cd web && npx vitest run src/ui/views/cron.test.ts src/ui/views/things-detail.test.ts src/ui/views/things.test.ts 2>/dev/null; npx tsc --noEmit && npx eslint src/ui/views/things.ts src/ui/views/things-detail.ts src/ui/views/cron.ts`
Expected: PASS（`things.test.ts` 不存在时忽略）。

- [ ] **Step 5: 报告**

列出：`activeAlarms` 数据来源、替换的 `confirm()` / `fetch`、三处吞错的处理。

---

### Task 3.3: 设置 / 市场 / 模板 / Agent 页签

**Files:**
- Modify: `web/src/ui/views/settings.ts`
- Modify: `web/src/ui/views/marketplace.ts`
- Modify: `web/src/ui/views/template-library.ts`
- Modify: `web/src/ui/views/agents-skills-tab.ts`
- Modify: `web/src/ui/views/agents-permissions-tab.ts`
- Modify: `web/src/ui/views/agents-tools-tab.ts`
- Test: `web/src/ui/views/settings.test.ts`（新建）、`web/src/ui/views/agents-permissions-tab.test.ts`（新建）

**Interfaces:**
- Consumes: `attachModalShell`、`confirm-modal`。

- [ ] **Step 1: 写失败测试**

`settings.test.ts`：
- 3 个 API Key 模态框：Esc 可关、Tab 圈禁、关闭后焦点归还；`role="dialog"` + `aria-modal="true"` 齐全；
- 「复制 Key」复制的是完整 key（创建时返回的 `key` 字段），不是 `prefix`；若当前数据只有 `prefix`，按钮显示为禁用并说明「仅创建时可复制完整 Key」；
- 角色文案来自 `profile.role`（mock 一个 `isDisabled: true` + `role: 'user'` 的用户 → 不显示「管理员」）。

`agents-permissions-tab.test.ts`：
- 把全局权限 select 切到 `full_access` 时，第一次不调用保存接口，显示确认；确认后才调用；
- 失败时回滚 UI 并显示错误 callout（已有实现，锁定该行为）。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/ui/views/settings.test.ts src/ui/views/agents-permissions-tab.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `settings.ts`：3 个模态框接 `attachModalShell`（补 `aria-modal`）；复制 Key 修正；角色读 `profile.role`；校验改为行内错误（提交时校验、输入时清除）+ 校验通过前禁用提交。
- `marketplace.ts`：2 个弹层补 `role="dialog"` / `aria-modal` / `aria-label` + `attachModalShell`；「引用映射 / 父本体 ID」的手填 ID 换成物选择器（复用 `derived-editor.ts:73-219` 的选择器，先读其实现；若耦合过重，则改为「从物列表选择」的下拉 + 保留手填作为高级选项，并在报告里说明）。
- `template-library.ts`：模态框接 `attachModalShell`。
- `agents-skills-tab.ts`：删除技能确认框补 `role="dialog"` + `attachModalShell`。
- `agents-permissions-tab.ts`：`full_access` 加二次确认。
- `agents-tools-tab.ts`：「全部启用 / 全部禁用」加确认 + 逐个失败汇总（不再静默吞错）；「保存配置」按钮要么接线要么删除（工具开关是即时生效的，删除按钮与「有未保存的更改」提示）。

- [ ] **Step 4: 运行测试 + 类型 + lint**

Run: `cd web && npx vitest run src/ui/views/settings.test.ts src/ui/views/agents-permissions-tab.test.ts && npx tsc --noEmit && npx eslint src/ui/views/settings.ts src/ui/views/marketplace.ts src/ui/views/template-library.ts src/ui/views/agents-skills-tab.ts src/ui/views/agents-permissions-tab.ts src/ui/views/agents-tools-tab.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

列出每个弹层的合规项（role / aria-modal / Esc / 圈禁 / 归还）与假 affordance 的处理。

---

### Task 3.4: 外壳、反馈与登录

**Files:**
- Modify: `web/src/ui/app.ts`
- Modify: `web/src/ui/components/toast.ts`
- Modify: `web/src/ui/views/login.ts`
- Modify: `web/src/ui/views/register.ts`（仅补 `autocomplete` / `role="alert"`，若已正确则不改）
- Test: `web/src/ui/app.test.ts`（已存在，追加）、`web/src/ui/components/toast.test.ts`（新建）、`web/src/ui/views/login.test.ts`（新建）

**Interfaces:**
- Consumes: 无新增依赖。

- [ ] **Step 1: 写失败测试**

`toast.test.ts`：
- 容器有 `role="status"` + `aria-live="polite"`；error 类 toast 用 `role="alert"`；
- 图标元素带 `aria-hidden="true"`；关闭按钮有 `aria-label="关闭通知"`；
- `showToast` 在没有容器时（登录页）也能显示：创建容器并挂到 `document.body`；
- `prefers-reduced-motion: reduce` 时 `.toast` 的 `animation` 为 `none`（通过 `matchMedia` mock + 样式文本断言）。

`app.test.ts` 追加：
- 渲染最前面有 skip link `<a class="skip-link" href="#main-content">`；
- 页面标题是 `<h1>`；导航当前项有 `aria-current="page"`；
- 用户菜单按钮有 `aria-expanded`，按 Esc 关闭并把焦点还给按钮；
- `navigate()` 后焦点在 `#main-content`（`tabindex="-1"`），且存在 `aria-live="polite"` 的路由播报区；
- `<toast-container>` 在 login / register / home 路由下也存在。

`login.test.ts`：
- 错误容器 `role="alert"`；输入框有 `aria-invalid` + `aria-describedby`；
- 用户名 / 密码输入框有 `autocomplete="username"` / `"current-password"`；
- 登录方式切换是 `role="tablist"` + `role="tab"` + `aria-selected`；
- `sendSmsCode` 成功后页面上出现 toast 文案（含「验证码已发送」）。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/ui/app.test.ts src/ui/components/toast.test.ts src/ui/views/login.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `toast.ts`：容器 / toast 加 role 与 aria-live；图标 `aria-hidden`；关闭按钮 `aria-label`；`showToast` 找不到容器时自建容器挂到 `document.body`；`mouseenter` / `focusin` 暂停自动消失；Shadow DOM 内补 `@media (prefers-reduced-motion: reduce) { .toast { animation: none } }`。
- `app.ts`：`<toast-container>` 提到 `render()` 顶层（与 shell 平级）；skip link + `.skip-link` 样式（放 `utilities.css`？不行，本任务不改 CSS 文件——把 skip-link 样式用组件内联 `<style>` 或复用现有工具类；优先在 `app.ts` 顶部渲染一段 `<style>`，并在报告里说明）；`.page-title` 改 `<h1>`；导航项加 `aria-current="page"`；用户菜单加 `aria-expanded` / `aria-haspopup` / Esc / 外点关闭 / 焦点归还；`navigate()` 后 `main.focus()` + 路由播报区；`_renderLoading()` 加 `role="status"`；`toggleNav` 无调用点则删除。
- `login.ts`：错误 `role="alert"`、`aria-invalid`、`aria-describedby`；`autocomplete`；tab 语义；`sendSmsCode` 的 toast 现在能显示（依赖 toast 自建容器）。
- `register.ts`：只补缺失的 `autocomplete` / `role="alert"`。

- [ ] **Step 4: 运行测试 + 类型 + lint**

Run: `cd web && npx vitest run src/ui/app.test.ts src/ui/components/toast.test.ts src/ui/views/login.test.ts && npx tsc --noEmit && npx eslint src/ui/app.ts src/ui/components/toast.ts src/ui/views/login.ts src/ui/views/register.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

列出外壳语义改动清单与 toast 行为变化。

---

### Task 3.5: 物列表 URL 状态（依赖 Task 3.2 与 3.4）

**Files:**
- Modify: `web/src/ui/views/things.ts`（URL 状态 + 视图切换图标 + 状态点 `sr-only`）
- Modify: `web/src/ui/app.ts`
- Test: `web/src/ui/views/things-url.test.ts`（新建）

**Interfaces:**
- Consumes: `icon()`（`icons.ts`，Task 4.2 新增的 `list` / `grid` / `tree` 名字在 Wave 3 与本任务同时可用——若 `icons.ts` 尚未补齐，本任务先用占位：调用 `icon('list')` 等，若 `icon()` 返回 fallback 则在报告里标记待 4.2 补齐；**不要在本任务里改 `icons.ts`**）。
- Produces: `view-things` 接受属性 `routeThingId: string | null`；`app.ts` 在 `handleRoute()` 里解析 `/things/:id` 并传入；列表状态（`q` / `status` / `protocol` / `view` / `page`）通过 `history.replaceState` 同步到 query string。

- [ ] **Step 1: 写失败测试**

- 挂载 `view-things` 且 `routeThingId = 'x'` → 进入详情（调用详情加载）；
- `routeThingId = null` → 列表；
- 列表筛选变化后 `window.location.search` 含 `status=online`；
- 从详情 `backToList()` 后 URL 为 `/things?...` 且保留筛选参数；
- `popstate`（后退）后视图回到列表。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/ui/views/things-url.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `things.ts`：把 `selectedDevice` 的来源从组件内状态改为「URL 驱动 + 组件内缓存」：新增 `@property({ type: String }) routeThingId: string | null = null`；`connectedCallback` / `updated` 里根据 `routeThingId` 决定详情或列表；`backToList()` 用 `history.pushState({}, '', '/things?' + params)` 并触发 `popstate`；筛选 / 分页 / 视图模式变化时 `history.replaceState` 写 query；首屏从 query 恢复。
- `app.ts`：`handleRoute()` 里对 `things/:id` 解析 id 并作为属性传给 `<view-things>`（当前是同一个标签无属性）；保持 `/devices` 旧路由重定向不变。
- 顺带两处（原本属于 Task 4.2 / 4.4，为避免多人同时改 `things.ts` 合并到本任务）：
  - 视图切换按钮的 `☰ ▦ 🌲` 换成 `icon('list')` / `icon('grid')` / `icon('tree')`（SVG，`aria-hidden="true"`），按钮保留 `title`；
  - 卡片状态点 `<span class="status-dot" aria-label="在线">` 改为 `<span class="status-dot" aria-hidden="true"></span><span class="sr-only">在线</span>`。

- [ ] **Step 4: 运行测试 + 类型 + lint**

Run: `cd web && npx vitest run src/ui/views/things-url.test.ts src/ui/app.test.ts && npx tsc --noEmit && npx eslint src/ui/views/things.ts src/ui/app.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

说明 URL 参数清单与后退 / 刷新 / 分享的行为。

---

## Phase 4 · 体系、移动端、国际化

### Task 4.1: 未定义令牌、重复配方与 100vh

**Files:**
- Modify: `web/src/styles/base.css`
- Modify: `web/src/styles/views/story.css`、`web/src/styles/views/story-map.css`、`web/src/styles/components/task-plan-panel.css`、`web/src/styles/utilities.css`、`web/src/styles/components/a2ui.css`、`web/src/styles/components/agents.css`、`web/src/styles/views/knowledge.css`（按需）
- Modify: `web/src/styles/login.css`、`web/src/styles/components/forms.css`、`web/src/styles/views/cron.css`、`web/src/ui/views/home.css`（`100vh` → `100dvh` 兜底）
- Test: `web/src/styles/styles-tokens.test.ts`（新建，从 `css-test-utils.ts` import）
- **不要动 `web/src/styles/views/devices.css`**（Task 4.3 拥有它）、不要动 `shared.css` / `tables.css` / `buttons.css` / `layout*.css`（Task 4.3 / Phase 1 拥有）。

- [ ] **Step 1: 写失败测试**

在 `styles-tokens.test.ts`：
- 断言 `src/styles/**/*.css` 中所有 `var(--x)` 引用的 `x` 都在 `base.css` 或引用文件自身或某个 `:root` / `[data-theme]` 规则里定义（允许清单：`--i` `--n` `--r` `--conf` `--delay` `--fg` `--mouse-x` `--mouse-y` `--theme-index` `--bar-max-width` `--chip-color` `--lc-color` `--role-color` `--provider-color` `--shell-*`，这些由组件内联 style 或脚本设置；清单写在测试里并注明原因）；
- 断言不存在 `backdrop-filter` 的裸 `blur()` 值（统一用 `var(--glass-blur)` 或新增的 `--glass-blur-shell` / `--glass-blur-card`）；
- 断言不存在 `100vh` 而没有 `100dvh` 兜底（同一规则里必须有 `@supports (height: 100dvh)` 或直接用 `100dvh`）。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/styles/styles-tokens.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 用脚本列出全部未定义 token（**必须先跑脚本再改**，把结果贴进报告），逐个决定：加别名（`--text-muted: var(--muted)` 等）、改成已有令牌、或补定义。优先加别名层，避免大范围改视图。
- `base.css`：删除 23 个从未被引用的死令牌；合并同值别名（`--destructive` → `--danger`，`--radius` → `--radius-md`，`--bg-muted` 与 `--bg-hover` 拆开：`.btn` 用 `--bg-muted`，hover 用新增 `--bg-hover-strong`）；`--ok-fill-10` / `--muted-fill-10` / `--danger-fill-5` / `--danger-line-15` 改为 `color-mix(in srgb, var(--ok) 10%, transparent)` 形式，消除 emerald / gray 色相漂移。
- 玻璃配方收敛为 `--glass-blur-shell`（顶栏 / 导航 / 弹层）与 `--glass-blur-card`（卡片），其余 6 套裸 `blur()` 全部替换。
- `a2ui.css` 6 处 `rgba(59,130,246,…)` 焦点环 → `var(--accent-subtle)`。
- `100vh`：`base.css:452`、`login.css:80/394/402`、`views/home.css:66`、`forms.css:231`、`cron.css:239` 统一改成 `min-height: 100vh` + `@supports (height: 100dvh) { … 100dvh }`（`layout.css:12/33` 已有正确写法可参考）。`devices.css` 里的两处由 Task 4.3 处理。
- **不要**在 `knowledge.css` / `agents.css` 里做死类清理（Task 4.6）。

- [ ] **Step 4: 运行测试 + prettier**

Run: `cd web && npx vitest run src/styles/styles-tokens.test.ts && npx prettier --check "src/styles/**/*.css"`
Expected: PASS。

- [ ] **Step 5: 报告**

贴出：未定义 token 清单与处理方式、死令牌清单、合并的别名、玻璃配方对照。

---

### Task 4.2: 图标体系统一

**Files:**
- Modify: `web/src/ui/icons.ts`
- Modify: `web/src/ui/components/toast.ts`（`✓ ✕ ⚠ ℹ`）
- Modify: `web/src/ui/chat/timeline-render.ts`（`TOOL_META` 的 Unicode 字形与 `⚙` fallback）
- Modify: `web/src/ui/chat/a2ui/catalog/icon.ts`（emoji）
- Modify: `web/src/ui/chat/session-drawer.ts`（`✕ ＋`）
- Test: `web/src/ui/icons.test.ts`（新建）
- **不要动 `web/src/ui/views/things.ts`**（视图切换图标由 Task 3.5 处理）。

**Interfaces:**
- Consumes: `icon(name)`（`icons.ts:269`）。
- Produces: `icons.ts` 新增图标名：`list` `grid` `tree` `check` `close` `warning` `info` `plus` `gear` `search` `clock` `edit` `link`；`icon()` 统一 24 viewBox、`stroke-width: 1.5`；`llmIcon` / `providerIcon` 的 `alt` 用厂商显示名，未知厂商用通用图标而不是 `openai-small`。

- [ ] **Step 1: 写失败测试**

- `icon('list')` 等 14 个名字都返回非空 SVG 字符串，且包含 `viewBox="0 0 24 24"` 与 `stroke-width="1.5"`；
- `icon('does-not-exist')` 返回 fallback（`circle`）而不是抛错；
- `providerIcon('unknown-vendor')` 的 `alt` 不含 `openai`；
- `src/ui/components/toast.ts`、`src/ui/chat/timeline-render.ts`、`src/ui/chat/session-drawer.ts`、`src/ui/chat/a2ui/catalog/icon.ts` 中不再出现 `✓ ✕ ⚠ ℹ ＋ ⚙ ◎ ☷ ⌕ ◆ ◫ ✎ ▸ ◷ Σ ☑ ⧉ 🔗` 作为图标文本（`things.ts` 由 Task 3.5 负责，本任务不断言它）。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/ui/icons.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `icons.ts` 补图标；`icon()` 统一 viewBox / 线宽；`llmIcon` / `providerIcon` 修 alt 与未知厂商 fallback。
- 替换各处 Unicode / emoji 图标为 `icon(name)`；纯装饰图标加 `aria-hidden="true"`。
- 尺寸统一用 CSS 变量或既有工具类（16 / 20 / 24），不再出现 12 / 14 / 18 / 32 的裸尺寸（`dashboard.ts` 的 32px 装饰图标可保留，报告里说明）。

- [ ] **Step 4: 运行测试 + 类型 + lint**

Run: `cd web && npx vitest run src/ui/icons.test.ts src/ui/chat/timeline-render.test.ts && npx tsc --noEmit && npx eslint src/ui/icons.ts src/ui/views/things.ts src/ui/components/toast.ts src/ui/chat/timeline-render.ts src/ui/chat/a2ui/catalog/icon.ts src/ui/chat/session-drawer.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

列出新增图标名、替换位置清单、保留的例外。

---

### Task 4.3: 移动端与触控

**Files:**
- Modify: `web/src/styles/layout.mobile.css`
- Modify: `web/src/styles/views/shared.css`（`.table-container`）
- Modify: `web/src/styles/components/tables.css`
- Modify: `web/src/styles/views/devices.css`（卡片操作 hover-only；`var(--success, #2ecc71)` → `var(--ok)`；`100vh` 两处 → `100dvh` 兜底）
- Modify: `web/src/styles/components/buttons.css`（触控命中区）
- Test: `web/src/styles/styles-mobile.test.ts`（新建，从 `css-test-utils.ts` import）

- [ ] **Step 1: 写失败测试**

在 `styles-mobile.test.ts`：
- `shared.css` 的 `.table-container` 规则含 `overflow-x: auto`（不再是 `hidden`）；
- `layout.mobile.css` 中 `.content-header` 不再 `display: none`（改为缩小字号 / 隐藏副标题）；
- 存在 `@media (pointer: coarse)` 块，且其中 `.btn` / `.btn--sm` / `.cell-actions .btn` / `.modal-close` / `.icon-button` / `.composer-send` / `.composer-stop` / `.alarm-tab` / `.level-chip2` / `.approval-approve` / `.approval-deny` 的 `min-height` / `min-width` 为 `44px`；
- `devices.css` 的 `.device-card__actions` 在 `@media (hover: none)` 下 `opacity: 1`；
- 导航横向滚动有可见提示（存在 `.nav-scroll-hint` 或渐隐遮罩规则）。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/styles/styles-mobile.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `shared.css:322` 的 `.table-container { overflow: hidden }` 改为 `overflow-x: auto`（`core.css:1086` 已有同样规则，删掉冲突的那条）；`tables.css` 在 ≤640px 给 `.data-table { min-width: 640px }`，操作列 `position: sticky; right: 0` + 左侧阴影；容器右缘加渐隐提示。
- `layout.mobile.css`：`.content-header` 改为显示标题、隐藏副标题（不再整块 `display: none`）；导航横向滚动加左右渐隐遮罩 + 可选的「更多」入口（若不做抽屉，至少保证 17 个入口可被发现：遮罩 + 不隐藏滚动条）。
- 触控命中区：`@media (pointer: coarse)` 统一 `min-height: 44px; min-width: 44px`（上列选择器）；14–18px 的小控件（`.chip-remove` / `.edit-tag-pill__remove`）用 `::after { content: ''; position: absolute; inset: -12px }` 扩大热区；checkbox / radio 用 20px + label 包裹。
- `devices.css`：`.device-card__actions` 默认 `opacity: 1`，仅在 `@media (hover: hover)` 下用 `:not(:hover):not(:focus-within)` 隐藏；`var(--success, #2ecc71)` → `var(--ok)`；两处 `100vh`（570、1025-1027）加 `100dvh` 兜底。
- 表格在窄屏的列隐藏策略：告警 / 事件表在 ≤640px 隐藏「类型」列（保留级别 / 物 / 消息 / 状态 / 时间 / 操作）。

- [ ] **Step 4: 运行测试 + prettier**

Run: `cd web && npx vitest run src/styles/styles-mobile.test.ts && npx prettier --check src/styles/layout.mobile.css src/styles/views/shared.css src/styles/components/tables.css src/styles/views/devices.css src/styles/components/buttons.css`
Expected: PASS。

- [ ] **Step 5: 报告**

列出每条规则改动与窄屏下的表格列策略。

---

### Task 4.4: 表格语义与文案统一

**Files:**
- Modify: `web/src/ui/views/alarms.ts`
- Modify: `web/src/ui/views/events.ts`
- Modify: `web/src/ui/views/dashboard.ts`
- Modify: `web/src/ui/views/things-detail.ts`
- Test: 复用 Task 3.1 的 `alarms.test.ts` / `events.test.ts`（追加）与 `web/src/ui/views/dashboard.test.ts`（新建）
- **不要动 `web/src/ui/views/things.ts`**（状态点 `sr-only` 由 Task 3.5 处理）。

**Interfaces:**
- Consumes: `levelLabel` / `formatDateTime` / `formatRelative`（Task 3.0）。

- [ ] **Step 1: 写失败测试**

- `dashboard.test.ts`：最近告警的级别不只靠颜色（每行有可见或 `sr-only` 的级别文字）；时间用 `formatRelative`；数字用 `formatNumber`；
- `alarms.test.ts` / `events.test.ts` 追加：所有 `<th>` 有 `scope="col"`；每张表有 `<caption class="sr-only">`；状态点 `aria-hidden="true"` 且旁边有文字。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/ui/views/dashboard.test.ts src/ui/views/alarms.test.ts src/ui/views/events.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 四页表格补 `scope` / `caption` / `sr-only`；状态点 `aria-hidden` + 文字（`things.ts` 的那一处由 Task 3.5 处理）。
- `dashboard.ts`：`slice(0,16)` → `formatRelative`；`toLocaleString()` → `formatNumber`；最近告警级别补文字。
- `things-detail.ts` / `alarms.ts` / `events.ts`：时间统一 `formatDateTime`；级别统一 `levelLabel`。

- [ ] **Step 4: 运行测试 + 类型 + lint**

Run: `cd web && npx vitest run src/ui/views/dashboard.test.ts src/ui/views/alarms.test.ts src/ui/views/events.test.ts && npx tsc --noEmit && npx eslint src/ui/views/alarms.ts src/ui/views/events.ts src/ui/views/dashboard.ts src/ui/views/things-detail.ts src/ui/views/things.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

列出每张表的语义改动。

---

### Task 4.5: 国际化基础（依赖 Task 3.4 / 3.5）

**Files:**
- Modify: `web/src/i18n/lib/translate.ts`
- Modify: `web/src/i18n/lib/registry.ts`（如需）
- Modify: `web/src/ui/app.ts`（`lang` 同步、导航与页面标题文案）
- Modify: `web/src/ui/views/settings.ts`（语言切换）
- Modify: `web/src/ui/components/global-hud.ts`、`web/src/ui/chat/timeline-render.ts`（状态文案加 key 映射，**保持这两个文件为单点来源**）
- Modify: `web/src/i18n/locales/*.json`（补 key）
- Test: `web/src/i18n/test/*.test.ts`（已存在，追加）、`web/src/ui/app.test.ts`（追加）

- [ ] **Step 1: 写失败测试**

- `t('missing.key')` 在 `console.warn` 一次并回退到 `zh-CN` 的值（不是返回点分 key）；
- `document.documentElement.lang` 等于 `i18n.getLocale()`，切换 locale 后同步更新；
- `NAV_GROUPS` 的 label、`getPageTitle()` / `getPageSubtitle()` 走 `t()`；
- `global-hud.ts` / `timeline-render.ts` 导出的状态文案表同时提供 `zh-CN` 与 `en`（保持单点）；
- 设置页有语言选择器，调用 `setLocale`。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd web && npx vitest run src/i18n src/ui/app.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `translate.ts`：缺 key 时 `console.warn` + 回退 `zh-CN`（`DEFAULT_LOCALE` 保持 `en` 作为最终回退顺序：当前 locale → `zh-CN` → `en`）。
- `app.ts`：`connectedCallback` 里 `document.documentElement.lang = i18n.getLocale()`，并在 `i18n.subscribe` 里更新；`NAV_GROUPS` / `getPageTitle` / `getPageSubtitle` 改为 `t()` + `locales/*.json` 补 key。
- `settings.ts`：加语言选择（`setLocale`），选项来自 `registry.ts` 的 locale 列表。
- `global-hud.ts` / `timeline-render.ts`：把现有中文文案改成 `{ 'zh-CN': …, en: … }` 结构并导出 `statusLabel(key)`，其他文件 import（**不新建文件**，满足守卫）。
- 不迁移 1450 处散落的中文硬编码（本轮只做字典式列表 + 基础设施），在报告里说明剩余量。

- [ ] **Step 4: 运行测试 + 类型 + lint**

Run: `cd web && npx vitest run src/i18n src/ui/app.test.ts && npx tsc --noEmit && npx eslint src/i18n src/ui/app.ts src/ui/views/settings.ts src/ui/components/global-hud.ts src/ui/chat/timeline-render.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

列出新增 key 数量、迁移的字典式列表、剩余硬编码量级。

---

### Task 4.6: 死代码与文档同步

**Files:**
- Modify: `web/src/styles/views/knowledge.css`（若确认无引用则删除）
- Modify: `web/DESIGN_SYSTEM.md`
- Modify: `DESIGN.md`
- Modify: `web/src/styles/base.css`（仅在文档同步需要时）
- Test: `web/src/styles/styles-docs.test.ts`（新建，从 `css-test-utils.ts` import）

- [ ] **Step 1: 确认 `knowledge.css` 无引用**

Run: `cd web && grep -rn "knowledge.css\|knowledge" src --include='*.ts' --include='*.css' | grep -v "src/styles/views/knowledge.css" | head`
Expected: 无 import。若有引用，保留并在报告里说明。

- [ ] **Step 2: 写失败测试**

- `DESIGN_SYSTEM.md` 的「Token Reference」表格里出现的每个 `--token` 都在 `base.css` 中定义；
- `DESIGN_SYSTEM.md` 的文件清单与 `src/styles/` 实际文件一致（`cards.css` 不存在 → 改成 `core.css`；`--duration-instant` 未定义 → 删除该行）。

- [ ] **Step 3: 实现**

- 删除 `knowledge.css`（仅在 Step 1 确认无引用时）。
- 文档同步：令牌名与代码一致（`text-muted` / `border-subtle` / `text-primary` → `--muted` / `--border` / `--text`）；新增的字号 / 文字色 / 边框 / 光晕颜色令牌写进 `DESIGN_SYSTEM.md`；`--shadow-sm` 与 `--glass-shadow-sm` 二选一；「一个 PR 一件事」无关，不要改流程文档。
- 不做 `agents.css` / `core.css` 的死类清理（风险高于收益），在报告里给出数量供后续决策。

- [ ] **Step 4: 运行测试 + prettier**

Run: `cd web && npx vitest run src/styles/styles-docs.test.ts && npx prettier --check "src/styles/**/*.css"`
Expected: PASS。

- [ ] **Step 5: 报告**

贴出文档改动摘要与剩余死 CSS 规模。

---

## 执行顺序（wave）

| Wave | 并行任务 | 备注 |
|---|---|---|
| 1 | A: 1.1 → 1.2 → 1.3 → 1.4a → 1.5（同一代理，串行）；B: 2.1 → 2.2（同一代理）；C: 2.3；D: 2.4；E: 3.0 | 1.x 与 2.x 文件集不相交；3.0 只建新文件 + `styles.css` 追加一行 import |
| 1.5 | 1.4b（单独执行） | 机械替换跨全部 CSS / TS，必须在没有其他代理改文件时跑 |
| 2 | 3.1；3.2；3.3；3.4；4.1；4.3 | 4.1 在 1.x 之后动 `base.css`；4.3 不动 `base.css`；4.1 与 4.3 的测试文件分开 |
| 3 | 3.5；4.2；4.4；4.6 | 3.5 依赖 3.2 + 3.4；4.2 依赖 2.2 / 3.4；4.4 依赖 3.1；`things.ts` 只有 3.5 改 |
| 4 | 4.5 | 依赖 3.4 / 3.5 |

每个 wave 结束后由控制器执行：`npx tsc --noEmit` → `npx eslint src/ e2e/ playwright.config.ts` → `npx vitest run` → `npx vite build`，全部通过后按任务分组提交（`fix(web):` / `feat(web):` 前缀），不推送。

## 提交分组（控制器执行）

1. `fix(web): align button variants with the design tokens` — Task 1.1
2. `fix(web): restore status dot variants and glow shadows` — Task 1.2
3. `fix(web): meet AA contrast for muted and semantic text` — Task 1.3
4. `feat(web): add type scale and tracking tokens` — Task 1.4a
5. `fix(web): replace hardcoded font sizes with tokens` — Task 1.4b
6. `fix(web): show focus rings with outline` — Task 1.5
7. `fix(web): rework approval and question cards` — Task 2.1
8. `feat(web): pin pending approvals and guard permission changes` — Task 2.2
9. `fix(web): distinguish the HUD waiting state` — Task 2.3
10. `fix(web): show read-back on device write tools` — Task 2.4
11. `feat(web): add modal shell, format helpers and list states` — Task 3.0
12. `fix(web): unify list states and dialogs in users/tickets/alarms/events` — Task 3.1
13. `fix(web): fix things and cron list states, dialogs and active alarms` — Task 3.2
14. `fix(web): fix settings, marketplace and agent tab dialogs` — Task 3.3
15. `fix(web): make app shell, toasts and login accessible` — Task 3.4
16. `feat(web): drive things list state from the URL` — Task 3.5
17. `refactor(web): resolve undefined tokens and glass recipes` — Task 4.1
18. `refactor(web): unify icons on the SVG icon set` — Task 4.2
19. `fix(web): make tables, nav and touch targets work on mobile` — Task 4.3
20. `fix(web): add table semantics and unified labels` — Task 4.4
21. `feat(web): wire i18n basics and language switch` — Task 4.5
22. `chore(web): drop unused stylesheet and sync design docs` — Task 4.6

---

## 终审结果与延期项（2026-12-08）

三轮终审（样式层 / Agent 界面 / 业务视图）共发现 5 个 Critical、26 个 Important。Critical 已全部修复，Important 修复 22 项，其余为显式延期：

- 已修：`--border-input` 被 `!important` 覆盖、`tickets.css` 全局 `.timeline` 泄漏、按钮 hover 无反馈、danger 二次确认生产不可达（按 `pending.tool` 映射 + 三处宿主传 `data-danger`）、404 文案谎报、失效审批卡瞬移、A2UI 用确认后仍注入聊天（改为拒绝 + 系统提示）、`device.write` 摘要仍说「执行成功」、Shadow DOM 内 44px 失效、`set_device` 审批看不到属性/值、cron 确认框被 `inert` 挡死、`?view=tree` 永久 loading、物详情错误无法清除、活跃告警计数被 20 截断、modal-shell 把 toast 一起 inert、级别标签三套并存、`--muted-strong` 层级反转、输入框边框不渲染、窄屏导航单侧遮罩、100vh 兜底只覆盖 `height`、文档令牌漂移。
- 延期（需用户告警认领 WIP 先合入）：`alarms.ts` 的列表状态模型、`.state-error` + 重试、两个弹层的 `attachModalShell`、`th scope` / `caption`、`formatDateTime`。删除的 `alarms.test.ts` 需在下一轮恢复。
- 延期（需后端配合）：`approval/requested` 补 `viewKey` / `danger`；`tool/result` 补回读字段；会话 projection 补 pending 字段（当前待审批 dock 依赖 20 轮事件窗口）。
- 已书面接受：HUD / 时间线的 `en` 状态文案已就绪但默认仍用 `zh-CN`；~2778 处中文硬编码未迁移；`agents.css` / `core.css` 死类未清；`--accent-glow-color` 会被 `pulse-glow` 关键帧覆盖（保留发光但颜色走 accent）。
