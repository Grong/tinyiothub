import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { SignalWatcher } from "@lit-labs/signals";
import { thingApi } from "../../api/things.js";
import { apiPut, getWorkspaceId } from "../../api/client.js";
import { attachModalShell } from "../shared/modal-shell.js";
import { levelLabel } from "../shared/format.js";
import "./confirm-modal.js";
import "./template-library.js";
import {
  renderDeviceDetail as renderDeviceDetailFn,
  renderDetailProperties as renderDetailPropertiesFn,
  renderDetailCommands as renderDetailCommandsFn,
  renderDetailEvents as renderDetailEventsFn,
  renderDetailAlarms as renderDetailAlarmsFn,
  renderDetailKnowledge as renderDetailKnowledgeFn,
  renderHistoryDialog as renderHistoryDialogFn,
  drawHistoryChart as drawHistoryChartFn,
  attachHistoryModal,
} from "./things-detail.js";
import {
  renderWizard as renderWizardFn,
  renderWizardTemplateSelection as renderWizardTemplateSelectionFn,
  renderWizardDeviceInfo as renderWizardDeviceInfoFn,
  renderWizardConfigField as renderWizardConfigFieldFn,
  wizardSelectableTemplates,
} from "./things-wizard.js";
import { driverApi } from "../../api/drivers.js";
import { sceneApi } from "../../api/marketplace.js";
import { templateApi } from "../../api/templates.js";
import { tagApi } from "../../api/tags.js";
import { eventApi } from "../../api/events.js";
import { alarmApi } from "../../api/alarms.js";
import { thingCache } from "../../stores/thing-cache.js";
import { i18n, t } from "../../i18n/index.js";
import type { Thing, ThingProfile, DriverConfigOption, Tag } from "../../types/index.js";
import type { AlarmRule, AlarmLevel, RuleType, AlarmCondition, ComparisonOperator, ChangeType, LogicalOperator, NotificationChannelType, CreateAlarmRuleRequest, UpdateAlarmRuleRequest } from "../../types/index.js";
import { success, error as toastError, warn } from "../components/toast.js";
import { icon, icons } from "../icons.js";
import {
  renderSceneTree,
  reparentTreeNode,
  type SceneTreeHost,
  type SceneTreeNode,
} from "./scene-tree.js";
import "./gateway-pairing.js";

// Template with parsed JSON fields (backend returns JSON-as-string)
interface ProcessedTemplate {
  id: string;
  name: string;
  displayName: Record<string, string>;
  description: Record<string, string> | null;
  category: string;
  version: string;
  manufacturer?: string;
  protocolType?: string;
  driverName?: string;
  tags: string[];
  deviceInfo: DeviceInfo;
  properties: any[];
  commands: any[];
  isBuiltin: boolean;
}

interface DeviceInfo {
  defaultNamePattern: string;
  defaultDisplayNamePattern?: string;
  defaultDescription?: Record<string, string>;
  defaultPosition?: string;
  defaultDriverOptions?: string;
  requiredFields: string[];
}

function parseJsonField<T>(jsonString: any, fallback: T): T {
  if (!jsonString) return fallback;
  if (typeof jsonString !== "string") return jsonString;
  try {
    return JSON.parse(jsonString);
  } catch {
    return fallback;
  }
}

function transformTemplate(raw: any): ProcessedTemplate {
  return {
    id: raw.id,
    name: raw.name,
    displayName: parseJsonField(raw.displayName, {}),
    description: parseJsonField(raw.description, null),
    category: raw.category || "others",
    version: raw.version || "",
    manufacturer: raw.manufacturer,
    protocolType: raw.protocolType,
    driverName: raw.driverName,
    tags: parseJsonField(raw.tags, []),
    deviceInfo: parseJsonField(raw.deviceInfo, { defaultNamePattern: raw.name, requiredFields: [] } as DeviceInfo),
    properties: parseJsonField(raw.properties, []),
    commands: parseJsonField(raw.commands, []),
    isBuiltin: raw.isBuiltin === 1 || raw.isBuiltin === true,
  };
}

export function isFieldRequired(deviceInfo: DeviceInfo | undefined, fieldName: string): boolean {
  return deviceInfo?.requiredFields?.includes(fieldName) || false;
}

export function getLocalizedText(obj: Record<string, string> | undefined, fallback: string): string {
  if (!obj || typeof obj !== "object") return fallback;
  const locale = i18n.getLocale();
  if (locale.startsWith("zh")) {
    return obj["zh"] || obj["en"] || Object.values(obj)[0] || fallback;
  }
  return obj["en"] || obj["zh"] || Object.values(obj)[0] || fallback;
}

/**
 * 物列表平铺数据 → 交互树森林（Task 9）。
 * keyPath = 根到自身的 thing id 路径（「+」回调末位即该节点 id，向导预填用）；
 * parentId 悬空（父不在本批/已删）按根处理，不丢节点。
 */
export function buildThingForest(items: Thing[]): SceneTreeNode[] {
  const byId = new Map<string, SceneTreeNode>();
  for (const t of items) {
    byId.set(t.id, {
      id: t.id,
      name: t.displayName || t.name,
      category: t.category || "",
      children: [],
      keyPath: null,
      mountBlocked: null,
      propertyCount: null,
      isDevice: false, // 物树中任意节点都可挂子节点（「+」入口）
      countParam: null,
      driver: null,
    });
  }
  const roots: SceneTreeNode[] = [];
  for (const t of items) {
    const node = byId.get(t.id)!;
    const parent = t.parentId ? byId.get(t.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const assignPath = (node: SceneTreeNode, base: string[]) => {
    node.keyPath = [...base, node.id];
    for (const c of node.children) assignPath(c, node.keyPath);
  };
  for (const r of roots) assignPath(r, []);
  return roots;
}

export const CATEGORY_LABELS: Record<string, string> = {
  sensors: "传感器",
  controllers: "控制器",
  cameras: "摄像头",
  gateways: "网关",
  others: "其他",
};

export const CATEGORY_ICONS: Record<string, ReturnType<typeof html>> = {
  sensors: html`
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="24" height="24">
      <path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z" />
    </svg>
  `,
  controllers: html`
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="24" height="24">
      <line x1="4" x2="4" y1="21" y2="14" />
      <line x1="4" x2="4" y1="10" y2="3" />
      <line x1="12" x2="12" y1="21" y2="12" />
      <line x1="12" x2="12" y1="8" y2="3" />
      <line x1="20" x2="20" y1="21" y2="16" />
      <line x1="20" x2="20" y1="12" y2="3" />
      <line x1="1" x2="7" y1="14" y2="14" />
      <line x1="9" x2="15" y1="8" y2="8" />
      <line x1="17" x2="23" y1="16" y2="16" />
    </svg>
  `,
  cameras: html`
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="24" height="24">
      <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
      <circle cx="12" cy="13" r="3" />
    </svg>
  `,
  gateways: html`
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="24" height="24">
      <rect x="3" y="3" width="18" height="12" rx="2" />
      <line x1="8" x2="8" y1="21" y2="15" />
      <line x1="16" x2="16" y1="21" y2="15" />
      <line x1="12" x2="12" y1="21" y2="15" />
      <circle cx="8" cy="9" r="1" fill="currentColor" />
      <circle cx="16" cy="9" r="1" fill="currentColor" />
    </svg>
  `,
  others: html`
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="24" height="24">
      <path d="m7.5 4.27 9 5.15" />
      <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2.53-1.45" />
      <line x1="1" x2="23" y1="1" y2="23" />
    </svg>
  `,
};

type ViewMode = "table" | "grid" | "tree";

@customElement("view-things")
export class DevicesView extends SignalWatcher(LitElement) {
  /** URL `/things/:id` 的物 id（由 app.ts 路由注入）；null = 列表 */
  @property({ type: String }) routeThingId: string | null = null;

  @state() initialLoading = true;

  @state() refreshing = false;

  @state() listError: string | null = null;

  @state() error = "";
  @state() private showTemplates = false;

  @state() devices: Thing[] = [];

  @state() total = 0;

  @state() totalPages = 0;

  @state() page = 1;

  @state() pageSize = 20;

  @state() searchName = "";

  /** 搜索输入写 URL 的防抖定时器 */
  private searchDebounceTimer?: ReturnType<typeof setTimeout>;

  @state() selectedDevice: ThingProfile | null = null;
  @state() exportingTemplate = false;

  @state() detailLoading = false;

  @state() detailTab: string = "properties";


  // View mode

  @state() viewMode: ViewMode = "grid";

  // 树视图（Task 9，D12：拖拽换父 + 树上「+」新增设备）

  @state() treeNodes: SceneTreeNode[] = [];

  @state() treeLoading = false;

  @state() treeError = "";

  /** 树被后端列表上限截断（total > 已加载条数）时置 true，树顶部出提示 */
  @state() treeTruncated = false;

  /** 树上「+」入口的建物向导 parent_id 预填（null = 无父） */
  @state() wizParentId: string | null = null;


  // Filters

  @state() filterStatus = "";

  @state() filterProtocol = "";


  // Create/Edit modal

  @state() showModal = false;

  @state() editingDevice: Thing | null = null;

  @state() showPairingDialog = false;

  @state() saving = false;

  @state() formName = "";

  @state() formType = "";

  @state() formAddress = "";

  @state() formDescription = "";

  @state() formManufacturer = "";

  @state() formModel = "";

  @state() formProtocol = "";

  @state() formPosition = "";

  @state() formPort = "";

  @state() formDriver = "";

  @state() formDriverConfig: Record<string, string> = {};

  @state() formDriverConfigOptions: DriverConfigOption[] = [];

  @state() formDriverConfigLoading = false;

  @state() formProperties: { name: string; displayName?: string; value: any; dataType: string; unit?: string; isReadOnly?: boolean; minValue?: number; maxValue?: number; description?: string }[] = [];

  @state() formModalTab: 'basic' | 'driver' | 'properties' | 'commands' = 'basic';

  @state() formCommands: { name: string; description?: string; parameters?: string }[] = [];

  @state() formProfileLoading = false;


  // Alarm rule management

  @state() alarmRules: AlarmRule[] = [];

  @state() rulesLoading = false;

  @state() rulesError = "";

  @state() showRuleModal = false;

  @state() editingRule: AlarmRule | null = null;

  @state() ruleSaving = false;

  // Thing alarm list

  @state() deviceAlarms: import("../../types/index.js").Alarm[] = [];

  @state() alarmsLoading = false;

  @state() deviceAlarmsError = "";

  @state() detailThingId = "";

  // Rule form

  @state() ruleFormName = "";

  @state() ruleFormDesc = "";

  @state() ruleFormPropertyId = "";

  @state() ruleFormType: RuleType = "threshold";

  @state() ruleFormLevel: AlarmLevel = "Warning";

  @state() ruleFormCondition: AlarmCondition = { type: "threshold", operator: "greater_than", value: 0 };

  // Threshold/range

  @state() ruleFormOperator: ComparisonOperator = "greater_than";

  @state() ruleFormValue = 0;

  @state() ruleFormMin = 0;

  @state() ruleFormMax = 100;

  // Change

  @state() ruleFormChangeType: ChangeType = "any";

  @state() ruleFormChangeThreshold = 10;

  @state() ruleFormChangeWindow = 300;

  // Composite

  @state() ruleFormLogicOp: LogicalOperator = "and";

  @state() ruleCompositeConditions: AlarmCondition[] = [];

  // Notification

  @state() ruleFormNotifyEnabled = false;

  @state() ruleFormNotifyChannels: NotificationChannelType[] = [];

  @state() ruleFormNotifyRecipients = "";


  // Wizard (2-step template-based)

  @state() showWizard = false;

  @state() wizardStep: "template" | "device" = "template";

  @state() wizardSaving = false;

  @state() wizTemplates: ProcessedTemplate[] = [];

  @state() wizTemplateLoading = false;

  @state() wizTemplateSearch = "";

  @state() wizSelectedTemplate: ProcessedTemplate | null = null;

  @state() wizName = "";

  @state() wizDescription = "";

  @state() wizAddress = "";

  @state() wizPosition = "";

  @state() wizDriver = "";

  @state() wizDriverConfig: Record<string, string> = {};

  @state() wizConfigOptions: DriverConfigOption[] = [];

  @state() wizConfigLoading = false;

  @state() wizValidationErrors: Record<string, string> = {};

  @state() driverNames: string[] = [];

  @state() wizUnassignedResources: any[] = [];

  @state() wizSelectedResourceIds: Set<string> = new Set();


  // Command execution

  @state() executingCommand = "";

  @state() confirmModalOpen = false;

  @state() confirmLoading = false;

  // 危险操作确认（confirm-modal）：删除 / 克隆 / 导出 / 移除等
  @state() confirmOpen = false;

  @state() confirmActionName = "";

  @state() confirmDanger = false;

  private pendingConfirm: (() => void | Promise<void>) | null = null;

  private readonly confirmNoParams: Record<string, string> = {};

  @state() upgradeBannerDismissed = localStorage.getItem("thing-upgrade-banner-dismissed") === "1";

  private pendingAction: { token: string; thingId: string; thingName: string; actionName: string; params: Record<string, string> } | null = null;


  // Tags

  @state() allTags: Tag[] = [];

  @state() editingTagsDeviceId: string | null = null;

  @state() tagSearchKeyword = "";

  @state() tagSaving = false;

  @state() tagCreating = false;

  private _boundCloseTagEditor = () => { this.editingTagsDeviceId = null; };

  private _unsubI18n?: () => void;


  // Property history dialog

  @state() showHistoryDialog = false;

  @state() historyPropertyName = "";

  @state() historyPropertyUnit = "";

  @state() historyLoading = false;

  @state() historyError = "";

  @state() historyData: { time: string; value: number }[] = [];

  @state() historyRange: string = "1h";

  @state() historyCustomStart = "";

  @state() historyCustomEnd = "";

  private historyDeviceId = "";

  // 派生属性编辑器 drawer（园区物派生属性 Task 11；行为见 derived-editor.ts）

  @state() derivedEditor: import("./derived-editor.js").DerivedEditorState | null = null;

  private _boundHandleDeviceUpdated: EventListener = () => {};


  // Focus management for modals

  private wizardLastFocus?: Element;

  private modalShellDetach: (() => void) | null = null;

  private attachedModalKey = "";

  /** 已应用的路由（`__list__` 或物 id），避免属性与 popstate 双触发重复加载 */
  private appliedRoute: string | null = null;

  private boundHandlePopState = () => this.applyLocation();


  handleModalKeydown(e: KeyboardEvent, closeFn: () => void) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeFn();
      return;
    }
    if (e.key !== "Tab") return;
    const container = e.currentTarget as HTMLElement;
    if (!container) return;
    const focusables = Array.from(
      container.querySelectorAll<HTMLElement>(
        'a[href], button, textarea, input:not([type="hidden"]), select, [tabindex]:not([tabindex="-1"])'
      )
    ).filter(el => !el.hasAttribute("disabled") && (el as HTMLElement).offsetParent !== null);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }


  private focusFirst(container: HTMLElement, delay = 0) {
    setTimeout(() => {
      const el = container.querySelector<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      el?.focus();
    }, delay);
  }


  createRenderRoot() {
    return this;
  }


  updated(changedProperties: Map<string, unknown>) {
    super.updated(changedProperties);
    this.syncModalShell();
    if (changedProperties.has("routeThingId")) this.applyRoute();
    if (this.showHistoryDialog && !this.historyLoading && this.historyData.length > 0) {
      requestAnimationFrame(() => this.drawHistoryChart());
    }
  }


  /** 当前打开的模态框（同一时刻至多一个）；key 用于避免重复 attach */
  private currentModal():
    | { key: string; selector: string; label: string; onClose: () => void }
    | null {
    if (this.showRuleModal) {
      return {
        key: "alarm-rule",
        selector: ".rule-edit-overlay",
        label: this.editingRule ? "编辑告警规则" : "添加告警规则",
        onClose: () => this.closeRuleModal(),
      };
    }
    if (this.showModal) {
      return {
        key: "thing-edit",
        selector: ".thing-edit-overlay",
        label: this.editingDevice ? "编辑物" : "新建物",
        onClose: () => this.closeModal(),
      };
    }
    if (this.showResourceModal) {
      return {
        key: "resource",
        selector: ".resource-modal-overlay",
        label: "添加文档",
        onClose: () => this.closeResourceModal(),
      };
    }
    if (this.showHistoryDialog) {
      return {
        key: "history",
        selector: ".history-modal-overlay",
        label: "历史曲线",
        onClose: () => this.closeHistoryDialog(),
      };
    }
    return null;
  }


  /** 模态框打开/关闭时接/卸共享外壳（焦点、Esc、Tab 圈禁、背景 inert） */
  private syncModalShell() {
    const modal = this.currentModal();
    const overlay = modal ? this.querySelector<HTMLElement>(modal.selector) : null;
    const key = modal && overlay ? modal.key : "";
    if (key === this.attachedModalKey) return;
    this.modalShellDetach?.();
    this.modalShellDetach = null;
    this.attachedModalKey = key;
    if (!modal || !overlay) return;
    if (modal.key === "history") {
      this.modalShellDetach = attachHistoryModal(this);
      return;
    }
    this.modalShellDetach = attachModalShell(overlay, {
      label: modal.label,
      onClose: modal.onClose,
    });
  }


  connectedCallback() {
    super.connectedCallback();
    this._unsubI18n = i18n.subscribe(() => this.requestUpdate());
    document.addEventListener("click", this._boundCloseTagEditor);
    // SSE 推送时刷新当前分页数据
    this._boundHandleDeviceUpdated = () => {
      if (!this.selectedDevice) {
        if (this.viewMode === "tree") void this.loadThingTree();
        else this.loadDevices();
      }
    };
    document.addEventListener("thing-updated", this._boundHandleDeviceUpdated);
    window.addEventListener("popstate", this.boundHandlePopState);
    this.readListStateFromUrl();
    this.applyRoute();
    this.loadDriverNames();
    this.loadAllTags();
  }


  disconnectedCallback() {
    super.disconnectedCallback();
    this._unsubI18n?.();
    if (this.searchDebounceTimer) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = undefined;
    }
    // 不断开 SSE — 缓存层管理连接生命周期
    document.removeEventListener("click", this._boundCloseTagEditor);
    document.removeEventListener("thing-updated", this._boundHandleDeviceUpdated);
    window.removeEventListener("popstate", this.boundHandlePopState);
  }


  // === Data Loading ===


  async loadDevices() {
    this.writeListUrl();
    this.listError = null;
    // 进入列表路径即离开详情错误态：否则后退 / 侧边栏都回不到列表。
    this.error = "";
    if (!this.initialLoading) this.refreshing = true;
    try {
      const params: Record<string, any> = {
        page: this.page,
        pageSize: this.pageSize,
      };
      if (this.searchName) params.name = this.searchName;
      if (this.filterStatus) params.status = this.filterStatus;
      if (this.filterProtocol) params.protocolType = this.filterProtocol;

      const res = await thingApi.list(params);
      const data: any = res.result;
      if (data) {
        // /api/v1/things returns { items, total, limit, offset } (ThingListResponse)
        this.devices = data.items || data.data || [];
        this.total = data.total || data.pagination?.totalCount || this.devices.length;
        this.totalPages = Math.ceil(this.total / this.pageSize) || (this.devices.length > 0 ? 1 : 0);
      }
    } catch (err: any) {
      this.listError = err.message || "加载物列表失败";
    } finally {
      this.initialLoading = false;
      this.refreshing = false;
    }
  }


  // ── 树视图（Task 9，D12：拖拽换父 + 树上「+」新增设备）──────────────

  /** 树视图单次拉取上限 = 后端 limit clamp 上限（crates/db/src/thing.rs ListThingsParams） */
  private static readonly TREE_LIST_LIMIT = 200;

  /** 物列表全量拉取（树视图不分页）。
   *  注意：后端 ListThingsParams 的分页参数名是 limit/offset（camelCase），
   *  不是 page/pageSize——后者会被 serde 静默丢弃，limit 缺省 50、clamp 上限 200。
   *  （loadDevices 的表格分页有同款历史坑；终审 I-1，2026-10-20） */
  async loadThingTree() {
    if (!this.initialLoading) this.refreshing = true;
    this.treeLoading = true;
    this.treeError = "";
    try {
      const res = await thingApi.list({ limit: String(DevicesView.TREE_LIST_LIMIT) });
      const data: any = res.result;
      const items: Thing[] = data?.items || [];
      this.treeTruncated = typeof data?.total === "number" && data.total > items.length;
      this.treeNodes = buildThingForest(items);
    } catch (err: any) {
      this.treeError = err.message || "加载物树失败";
      this.treeNodes = [];
      this.treeTruncated = false;
    } finally {
      this.treeLoading = false;
      this.refreshing = false;
      // 树视图是列表的首屏分支：必须收口 initialLoading，否则整页永远停在 spinner。
      this.initialLoading = false;
    }
  }

  /** 交互树宿主适配：「+」→ 向导预填 parent_id；合法落点 → 换父编排 */
  private thingTreeHost: SceneTreeHost = {
    onTreeParamStep: () => {},
    onTreeAddDevice: (keyPath) => {
      const pid = keyPath[keyPath.length - 1];
      if (pid) this.openWizard(pid);
    },
    onTreeRemovePending: () => {},
    onTreePendingDriver: () => {},
    onTreeReparent: (dragId, newParentId) => {
      void this.reparentThing(dragId, newParentId);
    },
  };

  /** 换父：PUT parent_id；成功局部刷新，失败 toast + 树回滚原位（reparentTreeNode 语义） */
  async reparentThing(dragId: string, newParentId: string) {
    this.treeNodes = await reparentTreeNode(this.treeNodes, dragId, newParentId, {
      updateParent: (id, pid) => thingApi.update(id, { parentId: pid }),
      onError: (m) => toastError(`移动失败：${m}`),
    });
  }


  async loadDeviceDetail(id: string) {
    this.appliedRoute = id;
    this.detailLoading = true;
    this.detailThingId = id;
    this.error = "";
    try {
      // 触发 thingCache 初始化（建立 SSE 连接），同时获取详情 + 活跃告警
      const [profile, alarms] = await Promise.all([
        thingApi.getProfile(id),
        // 告警计数失败不阻塞详情渲染；pageSize 保证接口无 totalCount 时不丢数
        alarmApi
          .getAlarms({ deviceIds: [id], statuses: ["active"], pageSize: 100 })
          .catch(() => null),
        thingCache.getDevices(),
      ]);
      if (this.appliedRoute !== id) return;
      const result: any = profile.result || null;
      const alarmResult: any = alarms?.result ?? null;
      // 计数优先用分页总数：data 只是当前页（后端默认 page_size=20）。
      const activeAlarms =
        alarmResult?.pagination?.totalCount ?? alarmResult?.data?.length ?? 0;

      // 将属性存入缓存，SSE 推送时只更新 currentValue
      if (result?.properties?.length) {
        thingCache.setDeviceProperties(id, result.properties);
      }

      // thing API returns flat profile; wrap into ThingProfile format
      // that the view expects (profile.thing, profile.overview, etc.)
      if (result && !result.thing) {
        const props = result.properties || [];
        const acts = result.actions || result.commands || [];
        // Prefer the live status from the runtime cache; fall back to the
        // persisted state integer for old snapshots.
        const statusStr = result.status || (result.state === 1 ? 'online' : result.state === 2 ? 'error' : 'offline');
        this.selectedDevice = {
          thing: { ...result, status: statusStr },
          overview: {
            totalProperties: props.length,
            onlineProperties: props.filter((p: any) => p.currentValue != null || p.value != null).length,
            totalCommands: acts.length,
            activeAlarms,
          },
          properties: props,
          commands: acts,
          knowledgeDocs: result.knowledgeDocs || [],
        } as any;
      } else {
        this.selectedDevice = result;
      }
    } catch (err: any) {
      if (this.appliedRoute === id) this.error = err.message || "加载物详情失败";
    } finally {
      this.detailLoading = false;
      this.initialLoading = false;
    }
  }


  async loadDriverNames() {
    try {
      const res = await driverApi.getDriverNames();
      const data = res.result;
      if (Array.isArray(data)) {
        this.driverNames = data;
      }
    } catch {
      // non-critical
    }
  }


  async loadDriverConfig(driverName: string) {
    this.wizConfigLoading = true;
    this.wizConfigOptions = [];
    this.wizDriverConfig = {};
    try {
      const res = await driverApi.getDriverConfig(driverName);
      const data = res.result;
      if (data) {
        this.wizConfigOptions = (data.configOptions || []).map((o: any) => ({
          label: o.label,
          name: o.name,
          defaultValue: o.defaultValue || "",
          optionType: o.optionType || "string",
          required: o.required ?? false,
          description: o.description,
        }));
        const defaults: Record<string, string> = {};
        for (const opt of this.wizConfigOptions) {
          defaults[opt.name] = opt.defaultValue;
        }
        this.wizDriverConfig = defaults;
      }
    } catch {
      // config may not exist for all drivers
    } finally {
      this.wizConfigLoading = false;
    }
  }


  // === Tags ===


  async loadAllTags() {
    try {
      const res = await tagApi.getTags();
      this.allTags = res.result?.data || [];
    } catch {
      // non-critical
    }
  }


  toggleTagEditor(thingId: string) {
    this.editingTagsDeviceId = this.editingTagsDeviceId === thingId ? null : thingId;
    this.tagSearchKeyword = "";
  }


  async toggleTag(device: Thing, tag: Tag) {
    if (this.tagSaving) return;
    this.tagSaving = true;
    try {
      const deviceTags = device.tags || [];
      const existing = deviceTags.find(t => t.id === tag.id);
      if (existing) {
        await tagApi.removeBinding(existing.id);
      } else {
        await tagApi.createBinding({ tagId: tag.id, targetId: device.id, targetType: 'thing' });
      }
      await this.loadDevices();
    } catch (err: any) {
      toastError(err.message || "标签操作失败");
    } finally {
      this.tagSaving = false;
    }
  }


  async createAndBindTag(device: Thing, name: string) {
    if (this.tagCreating || !name.trim()) return;
    this.tagCreating = true;
    try {
      // Pick a color for the new tag
      const colors = ['#3b82f6', '#ef4444', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16'];
      const color = colors[Math.floor(Math.random() * colors.length)];

      const res = await tagApi.createTag({ name: name.trim(), type: 'device', color });
      const newTag = res.result as Tag;
      if (newTag?.id) {
        // Bind to device
        await tagApi.createBinding({ tagId: newTag.id, targetId: device.id, targetType: 'thing' });
        // Refresh tag list and devices
        await Promise.all([this.loadAllTags(), this.loadDevices()]);
        this.tagSearchKeyword = '';
        success(`已创建并绑定标签「${name.trim()}」`);
      }
    } catch (err: any) {
      toastError(err.message || '创建标签失败');
    } finally {
      this.tagCreating = false;
    }
  }


  // === Navigation ===


  /** 首屏 / 属性变化：routeThingId 优先，路径兜底（独立挂载、直接深链） */
  private applyRoute() {
    this.applyDetailOrList(this.routeThingId || this.getThingIdFromPath() || null);
  }


  /** 浏览器前进 / 后退：URL 是唯一事实（app.ts 的 handleRoute 也会同步属性） */
  private applyLocation() {
    this.applyDetailOrList(this.getThingIdFromPath() || null);
  }


  private applyDetailOrList(thingId: string | null) {
    const key = thingId ?? "__list__";
    if (key === this.appliedRoute) return;
    this.appliedRoute = key;
    if (thingId) {
      void this.loadDeviceDetail(thingId);
      return;
    }
    if (this.selectedDevice) {
      this.selectedDevice = null;
      this.detailTab = "properties";
    }
    this.detailLoading = false;
    this.readListStateFromUrl();
    this.writeListUrl();
    if (this.viewMode === "tree") void this.loadThingTree();
    else void this.loadDevices();
  }


  /** 列表 query string 的唯一出口：q / status / protocol / view / page */
  private listSearch(): string {
    const params = new URLSearchParams();
    if (this.searchName) params.set("q", this.searchName);
    if (this.filterStatus) params.set("status", this.filterStatus);
    if (this.filterProtocol) params.set("protocol", this.filterProtocol);
    if (this.viewMode !== "grid") params.set("view", this.viewMode);
    if (this.page > 1) params.set("page", String(this.page));
    return params.toString();
  }


  private listUrl(): string {
    const search = this.listSearch();
    return search ? `/things?${search}` : "/things";
  }


  private readListStateFromUrl() {
    if (!window.location.pathname.startsWith("/things")) return;
    const params = new URLSearchParams(window.location.search);
    this.searchName = params.get("q") ?? "";
    this.filterStatus = params.get("status") ?? "";
    this.filterProtocol = params.get("protocol") ?? "";
    const view = params.get("view");
    this.viewMode = view === "table" || view === "tree" ? view : "grid";
    const page = Number.parseInt(params.get("page") ?? "", 10);
    this.page = Number.isFinite(page) && page > 0 ? page : 1;
  }


  /** 筛选 / 分页 / 视图模式变化时替换当前历史条目（不新增后退目标） */
  private writeListUrl() {
    if (this.routeThingId || this.getThingIdFromPath()) return;
    const url = this.listUrl();
    if (`${window.location.pathname}${window.location.search}` === url) return;
    window.history.replaceState({}, "", url);
  }


  /** 搜索输入 250ms 内不写 URL：每击键 replaceState 会污染历史并拖慢输入。 */
  private debouncedWriteListUrl() {
    if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer);
    this.searchDebounceTimer = setTimeout(() => {
      this.searchDebounceTimer = undefined;
      this.writeListUrl();
    }, 250);
  }


  navigateToDevice(id: string) {
    window.history.pushState({}, "", `/things/${encodeURIComponent(id)}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }


  backToList() {
    this.selectedDevice = null;
    this.detailTab = "properties";
    window.history.pushState({}, "", this.listUrl());
    window.dispatchEvent(new PopStateEvent("popstate"));
  }


  private setViewMode(mode: ViewMode) {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    this.writeListUrl();
    if (mode === "tree") void this.loadThingTree();
  }


  async exportAsTemplate() {
    const d = this.selectedDevice?.thing;
    if (!d || this.exportingTemplate) return;
    this.exportingTemplate = true;
    try {
      const { blob, filename } = await sceneApi.exportSceneTemplate(d.id);
      // 后端把 warnings 嵌在导出的 JSON 里，先解析再下载，有警告需告知用户
      let warnings: string[] = [];
      try {
        const parsed = JSON.parse(await blob.text());
        if (Array.isArray(parsed?.warnings)) warnings = parsed.warnings;
      } catch {
        // 非 JSON 或解析失败则不提示
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      if (warnings.length > 0) {
        warn(`场景包模板已导出，但有 ${warnings.length} 条警告：${warnings.join("；")}`);
      } else {
        success("场景包模板已导出");
      }
    } catch (e: any) {
      toastError(e.message || "导出场景包失败");
    } finally {
      this.exportingTemplate = false;
    }
  }


  switchDetailTab(key: string) {
    this.detailTab = key;
    if (key === "alarms") {
      this.loadAlarmRules();
      this.loadDeviceAlarms();
    }
  }


  async loadDeviceAlarms() {
    const thingId = this.selectedDevice?.thing?.id;
    if (!thingId) return;
    this.alarmsLoading = true;
    this.deviceAlarmsError = "";
    try {
      const res = await alarmApi.getAlarms({ deviceIds: [thingId], statuses: ["active"], page: 1, pageSize: 50 });
      const alarmData = res.result as any;
      const allAlarms = alarmData?.data || [];
      this.deviceAlarms = allAlarms.filter((a: any) => !a.thingId || a.thingId === thingId);
    } catch (err: any) {
      this.deviceAlarms = [];
      this.deviceAlarmsError = err.message || "加载告警失败";
    } finally {
      this.alarmsLoading = false;
    }
  }


  // ===== Alarm Rule Management =====


  async loadAlarmRules() {
    const thingId = this.selectedDevice?.thing?.id;
    if (!thingId) return;
    this.rulesLoading = true;
    this.rulesError = "";
    try {
      const res = await alarmApi.getRules({ thingId });
      const data = res.result;
      this.alarmRules = Array.isArray(data) ? data as AlarmRule[] : [];
    } catch (err: any) {
      this.alarmRules = [];
      this.rulesError = err.message || "加载告警规则失败";
    } finally {
      this.rulesLoading = false;
    }
  }


  openNewRule() {
    this.editingRule = null;
    this.resetRuleForm();
    this.showRuleModal = true;
  }


  openEditRule(rule: AlarmRule) {
    this.editingRule = rule;
    this.ruleFormName = rule.name;
    this.ruleFormDesc = rule.description || "";
    this.ruleFormPropertyId = rule.propertyId || "";
    this.ruleFormType = rule.ruleType as RuleType;
    this.ruleFormLevel = rule.alarmLevel as AlarmLevel;
    this.ruleFormCondition = rule.condition;
    const cond = rule.condition;
    if (cond.type === "threshold") {
      this.ruleFormOperator = cond.operator;
      this.ruleFormValue = cond.value;
    } else if (cond.type === "range") {
      this.ruleFormMin = cond.min ?? 0;
      this.ruleFormMax = cond.max ?? 100;
    } else if (cond.type === "change") {
      this.ruleFormChangeType = cond.changeType;
      this.ruleFormChangeThreshold = cond.threshold;
      this.ruleFormChangeWindow = cond.timeWindow;
    } else if (cond.type === "composite") {
      this.ruleFormLogicOp = cond.operator;
      this.ruleCompositeConditions = [...cond.conditions];
    }
    this.ruleFormNotifyEnabled = rule.notificationConfig?.enabled ?? false;
    this.ruleFormNotifyChannels = [...(rule.notificationConfig?.channels ?? [])];
    this.ruleFormNotifyRecipients = (rule.notificationConfig?.recipients ?? []).join(", ");
    this.showRuleModal = true;
  }


  resetRuleForm() {
    this.ruleFormName = "";
    this.ruleFormDesc = "";
    this.ruleFormPropertyId = "";
    this.ruleFormType = "threshold";
    this.ruleFormLevel = "Warning";
    this.ruleFormOperator = "greater_than";
    this.ruleFormValue = 0;
    this.ruleFormMin = 0;
    this.ruleFormMax = 100;
    this.ruleFormChangeType = "any";
    this.ruleFormChangeThreshold = 10;
    this.ruleFormChangeWindow = 300;
    this.ruleFormLogicOp = "and";
    this.ruleCompositeConditions = [];
    this.ruleFormNotifyEnabled = false;
    this.ruleFormNotifyChannels = [];
    this.ruleFormNotifyRecipients = "";
  }


  closeRuleModal() {
    this.showRuleModal = false;
    this.editingRule = null;
  }


  buildCondition(): AlarmCondition {
    switch (this.ruleFormType) {
      case "threshold":
        return { type: "threshold", operator: this.ruleFormOperator, value: this.ruleFormValue };
      case "range":
        return { type: "range", min: this.ruleFormMin, max: this.ruleFormMax, inclusive: true };
      case "change":
        return { type: "change", changeType: this.ruleFormChangeType, threshold: this.ruleFormChangeThreshold, timeWindow: this.ruleFormChangeWindow };
      case "composite":
        return { type: "composite", operator: this.ruleFormLogicOp, conditions: this.ruleCompositeConditions };
      default:
        return { type: "threshold", operator: "greater_than", value: 0 };
    }
  }


  async saveRule() {
    if (!this.ruleFormName.trim()) {
      toastError("请输入规则名称");
      return;
    }
    const thingId = this.selectedDevice?.thing?.id;
    if (!thingId) return;

    this.ruleSaving = true;
    try {
      const condition = this.buildCondition();
      const notificationConfig = {
        enabled: this.ruleFormNotifyEnabled,
        channels: this.ruleFormNotifyChannels,
        recipients: this.ruleFormNotifyRecipients.split(",").map(s => s.trim()).filter(Boolean),
      };

      if (this.editingRule) {
        const updateReq: UpdateAlarmRuleRequest = {
          name: this.ruleFormName,
          description: this.ruleFormDesc || undefined,
          propertyId: this.ruleFormPropertyId || undefined,
          condition,
          alarmLevel: this.ruleFormLevel,
          notificationConfig,
        };
        await alarmApi.updateRule(this.editingRule.id, updateReq);
        success("规则已更新");
      } else {
        const createReq: CreateAlarmRuleRequest = {
          name: this.ruleFormName,
          description: this.ruleFormDesc || undefined,
          thingId,
          propertyId: this.ruleFormPropertyId || undefined,
          ruleType: this.ruleFormType,
          condition,
          alarmLevel: this.ruleFormLevel,
          notificationConfig,
        };
        await alarmApi.createRule(createReq);
        success("规则已创建");
      }
      this.closeRuleModal();
      await this.loadAlarmRules();
    } catch (err: any) {
      toastError(err.message || "保存规则失败");
    } finally {
      this.ruleSaving = false;
    }
  }


  deleteRule(rule: AlarmRule) {
    this.askConfirm({
      actionName: `确定删除规则「${rule.name}」吗？`,
      danger: true,
      onConfirm: async () => {
        try {
          await alarmApi.deleteRule(rule.id);
          success("规则已删除");
          await this.loadAlarmRules();
        } catch (err: any) {
          toastError(err.message || "删除失败");
        }
      },
    });
  }


  async toggleRule(rule: AlarmRule) {
    try {
      await alarmApi.toggleRule(rule.id, !rule.isEnabled);
      success(rule.isEnabled ? "规则已禁用" : "规则已启用");
      await this.loadAlarmRules();
    } catch (err: any) {
      toastError(err.message || "操作失败");
    }
  }


  addCompositeCondition() {
    this.ruleCompositeConditions = [
      ...this.ruleCompositeConditions,
      { type: "threshold" as const, operator: "greater_than" as ComparisonOperator, value: 0 },
    ];
  }


  removeCompositeCondition(index: number) {
    this.ruleCompositeConditions = this.ruleCompositeConditions.filter((_, i) => i !== index);
  }


  updateCompositeCondition(index: number, cond: AlarmCondition) {
    this.ruleCompositeConditions = this.ruleCompositeConditions.map((c, i) =>
      i === index ? cond : c
    );
  }


  toggleChannel(channel: NotificationChannelType) {
    if (this.ruleFormNotifyChannels.includes(channel)) {
      this.ruleFormNotifyChannels = this.ruleFormNotifyChannels.filter(c => c !== channel);
    } else {
      this.ruleFormNotifyChannels = [...this.ruleFormNotifyChannels, channel];
    }
  }


  isNumericType(dataType: string): boolean {
    const dt = dataType?.toLowerCase() || "";
    return ["int", "integer", "float", "double", "number", "long", "short", "decimal", "byte"].some(t => dt.includes(t));
  }


  async openPropertyHistory(name: string, unit: string) {
    const thingId = this.selectedDevice?.thing?.id;
    if (!thingId) return;

    // 焦点归还由 attachModalShell 记录（syncModalShell 在 updated 中接壳）
    this.showHistoryDialog = true;
    this.historyPropertyName = name;
    this.historyPropertyUnit = unit;
    this.historyDeviceId = thingId;
    this.historyRange = "1h";
    this.historyCustomStart = "";
    this.historyCustomEnd = "";
    this.historyData = [];
    this.historyError = "";
    this.loadHistoryData();
  }


  async loadHistoryData() {
    if (!this.historyDeviceId || !this.historyPropertyName) return;
    this.historyLoading = true;
    this.historyError = "";

    let startTime: string | undefined;
    let endTime: string | undefined;
    const now = new Date();

    if (this.historyRange === "custom") {
      if (this.historyCustomStart) startTime = this.historyCustomStart;
      if (this.historyCustomEnd) endTime = this.historyCustomEnd;
    } else {
      const minutes: Record<string, number> = { "30m": 30, "1h": 60, "5h": 300, "24h": 1440 };
      const m = minutes[this.historyRange] || 60;
      const start = new Date(now.getTime() - m * 60 * 1000);
      startTime = start.toISOString();
    }

    try {
      const res = await eventApi.getEvents({
        thingId: this.historyDeviceId,
        eventType: "device.property_change",
        startTime,
        endTime,
        pageSize: 500,
      });

      const events = (res as any)?.result?.items || [];
      const points: { time: string; value: number }[] = [];
      const name = this.historyPropertyName;

      for (const ev of events) {
        const title = ev.title || "";
        if (!title.includes(` - ${name}`) && !title.endsWith(` ${name}`)) continue;

        const preview = ev.contentPreview || ev.content_preview || "";
        const match = preview.match(/Current value:\s*([-\d.]+)/i)
          || preview.match(/当前值:\s*([-\d.]+)/i)
          || preview.match(/value:\s*([-\d.]+)/i);
        if (!match) continue;

        const val = parseFloat(match[1]);
        if (isNaN(val)) continue;

        const ts = ev.createdAt || ev.timestamp || ev.created_at || "";
        points.push({ time: ts, value: val });
      }

      points.sort((a, b) => a.time.localeCompare(b.time));
      this.historyData = points;
    } catch (err: any) {
      this.historyData = [];
      this.historyError = err.message || "加载历史曲线失败";
    } finally {
      this.historyLoading = false;
    }
  }


  onHistoryRangeChange(range: string) {
    this.historyRange = range;
    if (range !== "custom") {
      this.loadHistoryData();
    }
  }


  onHistoryCustomTimeApply() {
    if (!this.historyCustomStart && !this.historyCustomEnd) return;
    this.loadHistoryData();
  }


  closeHistoryDialog() {
    this.showHistoryDialog = false;
    this.historyData = [];
    this.historyError = "";
    this.historyPropertyName = "";
    this.historyPropertyUnit = "";
    this.historyRange = "1h";
    this.historyCustomStart = "";
    this.historyCustomEnd = "";
    this.historyDeviceId = "";
  }


  goToPage(p: number) {
    this.page = p;
    this.loadDevices();
  }


  private getPaginationItems(): (number | string)[] {
    const total = this.totalPages;
    const current = this.page;
    if (total <= 7) {
      return Array.from({ length: total }, (_, i) => i + 1);
    }
    if (current <= 4) {
      return [1, 2, 3, 4, 5, '...', total];
    }
    if (current >= total - 3) {
      return [1, '...', total - 4, total - 3, total - 2, total - 1, total];
    }
    return [1, '...', current - 1, current, current + 1, '...', total];
  }


  // === Helpers ===


  statusLabel(status?: string): string {
    switch (status) {
      case "online": return "在线";
      case "offline": return "离线";
      case "error": return "故障";
      case "maintenance": return "维护";
      default: return "未知";
    }
  }


  statusColor(status?: string): string {
    switch (status) {
      case "online": return "var(--success)";
      case "offline": return "var(--muted)";
      case "error": return "var(--danger)";
      case "maintenance": return "var(--warning)";
      default: return "var(--muted)";
    }
  }


  // === Edit Modal ===


  openCreate() {
    this.editingDevice = null;
    this.formName = "";
    this.formType = "";
    this.formAddress = "";
    this.formDescription = "";
    this.formManufacturer = "";
    this.formModel = "";
    this.formProtocol = "";
    this.formPosition = "";
    this.formPort = "";
    this.formDriver = "";
    this.formDriverConfig = {};
    this.formDriverConfigOptions = [];
    this.formProperties = [];
    this.formCommands = [];
    this.formProfileLoading = false;
    this.formModalTab = 'basic';
    this.showModal = true;
  }


  async openEdit(d: Thing) {
    this.editingDevice = d;
    this.formName = d.name;
    this.formType = d.category || "";
    this.formAddress = d.address || "";
    this.formDescription = d.description || "";
    this.formManufacturer = d.factoryName || "";
    this.formModel = d.deviceModel || "";
    this.formProtocol = d.protocolType || "";
    this.formPosition = d.position || "";
    this.formPort = "";
    this.formDriver = d.driverName || "";
    this.formDriverConfig = {};
    this.formDriverConfigOptions = [];
    this.formProperties = [];
    this.formCommands = [];
    this.formProfileLoading = false;
    this.formModalTab = 'basic';
    // Load driver config if driver is set
    if (d.driverName) this.loadFormDriverConfig(d.driverName);
    this.showModal = true;

    // Load full profile data (properties + commands) if available
    this.formProfileLoading = true;
    try {
      const profileRes = await thingApi.getProfile(d.id);
      const profile: any = profileRes.result;
      if (profile?.properties?.length) {
        this.formProperties = profile.properties.map((p: any) => ({
          name: p.name, displayName: p.displayName, value: p.currentValue ?? p.value ?? '', dataType: p.dataType,
          unit: p.unit, isReadOnly: p.isReadOnly, minValue: p.minValue, maxValue: p.maxValue, description: p.description,
        }));
      }
      if (profile?.commands?.length) {
        this.formCommands = profile.commands.map((c: any) => ({
          name: c.name, description: c.description,
          parameters: c.parameters && Object.keys(c.parameters).length > 0 ? JSON.stringify(c.parameters) : '',
        }));
      }
    } catch {
      // Fallback: use properties from device list if profile unavailable
      this.formProperties = (d.properties || []).map(p => ({
        name: p.name, displayName: p.displayName, value: p.currentValue ?? p.value ?? '', dataType: p.dataType,
        unit: p.unit, isReadOnly: p.isReadOnly, minValue: p.minValue, maxValue: p.maxValue, description: p.description,
      }));
    } finally {
      this.formProfileLoading = false;
      this.requestUpdate();
    }
  }


  closeModal() {
    this.showModal = false;
    this.editingDevice = null;
  }


  async loadFormDriverConfig(driverName: string) {
    if (!driverName) { this.formDriverConfigOptions = []; return; }
    this.formDriverConfigLoading = true;
    try {
      const res = await driverApi.getDriverConfig(driverName);
      this.formDriverConfigOptions = (res.result as any)?.configOptions || [];
      // Init config with defaults
      const config: Record<string, string> = {};
      for (const opt of this.formDriverConfigOptions) {
        config[opt.name] = this.formDriverConfig[opt.name] || opt.defaultValue || '';
      }
      this.formDriverConfig = config;
    } catch { /* driver may not have config */ } finally {
      this.formDriverConfigLoading = false;
    }
  }


  onFormDriverChange(e: Event) {
    const driverName = (e.target as HTMLSelectElement).value;
    this.formDriver = driverName;
    this.formDriverConfig = {};
    this.loadFormDriverConfig(driverName);
  }


  async saveForm() {
    if (!this.formName.trim()) return;
    this.saving = true;
    try {
      const payload: Record<string, any> = {
        name: this.formName.trim(),
        type: this.formType || undefined,
        ipAddress: this.formAddress || undefined,
        port: this.formPort ? Number(this.formPort) : undefined,
        description: this.formDescription || undefined,
        manufacturer: this.formManufacturer || undefined,
        model: this.formModel || undefined,
        protocol: this.formProtocol || undefined,
        position: this.formPosition || undefined,
        driverName: this.formDriver || undefined,
        driverOptions: Object.keys(this.formDriverConfig).length > 0
          ? JSON.stringify(this.formDriverConfig) : undefined,
        properties: this.formProperties.length > 0
          ? this.formProperties.map(p => ({
              name: p.name, displayName: p.displayName, value: p.value, dataType: p.dataType,
              unit: p.unit, isReadOnly: p.isReadOnly, minValue: p.minValue, maxValue: p.maxValue, description: p.description,
            }))
          : undefined,
        commands: this.formCommands.length > 0
          ? this.formCommands.map(c => ({
              name: c.name, description: c.description,
              parameters: c.parameters ? (() => { try { return JSON.parse(c.parameters); } catch { return {}; } })() : {},
            }))
          : undefined,
      };
      if (this.editingDevice) {
        await thingApi.update(this.editingDevice.id, payload);
        success("物已更新");
      } else {
        await thingApi.create(payload);
        success("物已创建");
      }
      this.closeModal();
      await this.loadDevices();
    } catch (err: any) {
      toastError(err.message || "操作失败");
    } finally {
      this.saving = false;
    }
  }


  deleteDevice(d: Thing) {
    this.askConfirm({
      actionName: `确定要删除物「${d.displayName || d.name}」吗？`,
      danger: true,
      onConfirm: async () => {
        try {
          await thingApi.delete(d.id);
          success("物已删除");
          await this.loadDevices();
        } catch (err: any) {
          toastError(err.message || "删除失败");
        }
      },
    });
  }


  exportDeviceTemplate(d: Thing) {
    this.askConfirm({
      actionName: `将物「${d.name}」导出为模板？`,
      onConfirm: async () => {
        try {
          const res = await thingApi.exportAsTemplate(d.id);
          success(`导出成功：模板 ID ${res.result?.templateId ?? ""}`);
        } catch (e: any) {
          toastError(e.message || "导出失败");
        }
      },
    });
  }


  cloneDevice(d: Thing) {
    this.askConfirm({
      actionName: `克隆物「${d.name}」？`,
      onConfirm: async () => {
        try {
          await thingApi.clone(d.id);
          success("物克隆成功");
          this.loadDevices();
        } catch (e: any) {
          toastError(e.message || "克隆失败");
        }
      },
    });
  }


  async executeCommand(thingId: string, commandName: string) {
    if (this.executingCommand) return;
    this.executingCommand = commandName;
    try {
      const res = await thingApi.executeCommand(thingId, commandName);
      const body = res?.result ?? res;
      if (body?.status === "confirmation_required") {
        const d = this.selectedDevice?.thing;
        this.pendingAction = {
          token: body.token,
          thingId: thingId,
          thingName: d?.displayName || d?.name || thingId,
          actionName: commandName,
          params: (body.params ?? {}) as Record<string, string>,
        };
        this.confirmModalOpen = true;
      } else {
        success(`命令 "${commandName}" 执行成功`);
        await this.loadDeviceDetail(thingId);
      }
    } catch (err: any) {
      toastError(err.message || "命令执行失败");
    } finally {
      this.executingCommand = "";
    }
    this.requestUpdate();
  }


  async onConfirmAction() {
    if (!this.pendingAction) return;
    this.confirmLoading = true;
    this.requestUpdate();
    try {
      await thingApi.confirmAction(
        this.pendingAction.thingId,
        this.pendingAction.actionName,
        this.pendingAction.token,
      );
      success(`命令 "${this.pendingAction.actionName}" 执行成功`);
      this.confirmModalOpen = false;
      const thingId = this.pendingAction.thingId;
      this.pendingAction = null;
      await this.loadDeviceDetail(thingId);
    } catch (err: any) {
      toastError(err.message || "命令执行失败");
    } finally {
      this.confirmLoading = false;
      this.requestUpdate();
    }
  }


  onCancelConfirm() {
    this.confirmModalOpen = false;
    this.pendingAction = null;
    this.requestUpdate();
  }


  private isDangerAction(name: string): boolean {
    return /reboot|shutdown|reset|delete|restart|重启|停止|删除|复位/i.test(name);
  }


  renderConfirmModal() {
    return html`
      <confirm-modal
        .open=${this.confirmModalOpen}
        .actionName=${this.pendingAction?.actionName ?? ""}
        .thingName=${this.pendingAction?.thingName ?? ""}
        .parameters=${this.pendingAction?.params ?? {}}
        .danger=${this.isDangerAction(this.pendingAction?.actionName ?? "")}
        .loading=${this.confirmLoading}
        @confirm=${this.onConfirmAction}
        @cancel=${this.onCancelConfirm}
      ></confirm-modal>
    `;
  }


  /** 危险操作确认（删除 / 克隆 / 导出 / 移除），替代 window.confirm */
  private askConfirm(opts: {
    actionName: string;
    danger?: boolean;
    onConfirm: () => void | Promise<void>;
  }) {
    this.confirmActionName = opts.actionName;
    this.confirmDanger = !!opts.danger;
    this.pendingConfirm = opts.onConfirm;
    this.confirmOpen = true;
  }


  private async onConfirmAccepted() {
    const run = this.pendingConfirm;
    this.pendingConfirm = null;
    this.confirmOpen = false;
    if (!run) return;
    this.confirmLoading = true;
    try {
      await run();
    } finally {
      this.confirmLoading = false;
    }
  }


  private onConfirmRejected() {
    this.pendingConfirm = null;
    this.confirmOpen = false;
  }


  renderPendingConfirm() {
    return html`
      <confirm-modal
        .open=${this.confirmOpen}
        .actionName=${this.confirmActionName}
        .parameters=${this.confirmNoParams}
        .danger=${this.confirmDanger}
        .loading=${this.confirmLoading}
        @confirm=${this.onConfirmAccepted}
        @cancel=${this.onConfirmRejected}
      ></confirm-modal>
    `;
  }


  dismissUpgradeBanner() {
    localStorage.setItem("thing-upgrade-banner-dismissed", "1");
    this.upgradeBannerDismissed = true;
    this.requestUpdate();
  }


  renderUpgradeBanner() {
    if (this.upgradeBannerDismissed || this.selectedDevice) return nothing;
    return html`
      <div class="card" style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;">
        <span>设备已升级为「物」，全部数据已迁移。物可以是设备，也可以是车间、产线、园区等概念节点。</span>
        <button class="btn btn--icon" aria-label="关闭提示" @click=${this.dismissUpgradeBanner}>&times;</button>
      </div>
    `;
  }


  // === Wizard (2-step template-based) ===


  openWizard(parentId?: string | Event) {
    this.wizardLastFocus = document.activeElement ?? undefined;
    this.wizardStep = "template";
    this.wizSelectedTemplate = null;
    this.wizTemplateSearch = "";
    this.wizName = "";
    this.wizDescription = "";
    this.wizAddress = "";
    this.wizPosition = "";
    this.wizDriver = "";
    this.wizDriverConfig = {};
    this.wizConfigOptions = [];
    this.wizValidationErrors = {};
    this.wizardSaving = false;
    this.wizUnassignedResources = [];
    this.wizSelectedResourceIds = new Set();
    // 树上「+」入口预填父节点；工具栏按钮走 click（Event 入参）不预填
    this.wizParentId = typeof parentId === "string" && parentId ? parentId : null;
    this.showWizard = true;
    this.loadTemplates();
    this.loadUnassignedResources();
    requestAnimationFrame(() => {
      const overlay = this.querySelector(".wizard-overlay[role='dialog']");
      if (overlay) this.focusFirst(overlay as HTMLElement, 50);
    });
  }


  async loadUnassignedResources() {
    try {
      const res = await thingApi.listUnassignedResources();
      this.wizUnassignedResources = res.result || [];
    } catch {
      this.wizUnassignedResources = [];
    }
  }


  closeWizard() {
    this.showWizard = false;
    const el = this.wizardLastFocus as HTMLElement | undefined;
    if (el?.focus) {
      requestAnimationFrame(() => el.focus());
    }
    this.wizardLastFocus = undefined;
  }


  async loadTemplates() {
    this.wizTemplateLoading = true;
    try {
      const res = await templateApi.getTemplates({ page: 1, pageSize: 200 });
      const data = res.result;
      const rawList = data?.data || data || [];
      this.wizTemplates = (Array.isArray(rawList) ? rawList : []).map(transformTemplate);
    } catch {
      this.wizTemplates = [];
    } finally {
      this.wizTemplateLoading = false;
    }
  }


  selectTemplate(template: ProcessedTemplate) {
    this.wizSelectedTemplate = template;

    // Auto-fill from template defaults
    const di = template.deviceInfo;
    this.wizName = di.defaultNamePattern
      ? di.defaultNamePattern.replace("{name}", template.name)
      : template.name;
    this.wizDescription = di.defaultDescription
      ? getLocalizedText(di.defaultDescription, "")
      : getLocalizedText(template.description || {}, "");
    this.wizAddress = "";
    this.wizPosition = di.defaultPosition || "";
    this.wizDriver = template.driverName || "";
    this.wizDriverConfig = {};
    this.wizConfigOptions = [];
    this.wizValidationErrors = {};

    if (this.wizDriver) {
      this.loadDriverConfig(this.wizDriver);
    }
    this.wizardStep = "device";
  }


  wizardBack() {
    this.wizardStep = "template";
    this.wizValidationErrors = {};
  }


  async onWizardDriverSelect(driverName: string) {
    this.wizDriver = driverName;
    this.wizDriverConfig = {};
    this.wizConfigOptions = [];
    if (driverName) {
      await this.loadDriverConfig(driverName);
    }
  }


  get filteredWizardTemplates(): ProcessedTemplate[] {
    const selectable = wizardSelectableTemplates(this.wizTemplates);
    const q = this.wizTemplateSearch.trim().toLowerCase();
    if (!q) return selectable;
    return selectable.filter(t => {
      const name = t.name?.toLowerCase() || "";
      const displayName = getLocalizedText(t.displayName, "").toLowerCase();
      const desc = t.description ? Object.values(t.description).join(" ").toLowerCase() : "";
      return name.includes(q) || displayName.includes(q) || desc.includes(q);
    });
  }


  get wizardTemplatesByCategory(): Record<string, ProcessedTemplate[]> {
    const groups: Record<string, ProcessedTemplate[]> = {};
    for (const t of this.filteredWizardTemplates) {
      const cat = t.category || "others";
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(t);
    }
    return groups;
  }


  validateWizardForm(): boolean {
    const errors: Record<string, string> = {};

    if (!this.wizName.trim()) {
      errors.deviceName = "物名称不能为空";
    } else if (this.wizName.trim().length < 2) {
      errors.deviceName = "物名称至少需要2个字符";
    } else if (this.wizName.trim().length > 50) {
      errors.deviceName = "物名称不能超过50个字符";
    }

    if (this.wizSelectedTemplate && isFieldRequired(this.wizSelectedTemplate.deviceInfo, "address") && !this.wizAddress.trim()) {
      errors.deviceAddress = "物地址是必填字段";
    }

    if (this.wizDriver && this.wizConfigOptions.length > 0) {
      for (const opt of this.wizConfigOptions) {
        if (opt.required) {
          const userValue = this.wizDriverConfig[opt.name];
          const hasUserValue = userValue !== undefined && userValue.trim() !== "";
          const hasDefaultValue = opt.defaultValue && opt.defaultValue.trim() !== "";
          if (!hasUserValue && !hasDefaultValue) {
            errors[`driverConfig.${opt.name}`] = `${opt.label}是必填字段`;
          }
        }
      }
    }

    this.wizValidationErrors = errors;
    return Object.keys(errors).length === 0;
  }


  async submitWizard() {
    if (!this.wizSelectedTemplate) {
      toastError("请先选择物模板");
      return;
    }
    if (!this.validateWizardForm()) {
      toastError("请检查并修正表单中的错误");
      return;
    }
    if (this.wizardSaving) return;

    this.wizardSaving = true;
    try {
      // Build final driver config merging user values with defaults
      const finalDriverConfig: Record<string, string> = {};
      if (this.wizDriver && this.wizConfigOptions.length > 0) {
        for (const opt of this.wizConfigOptions) {
          const userValue = this.wizDriverConfig[opt.name];
          if (userValue !== undefined && userValue !== "") {
            finalDriverConfig[opt.name] = userValue;
          } else if (opt.defaultValue) {
            finalDriverConfig[opt.name] = opt.defaultValue;
          }
        }
      }

      const thingInput = {
        name: this.wizName.trim(),
        displayName: this.wizName.trim(),
        description: this.wizDescription.trim() || undefined,
        address: this.wizAddress.trim() || undefined,
        position: this.wizPosition.trim() || undefined,
        driverName: this.wizDriver || undefined,
        driverOptions: Object.keys(finalDriverConfig).length > 0 ? JSON.stringify(finalDriverConfig) : undefined,
        propertyValues: {},
        enabledCommands: this.wizSelectedTemplate.commands?.map((c: any) => c.name) || [],
        // 树上「+」入口预填的父节点（Task 9）
        parentId: this.wizParentId || undefined,
      };

      const res = await thingApi.createFromTemplate({
        templateId: this.wizSelectedTemplate.id,
        input: thingInput,
      });

      const newThing = res.result;
      if (newThing?.id && this.wizSelectedResourceIds.size > 0) {
        for (const resourceId of this.wizSelectedResourceIds) {
          try {
            await thingApi.attachResource(newThing.id, resourceId);
          } catch {
            // ignore individual failures
          }
        }
      }

      success("物创建成功");
      this.closeWizard();
      // 树上「+」建物后树局部刷新（Task 9）
      if (this.viewMode === "tree") await this.loadThingTree();
      else await this.loadDevices();
    } catch (err: any) {
      toastError(err.message || "物创建失败");
    } finally {
      this.wizardSaving = false;
    }
  }


  // === Render ===


  render() {
    if (this.initialLoading) {
      return html`
        <div class="page-loading">
          <span class="loading-spinner"></span>
          <span>加载中...</span>
        </div>
      `;
    }

    if (this.error) {
      return html`
        <div class="page-error">
          <div class="page-error__message">${this.error}</div>
          <button class="btn btn--primary" @click=${() => this.retryError()}>重试</button>
        </div>
      `;
    }

    if (this.detailLoading && !this.selectedDevice) {
      return html`
        <div class="page-loading">
          <span class="loading-spinner"></span>
          <span>加载中...</span>
        </div>
      `;
    }

    if (this.selectedDevice) {
      return html`${this.renderDeviceDetail()}${this.renderConfirmModal()}${this.renderPendingConfirm()}`;
    }

    const ws = getWorkspaceId() ?? '';
    return html`
      ${this.renderUpgradeBanner()}
      ${this.renderDeviceList()}
      ${
        this.showTemplates
          ? html`<template-library
              .workspaceId=${ws}
              @templates-closed=${() => {
                this.showTemplates = false;
              }}
            ></template-library>`
          : nothing
      }
      ${this.renderConfirmModal()}
      ${this.renderPendingConfirm()}
    `;
  }


  /** 详情加载失败时按 URL 的 thingId 重试（不回列表） */
  private getThingIdFromPath(): string {
    const match = window.location.pathname.match(/^\/things\/([^/?#]+)/);
    return match ? decodeURIComponent(match[1]) : "";
  }


  /** 只按 URL 判定错误页重试方向：残留的 detailThingId 会把详情拉回列表 URL 之下。 */
  private retryError() {
    const thingId = this.getThingIdFromPath();
    if (thingId) void this.loadDeviceDetail(thingId);
    else void this.loadDevices();
  }

  renderToolbar() {
    return html`
      <div class="toolbar">
        <div class="field filter-bar__search">
          <input
            type="text"
            placeholder="搜索物名称..."
            .value=${this.searchName}
            @input=${(e: Event) => { this.searchName = (e.target as HTMLInputElement).value; this.debouncedWriteListUrl(); }}
            @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") { this.page = 1; this.loadDevices(); } }}
          />
        </div>
        <select class="select filter-bar__select" .value=${this.filterStatus} @change=${(e: Event) => { this.filterStatus = (e.target as HTMLSelectElement).value; this.page = 1; this.loadDevices(); }}>
          <option value="">全部状态</option>
          <option value="online">在线</option>
          <option value="offline">离线</option>
          <option value="error">故障</option>
          <option value="maintenance">维护</option>
        </select>
        <select class="select filter-bar__select" .value=${this.filterProtocol} @change=${(e: Event) => { this.filterProtocol = (e.target as HTMLSelectElement).value; this.page = 1; this.loadDevices(); }}>
          <option value="">全部协议</option>
          <option value="modbus-tcp">Modbus TCP</option>
          <option value="modbus-rtu">Modbus RTU</option>
          <option value="mqtt">MQTT</option>
          <option value="onvif">ONVIF</option>
          <option value="snmp">SNMP</option>
        </select>
        <div class="toolbar__spacer"></div>
        <div class="view-toggle" role="group" aria-label="视图切换">
          <button
            class="btn btn--ghost btn--sm view-toggle__btn ${this.viewMode === 'table' ? 'view-toggle__btn--active' : ''}"
            @click=${() => this.setViewMode("table")}
            title="列表视图"
            aria-label="列表视图"
          ><span aria-hidden="true">${icon("list")}</span></button>
          <button
            class="btn btn--ghost btn--sm view-toggle__btn ${this.viewMode === 'grid' ? 'view-toggle__btn--active' : ''}"
            @click=${() => this.setViewMode("grid")}
            title="卡片视图"
            aria-label="卡片视图"
          ><span aria-hidden="true">${icon("grid")}</span></button>
          <button
            class="btn btn--ghost btn--sm view-toggle__btn ${this.viewMode === 'tree' ? 'view-toggle__btn--active' : ''}"
            @click=${() => this.setViewMode("tree")}
            title="树视图"
            aria-label="树视图"
          ><span aria-hidden="true">${icon("tree")}</span></button>
        </div>
        <button class="btn btn--primary" @click=${this.openWizard}>新建物</button>
        <button class="btn btn--outline" @click=${() => { this.showTemplates = true; }}>模板库</button>
        <button class="btn btn--outline" @click=${() => { this.showPairingDialog = true; }}>${t("gatewayPairing.addGateway")}</button>
      </div>
    `;
  }


  renderDeviceList() {
    const hideContent = !!this.listError && this.devices.length === 0 && this.viewMode !== "tree";
    return html`
      <div class="device-list">
        ${this.renderToolbar()}
        ${this.refreshing ? html`<div class="state-refreshing" aria-hidden="true"></div>` : nothing}
        ${this.listError
          ? html`<div class="state-error" role="alert">
              <span class="state-error__message">${this.listError}</span>
              <button class="state-error__retry" @click=${() => this.viewMode === "tree" ? this.loadThingTree() : this.loadDevices()}>重试</button>
            </div>`
          : nothing}
        ${hideContent
          ? nothing
          : html`<div class="device-list__content">
              ${this.viewMode === "tree" ? this.renderTreeView() : this.viewMode === "table" ? this.renderTableView() : this.renderGridView()}
            </div>`}
        ${this.viewMode === "tree" ? nothing : this.renderPagination()}
        ${this.showModal ? this.renderModal() : nothing}
        ${this.showWizard ? this.renderWizard() : nothing}
        ${this.showPairingDialog
          ? html`<gateway-pairing-dialog
              @close=${() => { this.showPairingDialog = false; }}
              @paired=${() => { this.showPairingDialog = false; this.page = 1; this.loadDevices(); }}
            ></gateway-pairing-dialog>`
          : nothing}
      </div>
    `;
  }


  /** 三种视图共用的空态：「筛选无结果」与「暂无物」分开 */
  private renderListEmpty() {
    const filtered = !!(this.searchName || this.filterStatus || this.filterProtocol);
    if (filtered) {
      return html`
        <div class="state-empty state-empty--filtered">
          <div class="state-empty__desc">没有符合筛选条件的物</div>
          <button class="state-empty__action" @click=${this.clearFilters}>清除筛选</button>
        </div>
      `;
    }
    return html`
      <div class="state-empty">
        <div class="state-empty__title">暂无物</div>
        <div class="state-empty__desc">创建第一个物，开始接入设备、空间或产线</div>
        <button class="state-empty__action" @click=${this.openWizard}>新建物</button>
      </div>
    `;
  }


  private clearFilters() {
    this.searchName = "";
    this.filterStatus = "";
    this.filterProtocol = "";
    this.page = 1;
    void this.loadDevices();
  }


  renderPagination() {
    if (this.total === 0) return nothing;
    const items = this.getPaginationItems();
    return html`
      <div class="pagination">
        <button
          class="pagination__btn pagination__btn--arrow"
          ?disabled=${this.page <= 1}
          @click=${() => this.goToPage(this.page - 1)}
          aria-label="上一页"
        >‹</button>
        <div class="pagination__pages">
          ${items.map(item => {
            if (item === '...') {
              return html`<span class="pagination__ellipsis">…</span>`;
            }
            const p = item as number;
            const isActive = p === this.page;
            return html`
              <button
                class="pagination__btn ${isActive ? 'pagination__btn--active' : ''}"
                @click=${() => this.goToPage(p)}
                aria-label="第 ${p} 页"
                aria-current=${isActive ? 'page' : nothing}
              >${p}</button>
            `;
          })}
        </div>
        <button
          class="pagination__btn pagination__btn--arrow"
          ?disabled=${this.page >= this.totalPages}
          @click=${() => this.goToPage(this.page + 1)}
          aria-label="下一页"
        >›</button>
        <span class="pagination__meta">${this.page} / ${this.totalPages}</span>
      </div>
    `;
  }


  /** 树视图（Task 9，D12）：拖拽换父 + 节点「+」新增设备（向导预填 parent_id） */
  renderTreeView() {
    if (this.treeLoading) {
      return html`<div class="page-loading"><span class="loading-spinner"></span><span>加载物树中...</span></div>`;
    }
    if (this.treeError) {
      return html`<div class="state-error" role="alert">
        <span class="state-error__message">${this.treeError}</span>
        <button class="state-error__retry" @click=${() => this.loadThingTree()}>重试</button>
      </div>`;
    }
    if (!this.treeNodes.length) {
      return html`<div class="state-empty">
        <div class="state-empty__title">暂无物</div>
        <div class="state-empty__desc">创建根节点后，可在树上继续挂空间或设备</div>
        <button class="state-empty__action" @click=${this.openWizard}>新建物</button>
      </div>`;
    }
    return html`<div class="card" style="padding: var(--space-3, 12px);">
      ${this.treeTruncated
        ? html`<div class="empty-hint--sm" style="margin-bottom: var(--space-2, 8px);">仅显示前 ${DevicesView.TREE_LIST_LIMIT} 个物（超出部分未加载）</div>`
        : nothing}
      ${renderSceneTree(this.thingTreeHost, this.treeNodes, { editable: true })}
    </div>`;
  }


  renderTableView() {
    const devices = this.devices;
    if (devices.length === 0) {
      return html`<div class="card">${this.renderListEmpty()}</div>`;
    }
    return html`
      <div class="card table-container">
        <table class="data-table">
          <thead>
            <tr>
              <th>物名称</th>
              <th>类型</th>
              <th>协议</th>
              <th>状态</th>
              <th>标签</th>
              <th class="cell-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            ${devices.length === 0
              ? html`<tr><td colspan="6" class="empty-hint">暂无物</td></tr>`
              : devices.map(d => html`
                <tr>
                  <td>
                    <div class="data-table__primary">${d.displayName || d.name}</div>
                    <div class="data-table__secondary">${d.name}</div>
                  </td>
                  <td class="data-table__cell-sm">${d.category || "-"}</td>
                  <td class="data-table__cell-sm">${d.protocolType || d.driverName || "-"}</td>
                  <td>
                    <span class="status-badge">
                      <span class="status-dot" style="background: ${this.statusColor(d.status)};"></span>
                      <span class="status-badge__label">${this.statusLabel(d.status)}</span>
                    </span>
                  </td>
                  <td class="cell-actions">
                    ${this.renderTableCellTags(d)}
                  </td>
                  <td class="cell-actions">
                    <button class="btn btn--ghost btn--sm" @click=${() => this.navigateToDevice(d.id)}>详情</button>
                    <button class="btn btn--ghost btn--sm" @click=${() => this.openEdit(d)}>编辑</button>
                    <button class="btn btn--ghost btn--sm" @click=${() => this.exportDeviceTemplate(d)}>导出模板</button>
                    <button class="btn btn--ghost btn--sm" @click=${() => this.cloneDevice(d)}>克隆</button>
                    <button class="btn btn--ghost btn--sm btn--danger-text" @click=${() => this.deleteDevice(d)}>删除</button>
                  </td>
                </tr>
              `)}
          </tbody>
        </table>
      </div>
    `;
  }


  renderGridView() {
    const devices = this.devices;
    if (devices.length === 0) {
      return html`
        <div class="card">${this.renderListEmpty()}</div>
      `;
    }
    return html`
      <div class="model-grid">
        ${devices.map(d => this.renderDeviceCard(d))}
      </div>
    `;
  }


  renderTableCellTags(d: Thing) {
    const deviceTags = d.tags || [];
    const isEditingTags = this.editingTagsDeviceId === d.id;
    return html`
      <div class="tag-editor-trigger">
        ${deviceTags.slice(0, 3).map(t => html`
          <span class="tag-pill tag-pill--xs">${t.name}</span>
        `)}
        ${deviceTags.length > 3 ? html`<span class="tag-overflow-count">+${deviceTags.length - 3}</span>` : nothing}
        ${deviceTags.length === 0 ? html`<span class="tag-overflow-count">-</span>` : nothing}
        <button
          class="btn btn--ghost btn--sm tag-btn--edit"
          title="管理标签"
          @click=${(e: Event) => { e.stopPropagation(); this.toggleTagEditor(d.id); }}
        >${icons.tag}</button>
      </div>
      ${isEditingTags ? this.renderTagPopover(d, deviceTags) : nothing}
    `;
  }


  renderTagPopover(d: Thing, deviceTags: Tag[]) {
    const keyword = this.tagSearchKeyword.trim();
    const filtered = this.allTags.filter(t => !keyword || t.name.toLowerCase().includes(keyword.toLowerCase()));
    const exactMatch = keyword && this.allTags.some(t => t.name.toLowerCase() === keyword.toLowerCase());
    const showCreate = keyword && !exactMatch;

    return html`
      <div class="tag-popover" @click=${(e: Event) => e.stopPropagation()}>
        <input
          type="text"
          class="tag-popover__search"
          placeholder="搜索或输入新标签名..."
          .value=${this.tagSearchKeyword}
          @input=${(e: Event) => { this.tagSearchKeyword = (e.target as HTMLInputElement).value; }}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Enter' && showCreate) {
              e.preventDefault();
              this.createAndBindTag(d, keyword);
            }
          }}
        />
        <div class="tag-popover__list">
          ${showCreate ? html`
            <button
              class="btn btn--sm tag-btn tag-btn--create"
              ?disabled=${this.tagCreating}
              @click=${() => this.createAndBindTag(d, keyword)}
            >
              <span class="flex-mid gap-1">
                ${this.tagCreating ? html`<span class="tag-spinner"></span>` : icons.plus}
                创建标签「${keyword}」
              </span>
            </button>
          ` : nothing}
          ${filtered.map(t => {
              const bound = deviceTags.some(dt => dt.id === t.id);
              return html`
                <button
                  class="btn btn--sm tag-btn ${bound ? 'tag-btn--bound' : 'tag-btn--unbound'}"
                  ?disabled=${this.tagSaving}
                  @click=${() => this.toggleTag(d, t)}
                >
                  <span class="flex-mid gap-1">
                    ${bound ? icons.check : icons.plus}
                    ${t.name}
                  </span>
                </button>
              `;
            })}
          ${filtered.length === 0 && !showCreate
            ? html`<span class="tag-no-match">无匹配标签，输入关键字创建新标签</span>`
            : nothing}
        </div>
      </div>
    `;
  }


  renderDeviceCard(d: Thing) {
    const deviceTags = d.tags || [];
    const visibleTags = deviceTags.slice(0, 3);
    const hiddenTagCount = deviceTags.length - 3;
    const isEditingTags = this.editingTagsDeviceId === d.id;

    // Middle content for tooltip
    const infoLines = [
      d.category || null,
      d.protocolType || d.driverName || null,
      d.address || null,
    ].filter(Boolean);
    const infoTooltip = infoLines.join('\n');

    return html`
      <div class="device-card__wrap">
        <div class="card device-card">
          <!-- Header -->
          <div class="device-card__header">
            <div class="device-card__header-left">
              <span class="status-dot status-dot--sm" style="background: ${this.statusColor(d.status)};" aria-hidden="true"></span>
              <span class="status-badge__label">${this.statusLabel(d.status)}</span>
              <span class="device-card__title" title="${d.displayName || d.name}">${d.displayName || d.name}</span>
              ${d.linked_gateway ? html`<span class="device-card__gateway-tag">via gateway</span>` : nothing}
            </div>
            <div class="device-card__actions">
              <button
                class="btn btn--ghost btn--sm device-card__action-btn"
                title="编辑"
                @click=${(e: Event) => { e.stopPropagation(); this.openEdit(d); }}
              >${icons.edit}</button>
              <button
                class="btn btn--ghost btn--sm device-card__action-btn btn--danger-text"
                title="删除"
                @click=${(e: Event) => { e.stopPropagation(); this.deleteDevice(d); }}
              >${icons.trash2}</button>
            </div>
          </div>

          <!-- Info -->
          <div
            class="device-card__body"
            role="button"
            tabindex="0"
            title="${infoTooltip}"
            @click=${() => this.navigateToDevice(d.id)}
            @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.navigateToDevice(d.id); } }}
          >
            <div class="device-card__info">
              ${d.category ? html`
                <div class="device-card__info-row">
                  <span class="device-card__info-label">类型</span>
                  <span class="device-card__info-value">${d.category}</span>
                </div>
              ` : nothing}
              ${d.protocolType || d.driverName ? html`
                <div class="device-card__info-row">
                  <span class="device-card__info-label">协议</span>
                  <span class="device-card__info-value">${d.protocolType || d.driverName}</span>
                </div>
              ` : nothing}
              ${d.address ? html`
                <div class="device-card__info-row">
                  <span class="device-card__info-label">地址</span>
                  <span class="device-card__info-value">${d.address}</span>
                </div>
              ` : nothing}
            </div>
          </div>

          <!-- Footer -->
          <div class="device-card__footer">
            ${visibleTags.map(t => html`
              <span class="tag-pill">${t.name}</span>
            `)}
            ${hiddenTagCount > 0 ? html`
              <span class="tag-pill tag-pill--muted" title="${deviceTags.slice(3).map(t => t.name).join(', ')}">
                +${hiddenTagCount}
              </span>
            ` : nothing}
            ${deviceTags.length === 0 ? html`<span class="inline-muted" style="font-size: var(--text-xs);">无标签</span>` : nothing}
            <button
              class="btn btn--ghost btn--sm tag-btn--edit-card"
              title="管理标签"
              @click=${(e: Event) => { e.stopPropagation(); this.toggleTagEditor(d.id); }}
            >${icons.tag}</button>
          </div>
        </div>

        <!-- Tag editor popover -->
        ${isEditingTags ? this.renderTagPopover(d, deviceTags) : nothing}
      </div>
    `;
  }


  // === Resource Modal (unified: upload + pick existing) ===


  removeKnowledgeDoc(doc: any) {
    const thingId = this.selectedDevice?.thing?.id;
    if (!thingId || !doc.id) return;
    this.askConfirm({
      actionName: `确定移除「${doc.name || doc.filePath || '文档'}」？`,
      danger: true,
      onConfirm: async () => {
        try {
          await thingApi.detachResource(thingId, doc.id);
          success('已移除');
          await this.loadDeviceDetail(thingId);
        } catch (err: any) { toastError(err.message || '移除失败'); }
      },
    });
  }


  async saveDocDesc(doc: any) {
    if (this._editDescValue === (doc.description || '')) { this.editingDescId = null; return; }
    const wsId = (this.selectedDevice?.thing as any)?.workspaceId || 'default';
    try {
      await apiPut(`/workspaces/${wsId}/resources/${doc.id}`, {
        description: this._editDescValue || null,
      });
      doc.description = this._editDescValue || null;
      this.editingDescId = null;
      this.requestUpdate();
    } catch (err: any) {
      toastError(err.message || '保存描述失败');
    }
  }


  @state() editingDocId: string | null = null;

  @state() editingDocTags: string[] = [];

  @state() editingDescId: string | null = null;

  _editDescValue = '';

  @state() tagPopoverSearch = '';


  // Knowledge doc tag editing — reuses device card tag popover pattern

  startEditDoc(doc: any) {
    this.editingDocId = doc.id;
    this.editingDocTags = (typeof doc.tags === 'string' ? JSON.parse(doc.tags || '[]') : doc.tags) || [];
    this.tagSearchKeyword = '';
    this.requestUpdate();
  }


  toggleDocTagString(tagName: string) {
    if (this.editingDocTags.includes(tagName)) {
      this.editingDocTags = this.editingDocTags.filter(t => t !== tagName);
    } else {
      this.editingDocTags = [...this.editingDocTags, tagName];
    }
    this.requestUpdate();
    this._saveDocTagsDebounced();
  }


  createDocTag(tagName: string) {
    if (tagName && !this.editingDocTags.includes(tagName)) {
      this.editingDocTags = [...this.editingDocTags, tagName];
    }
    this.tagSearchKeyword = '';
    this.requestUpdate();
    this._saveDocTagsDebounced();
  }


  private _docTagSaveTimer: any = null;

  private _saveDocTagsDebounced() {
    clearTimeout(this._docTagSaveTimer);
    this._docTagSaveTimer = setTimeout(async () => {
      const docId = this.editingDocId;
      const wsId = (this.selectedDevice?.thing as any)?.workspaceId || 'default';
      try {
        await apiPut(`/workspaces/${wsId}/resources/${docId}`, { tags: this.editingDocTags });
        // Update local state immediately
        const idx = ((this.selectedDevice as any)?.knowledgeDocs || []).findIndex((d: any) => d.id === docId);
        if (idx >= 0) {
          (this.selectedDevice as any).knowledgeDocs[idx].tags = JSON.stringify(this.editingDocTags);
          this.requestUpdate();
        }
      } catch (err: any) {
        toastError(err.message || '保存标签失败');
      }
    }, 300);
  }


  renderDocTagPopover() {
    const keyword = this.tagSearchKeyword.trim();
    const exactMatch = keyword && this.editingDocTags.some(t => t.toLowerCase() === keyword.toLowerCase());
    const showCreate = keyword && !exactMatch;
    return html`
      <div class="tag-popover" @click=${(e: Event) => e.stopPropagation()}>
        <input type="text" class="tag-popover__search" placeholder="搜索或输入新标签…"
          .value=${this.tagSearchKeyword}
          @input=${(e: Event) => { this.tagSearchKeyword = (e.target as HTMLInputElement).value; }}
          @keydown=${(e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); this.createDocTag(this.tagSearchKeyword.trim()); } }} />
        <div class="tag-popover__list">
          ${showCreate ? html`
            <button class="btn btn--sm tag-btn tag-btn--create" @click=${() => this.createDocTag(keyword)}>
              <span class="flex-mid gap-1">${icons.plus} 创建标签「${keyword}」</span>
            </button>
          ` : nothing}
          ${this.editingDocTags.map(t => {
            const show = !keyword || t.toLowerCase().includes(keyword.toLowerCase());
            return show ? html`
              <button class="btn btn--sm tag-btn tag-btn--bound" @click=${() => this.toggleDocTagString(t)}>
                <span class="flex-mid gap-1">${icons.check} ${t}</span>
              </button>
            ` : nothing;
          })}
          ${this.editingDocTags.length === 0 && !showCreate ? html`
            <div style="padding:var(--space-2);font-size:var(--text-xs);color:var(--muted);text-align:center;">输入标签名称，按回车添加</div>
          ` : nothing}
        </div>
      </div>
    `;
  }


  @state() showResourceModal = false;

  @state() resourceModalTab: 'upload' | 'existing' | 'text' = 'upload';

  @state() uploadFile: File | null = null;

  @state() uploadSaving = false;

  @state() uploadDragOver = false;

  @state() textDocTitle = '';

  @state() textDocContent = '';

  @state() unassignedResources: any[] = [];

  @state() resourcePickLoading = false;


  openAddResourceModal() {
    this.showResourceModal = true;
    this.resourceModalTab = 'upload';
    this.uploadFile = null;
    this.textDocTitle = '';
    this.textDocContent = '';
    this.uploadSaving = false;
    this.unassignedResources = [];
    this.loadUnassignedForPicker();
  }


  closeResourceModal() {
    this.showResourceModal = false;
  }


  async loadUnassignedForPicker() {
    this.resourcePickLoading = true;
    try {
      const res = await thingApi.listUnassignedResources();
      this.unassignedResources = res.result || [];
    } catch { this.unassignedResources = []; }
    finally { this.resourcePickLoading = false; }
  }


  async submitTextDoc() {
    if (!this.textDocTitle.trim()) return;
    const thingId = this.selectedDevice?.thing?.id;
    const wsId = (this.selectedDevice?.thing as any)?.workspaceId || 'default';
    if (!thingId) return;
    this.uploadSaving = true;
    try {
      const res = await thingApi.createDocument(wsId, this.textDocTitle.trim(), this.textDocContent);
      if (res.result?.id) {
        await thingApi.attachResource(thingId, res.result.id);
      }
      success('文档已保存');
      this.closeResourceModal();
      this.textDocTitle = ''; this.textDocContent = '';
      await this.loadDeviceDetail(thingId);
    } catch (err: any) { toastError(err.message || '保存失败'); }
    finally { this.uploadSaving = false; }
  }


  async submitUploadFromModal() {
    const file = this.uploadFile;
    if (!file) return;
    const thingId = this.selectedDevice?.thing?.id;
    const wsId = (this.selectedDevice?.thing as any)?.workspaceId || 'default';
    if (!thingId) return;
    this.uploadSaving = true;
    try {
      await thingApi.uploadFileToThing(thingId, wsId, file, file.name);
      success('文件已上传');
      this.closeResourceModal();
      await this.loadDeviceDetail(thingId);
    } catch (err: any) { toastError(err.message || '上传失败'); }
    finally { this.uploadSaving = false; }
  }


  async attachExistingResource(resourceId: string) {
    const thingId = this.selectedDevice?.thing?.id;
    if (!thingId) return;
    try {
      await thingApi.attachResource(thingId, resourceId);
      success('已添加');
      this.closeResourceModal();
      await this.loadDeviceDetail(thingId);
    } catch (err: any) { toastError(err.message || '添加失败'); }
  }


  renderResourceModal() {
    return html`
      <div class="modal-overlay resource-modal-overlay" role="dialog" aria-modal="true" @click=${this.closeResourceModal}>
        <div class="modal" style="max-width:520px;" @click=${(e: Event) => e.stopPropagation()}>
          <div class="modal-header">
            <span>添加文档</span>
            <button class="btn btn--icon" aria-label="关闭" @click=${this.closeResourceModal}>&times;</button>
          </div>
          <div class="modal-body" style="padding:0;">
            <div style="display:flex; border-bottom:1px solid var(--border); padding:0 var(--space-4);">
              <button class="kb-modal-tab ${this.resourceModalTab === 'upload' ? 'kb-modal-tab--active' : ''}" @click=${() => { this.resourceModalTab = 'upload'; }}>上传文件</button>
              <button class="kb-modal-tab ${this.resourceModalTab === 'text' ? 'kb-modal-tab--active' : ''}" @click=${() => { this.resourceModalTab = 'text'; }}>写文档</button>
              <button class="kb-modal-tab ${this.resourceModalTab === 'existing' ? 'kb-modal-tab--active' : ''}" @click=${() => { this.resourceModalTab = 'existing'; }}>从工作区选择</button>
            </div>
            <div style="padding:var(--space-4);">
              ${this.resourceModalTab === 'upload' ? html`
                <div class="kb-dropzone ${this.uploadDragOver ? 'kb-dropzone--active' : ''}"
                  @dragover=${(e: DragEvent) => { e.preventDefault(); this.uploadDragOver = true; }}
                  @dragleave=${() => { this.uploadDragOver = false; }}
                  @drop=${(e: DragEvent) => { e.preventDefault(); this.uploadDragOver = false; const files = e.dataTransfer?.files; if (files?.length) { this.uploadFile = files[0]; } }}>
                  <label class="kb-dropzone__label">
                    <input type="file" class="kb-dropzone__input"
                      @change=${(e: Event) => { this.uploadFile = (e.target as HTMLInputElement).files?.[0] || null; }} />
                    <div class="kb-dropzone__icon">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="28" height="28">
                        <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12" />
                      </svg>
                    </div>
                    <div class="kb-dropzone__text">${this.uploadFile ? this.uploadFile.name : '点击选择或拖放文件到此处'}</div>
                    <div class="kb-dropzone__hint">上传到工作区并自动关联到当前物</div>
                  </label>
                </div>
                <div style="margin-top: var(--space-3); text-align: right;">
                  <button class="btn btn--ghost btn--sm" @click=${this.closeResourceModal}>取消</button>
                  <button class="btn btn--primary btn--sm" style="margin-left:var(--space-2);" ?disabled=${this.uploadSaving || !this.uploadFile} @click=${this.submitUploadFromModal}>${this.uploadSaving ? '上传中…' : '上传'}</button>
                </div>
              ` : this.resourceModalTab === 'text' ? html`
                <div class="field"><input class="input" placeholder="文档标题" .value=${this.textDocTitle} @input=${(e: Event) => { this.textDocTitle = (e.target as HTMLInputElement).value; }} /></div>
                <div class="field"><textarea class="input" rows="6" placeholder="文档内容…" .value=${this.textDocContent} @input=${(e: Event) => { this.textDocContent = (e.target as HTMLTextAreaElement).value; }}></textarea></div>
                <div style="text-align:right;">
                  <button class="btn btn--ghost btn--sm" @click=${this.closeResourceModal}>取消</button>
                  <button class="btn btn--primary btn--sm" style="margin-left:var(--space-2);" ?disabled=${this.uploadSaving || !this.textDocTitle.trim()} @click=${this.submitTextDoc}>${this.uploadSaving ? '保存中…' : '保存'}</button>
                </div>
              ` : html`
                ${this.resourcePickLoading ? html`<div class="kb-picker__loading">加载中…</div>`
                : this.unassignedResources.length === 0 ? html`<div class="kb-picker__empty">当前工作区没有未关联的资源</div>`
                : html`<div class="kb-picker__list" style="max-height:300px;">
                  ${this.unassignedResources.map((r: any) => html`
                    <div class="kb-picker__item" @click=${() => this.attachExistingResource(r.id)}>
                      <span class="kb-picker__item-icon">&#128196;</span>
                      <span class="kb-picker__item-name">${r.name || r.filePath || '未命名'}</span>
                      <span class="kb-picker__item-type">${r.resourceType || ''}</span>
                    </div>
                  `)}
                </div>`}
              `}
            </div>
          </div>
        </div>
      </div>
    `;
  }


  formatCondition(cond: AlarmCondition): string {
    switch (cond.type) {
      case "threshold": {
        const opLabels: Record<string, string> = {
          greater_than: ">", less_than: "<", greater_than_or_equal: "≥",
          less_than_or_equal: "≤", equal: "=", not_equal: "≠",
        };
        return `${opLabels[cond.operator] || cond.operator} ${cond.value}`;
      }
      case "range": {
        const lo = cond.min != null ? cond.min : "-∞";
        const hi = cond.max != null ? cond.max : "+∞";
        return `${lo} ~ ${hi}`;
      }
      case "change": {
        const dir = cond.changeType === "increase" ? "上升" : cond.changeType === "decrease" ? "下降" : "变化";
        return `${dir} > ${cond.threshold}`;
      }
      case "composite": {
        return `${cond.conditions.length} 个条件 (${cond.operator})`;
      }
      default: return "—";
    }
  }


  statusLabel2(status: string): string {
    const s = status?.toLowerCase();
    const m: Record<string, string> = { active: "活跃", acknowledged: "已确认", resolved: "已解决", suppressed: "已抑制" };
    return m[s] || status;
  }


  renderRuleModal(_thingId: string, properties: any[]) {
    const isEdit = !!this.editingRule;
    const ruleTypeOptions: { value: RuleType; label: string }[] = [
      { value: "threshold", label: "阈值比较" },
      { value: "range", label: "范围判断" },
      { value: "change", label: "变化检测" },
      { value: "composite", label: "组合条件" },
    ];
    const levelOptions: AlarmLevel[] = ["Info", "Warning", "Error", "Critical"];
    const opOptions: { value: ComparisonOperator; label: string }[] = [
      { value: "greater_than", label: "大于 ( > )" },
      { value: "less_than", label: "小于 ( < )" },
      { value: "greater_than_or_equal", label: "大于等于 ( ≥ )" },
      { value: "less_than_or_equal", label: "小于等于 ( ≤ )" },
      { value: "equal", label: "等于 ( = )" },
      { value: "not_equal", label: "不等于 ( ≠ )" },
    ];
    const channelOptions: { value: NotificationChannelType; label: string }[] = [
      { value: "Email", label: "邮件" },
      { value: "Sms", label: "短信" },
      { value: "Webhook", label: "Webhook" },
      { value: "Sse", label: "SSE" },
    ];

    return html`
      <div class="modal-overlay device-edit-overlay rule-edit-overlay" role="dialog" aria-modal="true"
        aria-label=${isEdit ? "编辑告警规则" : "添加告警规则"}
        @click=${this.closeRuleModal}>
        <div class="device-edit-dialog" style="max-width: 600px;" @click=${(e: Event) => e.stopPropagation()}>
          <!-- Header -->
          <div class="device-edit-header">
            <div class="device-edit-header__left">
              <span class="device-edit-header__icon" style="background: var(--warning-subtle, rgba(245,158,11,0.1)); color: var(--warning, #f59e0b);">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20">
                  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                  <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
                </svg>
              </span>
              <div>
                <h2 class="device-edit-header__title">${isEdit ? '编辑告警规则' : '添加告警规则'}</h2>
                <span class="device-edit-header__sub">物: ${this.selectedDevice?.thing?.displayName || this.selectedDevice?.thing?.name}</span>
              </div>
            </div>
            <button class="device-edit-close" @click=${this.closeRuleModal} aria-label="关闭">&times;</button>
          </div>

          <!-- Body -->
          <div class="device-edit-body rule-modal-body">
            <!-- Basic info -->
            <div class="field-group">
              <div class="field">
                <label class="label">规则名称 <span style="color: var(--danger);">*</span></label>
                <input class="input" type="text" placeholder="例如: 温度过高告警"
                  .value=${this.ruleFormName}
                  @input=${(e: any) => { this.ruleFormName = e.target.value; }} />
              </div>
              <div class="field">
                <label class="label">描述</label>
                <input class="input" type="text" placeholder="可选描述"
                  .value=${this.ruleFormDesc}
                  @input=${(e: any) => { this.ruleFormDesc = e.target.value; }} />
              </div>
              <div class="field">
                <label class="label">关联属性</label>
                <select class="select" @change=${(e: any) => { this.ruleFormPropertyId = e.target.value; }}>
                  ${properties.map((p: any) => html`
                    <option value=${p.id} ?selected=${p.id === this.ruleFormPropertyId || p.name === this.ruleFormPropertyId}>${p.displayName || p.name} (${p.dataType || "string"})</option>
                  `)}
                </select>
              </div>
            </div>

            <!-- Rule type -->
            <div class="field rule-modal-section">
              <label class="label">规则类型</label>
              <div class="rule-type-tabs">
                ${ruleTypeOptions.map(opt => html`
                  <button class="rule-type-tab ${this.ruleFormType === opt.value ? 'rule-type-tab--active' : ''}"
                    @click=${() => { this.ruleFormType = opt.value; }}>
                    ${opt.label}
                  </button>
                `)}
              </div>
            </div>

            <!-- Condition builder -->
            <div class="condition-builder">
              ${this.ruleFormType === "threshold" ? html`
                <div class="condition-row">
                  <select class="select" .value=${this.ruleFormOperator}
                    @change=${(e: any) => { this.ruleFormOperator = e.target.value; }}>
                    ${opOptions.map(o => html`<option value=${o.value}>${o.label}</option>`)}
                  </select>
                  <input class="input condition-input--value" type="number"
                    .value=${String(this.ruleFormValue)}
                    @input=${(e: any) => { this.ruleFormValue = parseFloat(e.target.value) || 0; }}
                    placeholder="阈值" />
                </div>
              ` : nothing}

              ${this.ruleFormType === "range" ? html`
                <div class="condition-row">
                  <input class="input condition-input--value" type="number"
                    .value=${String(this.ruleFormMin)}
                    @input=${(e: any) => { this.ruleFormMin = parseFloat(e.target.value) || 0; }}
                    placeholder="最小值" />
                  <span class="condition-separator">~</span>
                  <input class="input condition-input--value" type="number"
                    .value=${String(this.ruleFormMax)}
                    @input=${(e: any) => { this.ruleFormMax = parseFloat(e.target.value) || 0; }}
                    placeholder="最大值" />
                </div>
              ` : nothing}

              ${this.ruleFormType === "change" ? html`
                <div class="condition-row condition-row--wrap">
                  <select class="select" .value=${this.ruleFormChangeType}
                    @change=${(e: any) => { this.ruleFormChangeType = e.target.value; }}>
                    <option value="any">任意变化</option>
                    <option value="increase">上升</option>
                    <option value="decrease">下降</option>
                  </select>
                  <span class="condition-label">超过</span>
                  <input class="input condition-input--sm" type="number"
                    .value=${String(this.ruleFormChangeThreshold)}
                    @input=${(e: any) => { this.ruleFormChangeThreshold = parseFloat(e.target.value) || 0; }}
                    placeholder="阈值" />
                  <span class="condition-label">在</span>
                  <input class="input condition-input--xs" type="number"
                    .value=${String(this.ruleFormChangeWindow)}
                    @input=${(e: any) => { this.ruleFormChangeWindow = parseInt(e.target.value) || 0; }}
                    placeholder="秒" />
                  <span class="condition-label">秒内</span>
                </div>
              ` : nothing}

              ${this.ruleFormType === "composite" ? html`
                <div class="composite-header">
                  <select class="select" .value=${this.ruleFormLogicOp}
                    @change=${(e: any) => { this.ruleFormLogicOp = e.target.value; }}>
                    <option value="and">AND (全部满足)</option>
                    <option value="or">OR (任一满足)</option>
                    <option value="not">NOT (取反)</option>
                  </select>
                  <button class="btn btn--ghost btn--xs" @click=${this.addCompositeCondition}>+ 添加子条件</button>
                </div>
                ${this.ruleCompositeConditions.map((cond, i) => html`
                  <div class="condition-row condition-sub-row">
                    <span class="condition-sub-row__index">#${i + 1}</span>
                    <select class="select condition-sub-row__op"
                      .value=${cond.type === "threshold" ? cond.operator : "greater_than"}
                      @change=${(e: any) => {
                        const c = this.ruleCompositeConditions[i];
                        if (c.type === "threshold") {
                          this.updateCompositeCondition(i, { ...c, operator: e.target.value });
                        }
                      }}>
                      ${opOptions.map(o => html`<option value=${o.value}>${o.label}</option>`)}
                    </select>
                    <input class="input condition-input--xs" type="number"
                      .value=${String(cond.type === "threshold" ? cond.value : 0)}
                      @input=${(e: any) => {
                        const c = this.ruleCompositeConditions[i];
                        if (c.type === "threshold") {
                          this.updateCompositeCondition(i, { ...c, value: parseFloat(e.target.value) || 0 });
                        }
                      }} />
                    <button class="btn btn--ghost btn--xs btn--danger-text"
                      @click=${() => this.removeCompositeCondition(i)}>✕</button>
                  </div>
                `)}
              ` : nothing}
            </div>

            <!-- Alarm level -->
            <div class="field rule-modal-section">
              <label class="label">告警级别</label>
              <div class="level-selector">
                ${levelOptions.map(lvl => {
                  const colors: Record<string, string> = {
                    Info: "var(--info, #3498db)", Warning: "var(--warning, #f39c12)",
                    Error: "var(--danger, #e74c3c)", Critical: "var(--critical, #9b59b6)",
                  };
                  return html`
                    <button class="level-chip ${this.ruleFormLevel === lvl ? 'level-chip--active' : ''}"
                      style="--chip-color: ${colors[lvl] || 'var(--muted)'};"
                      @click=${() => { this.ruleFormLevel = lvl; }}>
                      ${levelLabel(lvl)}
                    </button>
                  `;
                })}
              </div>
            </div>

            <!-- Notification config -->
            <div class="field rule-modal-section">
              <label class="label checkbox-label">
                <input type="checkbox" class="checkbox-label__input"
                  .checked=${this.ruleFormNotifyEnabled}
                  @change=${(e: any) => { this.ruleFormNotifyEnabled = e.target.checked; }} />
                启用通知
              </label>
            </div>

            ${this.ruleFormNotifyEnabled ? html`
              <div class="notification-config">
                <div class="field">
                  <label class="label field__label-sm">通知渠道</label>
                  <div class="channel-chips">
                    ${channelOptions.map(ch => html`
                      <button class="channel-chip ${this.ruleFormNotifyChannels.includes(ch.value) ? 'channel-chip--active' : ''}"
                        @click=${() => this.toggleChannel(ch.value)}>
                        ${ch.label}
                      </button>
                    `)}
                  </div>
                </div>
                <div class="field">
                  <label class="label field__label-sm">接收人</label>
                  <input class="input" type="text" placeholder="邮箱或手机号，逗号分隔"
                    .value=${this.ruleFormNotifyRecipients}
                    @input=${(e: any) => { this.ruleFormNotifyRecipients = e.target.value; }} />
                </div>
              </div>
            ` : nothing}
          </div>

          <!-- Footer -->
          <div class="rule-modal-footer">
            <button class="btn btn--ghost" @click=${this.closeRuleModal}>取消</button>
            <button class="btn btn--primary" ?disabled=${this.ruleSaving} @click=${this.saveRule}>
              ${this.ruleSaving ? "保存中..." : isEdit ? "保存修改" : "创建规则"}
            </button>
          </div>
        </div>
      </div>
    `;
  }


  renderModal() {
    const isEdit = !!this.editingDevice;
    const tabs: { key: 'basic' | 'driver' | 'properties' | 'commands'; label: string }[] = [
      { key: 'basic', label: '基本信息' },
      { key: 'driver', label: '驱动配置' },
      { key: 'properties', label: `属性${this.formProperties.length ? ` (${this.formProperties.length})` : ''}` },
      { key: 'commands', label: `命令${this.formCommands.length ? ` (${this.formCommands.length})` : ''}` },
    ];

    return html`
      <div class="modal-overlay device-edit-overlay thing-edit-overlay" role="dialog" aria-modal="true"
        aria-label="${isEdit ? '编辑物' : '新建物'}"
        @click=${this.closeModal}>
        <div class="device-edit-dialog" @click=${(e: Event) => e.stopPropagation()}>
          <!-- Header -->
          <div class="device-edit-header">
            <div class="device-edit-header__left">
              <span class="device-edit-header__icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20">
                  <rect x="2" y="3" width="20" height="14" rx="2" ry="2"/>
                  <line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>
                </svg>
              </span>
              <div>
                <h2 class="device-edit-header__title">
                  ${isEdit ? html`编辑物 — <strong>${this.editingDevice!.name}</strong>` : '新建物'}
                </h2>
                ${isEdit && this.editingDevice!.displayName ? html`<span class="device-edit-header__sub">${this.editingDevice!.displayName}</span>` : nothing}
              </div>
            </div>
            <button class="device-edit-close" @click=${this.closeModal} aria-label="关闭">&times;</button>
          </div>

          <!-- Tabs -->
          <div class="device-edit-tabs">
            ${tabs.map(t => html`
              <button class="device-edit-tab ${this.formModalTab === t.key ? 'active' : ''}"
                @click=${() => { this.formModalTab = t.key; }}>
                ${t.label}
              </button>
            `)}
          </div>

          <!-- Body -->
          <div class="device-edit-body">
            ${this.formModalTab === 'basic' ? this.renderBasicInfoTab() : nothing}
            ${this.formModalTab === 'driver' ? this.renderDriverTab() : nothing}
            ${this.formModalTab === 'properties' ? this.renderPropertiesTab() : nothing}
            ${this.formModalTab === 'commands' ? this.renderCommandsTab() : nothing}
          </div>

          <!-- Footer -->
          <div class="device-edit-footer">
            <button class="btn btn--ghost" @click=${this.closeModal}>取消</button>
            <button class="btn btn--primary" ?disabled=${this.saving || !this.formName.trim()} @click=${this.saveForm}>
              ${this.saving ? '保存中...' : '保存'}
            </button>
          </div>
        </div>
      </div>
    `;
  }


  private renderBasicInfoTab() {
    return html`
      <div class="edit-section">
        <div class="edit-section__header">
          <span class="edit-section__title">基本信息</span>
          <span class="edit-section__hint">必填字段标记 *</span>
        </div>
        <div class="edit-grid edit-grid--2col">
          <div class="edit-field edit-field--required">
            <label class="edit-field__label">物名称</label>
            <input type="text" class="edit-field__input"
              placeholder="输入物名称" .value=${this.formName}
              @input=${(e: any) => { this.formName = e.target.value; }} />
          </div>
          <div class="edit-field">
            <label class="edit-field__label">物类型</label>
            <input type="text" class="edit-field__input"
              placeholder="如 sensor, gateway" .value=${this.formType}
              @input=${(e: any) => { this.formType = e.target.value; }} />
          </div>
          <div class="edit-field">
            <label class="edit-field__label">地址</label>
            <input type="text" class="edit-field__input"
              placeholder="如 192.168.1.100" .value=${this.formAddress}
              @input=${(e: any) => { this.formAddress = e.target.value; }} />
          </div>
          <div class="edit-field">
            <label class="edit-field__label">端口</label>
            <input type="number" class="edit-field__input"
              placeholder="如 502" .value=${this.formPort}
              @input=${(e: any) => { this.formPort = e.target.value; }} />
          </div>
          <div class="edit-field">
            <label class="edit-field__label">协议</label>
            <input type="text" class="edit-field__input"
              placeholder="如 modbus-tcp, mqtt" .value=${this.formProtocol}
              @input=${(e: any) => { this.formProtocol = e.target.value; }} />
          </div>
          <div class="edit-field">
            <label class="edit-field__label">位置</label>
            <input type="text" class="edit-field__input"
              placeholder="如 机房A-3F" .value=${this.formPosition}
              @input=${(e: any) => { this.formPosition = e.target.value; }} />
          </div>
          <div class="edit-field">
            <label class="edit-field__label">厂商</label>
            <input type="text" class="edit-field__input"
              placeholder="可选" .value=${this.formManufacturer}
              @input=${(e: any) => { this.formManufacturer = e.target.value; }} />
          </div>
          <div class="edit-field">
            <label class="edit-field__label">型号</label>
            <input type="text" class="edit-field__input"
              placeholder="可选" .value=${this.formModel}
              @input=${(e: any) => { this.formModel = e.target.value; }} />
          </div>
        </div>
        <div class="edit-field edit-field--full" style="margin-top:4px">
          <label class="edit-field__label">描述</label>
          <textarea class="edit-field__textarea"
            placeholder="可选的物描述信息" .value=${this.formDescription}
            @input=${(e: any) => { this.formDescription = e.target.value; }} rows="2"></textarea>
        </div>
        <!-- Tags -->
        <div class="edit-field edit-field--full" style="margin-top:8px">
          <label class="edit-field__label">标签</label>
          <div class="edit-tags-bar">
            ${this.editingDevice?.tags?.map((t: Tag) => html`
              <span class="edit-tag-pill">
                ${t.name}
                <button class="edit-tag-pill__remove" @click=${() => this.toggleTag(this.editingDevice!, t)} title="移除绑定">&times;</button>
              </span>
            `)}
            ${(!this.editingDevice?.tags || this.editingDevice.tags.length === 0) ? html`<span class="edit-hint" style="padding:0">暂无标签</span>` : nothing}
            <button class="edit-tag-add-btn" @click=${() => { this.editingTagsDeviceId = this.editingTagsDeviceId ? null : this.editingDevice?.id || null; }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12">
                <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
              </svg>
              添加标签
            </button>
            ${this.editingTagsDeviceId ? html`
              <div class="edit-inline-tag-popover">
                <input type="text" class="tag-popover__search" style="margin:0"
                  placeholder="搜索或输入新标签..."
                  .value=${this.tagSearchKeyword}
                  @input=${(e: Event) => { this.tagSearchKeyword = (e.target as HTMLInputElement).value; }}
                  @keydown=${(e: KeyboardEvent) => {
                    if (e.key === 'Enter') {
                      const kw = this.tagSearchKeyword.trim();
                      if (kw && this.editingDevice && !this.allTags.some(t => t.name.toLowerCase() === kw.toLowerCase())) {
                        this.createAndBindTag(this.editingDevice, kw);
                      }
                    }
                  }} />
                <div style="max-height:120px;overflow-y:auto;display:flex;flex-wrap:wrap;gap:4px;padding:4px 0">
                  ${this.tagSearchKeyword.trim() && !this.allTags.some(t => t.name.toLowerCase() === this.tagSearchKeyword.trim().toLowerCase()) ? html`
                    <button class="btn btn--sm tag-btn tag-btn--create"
                      ?disabled=${this.tagCreating}
                      @click=${() => this.createAndBindTag(this.editingDevice!, this.tagSearchKeyword.trim())}>
                      + 创建「${this.tagSearchKeyword.trim()}」
                    </button>
                  ` : nothing}
                  ${this.allTags.filter(t => !this.tagSearchKeyword || t.name.toLowerCase().includes(this.tagSearchKeyword.toLowerCase())).map(t => {
                    const bound = (this.editingDevice?.tags || []).some(dt => dt.id === t.id);
                    return html`
                      <button class="btn btn--sm tag-btn ${bound ? 'tag-btn--bound' : 'tag-btn--unbound'}"
                        ?disabled=${this.tagSaving}
                        @click=${() => this.toggleTag(this.editingDevice!, t)}>
                        ${bound ? icons.check : icons.plus} ${t.name}
                      </button>
                    `;
                  })}
                </div>
              </div>
            ` : nothing}
          </div>
        </div>
      </div>
    `;
  }


  private renderDriverTab() {
    return html`
      <div class="edit-section">
        <div class="edit-section__header">
          <span class="edit-section__title">驱动配置</span>
          <span class="edit-section__hint">选择驱动后自动加载配置项</span>
        </div>
        <div class="edit-field">
          <label class="edit-field__label">驱动</label>
          <select class="edit-field__select" .value=${this.formDriver} @change=${this.onFormDriverChange}>
            <option value="">不使用驱动</option>
            ${this.driverNames.map(name => html`
              <option value=${name} ?selected=${name === this.formDriver}>${name}</option>
            `)}
          </select>
        </div>
        ${this.formDriverConfigLoading ? html`
          <div class="edit-driver-loading">
            <span class="tag-spinner"></span> 加载驱动配置...
          </div>
        ` : this.formDriverConfigOptions.length > 0 ? html`
          <div class="edit-grid edit-grid--2col" style="margin-top:12px">
            ${this.formDriverConfigOptions.map(opt => html`
              <div class="edit-field ${opt.required ? 'edit-field--required' : ''}">
                <label class="edit-field__label" title=${opt.description || ''}>${opt.label || opt.name}</label>
                ${opt.optionType === 'boolean' ? html`
                  <select class="edit-field__select"
                    .value=${this.formDriverConfig[opt.name] || ''}
                    @change=${(e: any) => { this.formDriverConfig = { ...this.formDriverConfig, [opt.name]: e.target.value }; }}>
                    <option value="true">启用</option>
                    <option value="false">禁用</option>
                  </select>
                ` : html`
                  <input type=${opt.optionType === 'number' ? 'number' : 'text'}
                    class="edit-field__input"
                    placeholder=${opt.defaultValue || ''}
                    .value=${this.formDriverConfig[opt.name] || ''}
                    @input=${(e: any) => { this.formDriverConfig = { ...this.formDriverConfig, [opt.name]: e.target.value }; }} />
                `}
              </div>
            `)}
          </div>
        ` : this.formDriver ? html`
          <div class="edit-hint">该驱动无需额外配置</div>
        ` : html`
          <div class="edit-hint">选择驱动后可配置驱动参数</div>
        `}
      </div>
    `;
  }


  private renderPropertiesTab() {
    return html`
      <div class="edit-section">
        <div class="edit-section__header">
          <span class="edit-section__title">物属性</span>
          <button class="edit-property-add-btn" @click=${this.addFormProperty}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
              <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
            添加属性
          </button>
        </div>
        ${this.formProperties.length === 0 ? html`
          <div class="edit-properties-empty">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32" opacity="0.3">
              <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/>
              <rect x="9" y="3" width="6" height="4" rx="1"/>
              <path d="M9 14l2 2 4-4"/>
            </svg>
            <span>暂无自定义属性</span>
            <span class="edit-properties-empty__hint">点击「添加属性」来定义物的数据点</span>
          </div>
        ` : html`
          <div class="edit-properties-list" style="overflow-x:auto">
            <div class="edit-properties-header">
              <span class="edit-properties-header__col edit-properties-header__col--name">属性名</span>
              <span class="edit-properties-header__col edit-properties-header__col--display">显示名</span>
              <span class="edit-properties-header__col edit-properties-header__col--type">类型</span>
              <span class="edit-properties-header__col edit-properties-header__col--value">值</span>
              <span class="edit-properties-header__col edit-properties-header__col--unit">单位</span>
              <span class="edit-properties-header__col edit-properties-header__col--min">最小</span>
              <span class="edit-properties-header__col edit-properties-header__col--max">最大</span>
              <span class="edit-properties-header__col edit-properties-header__col--desc">描述</span>
              <span class="edit-properties-header__col edit-properties-header__col--ro">只读</span>
              <span class="edit-properties-header__col edit-properties-header__col--actions"></span>
            </div>
            ${this.formProperties.map((prop, i) => html`
              <div class="edit-property-row">
                <input type="text" class="edit-property-row__input edit-property-row__input--name"
                  placeholder="属性名" .value=${prop.name}
                  @input=${(e: any) => { this.formProperties[i] = { ...prop, name: e.target.value }; this.requestUpdate(); }} />
                <input type="text" class="edit-property-row__input edit-property-row__input--display"
                  placeholder="显示名" .value=${prop.displayName || ''}
                  @input=${(e: any) => { this.formProperties[i] = { ...prop, displayName: e.target.value }; this.requestUpdate(); }} />
                <select class="edit-property-row__select"
                  .value=${prop.dataType}
                  @change=${(e: any) => { this.formProperties[i] = { ...prop, dataType: e.target.value }; this.requestUpdate(); }}>
                  <option value="number">number</option>
                  <option value="string">string</option>
                  <option value="boolean">boolean</option>
                  <option value="json">json</option>
                </select>
                ${prop.dataType === 'boolean' ? html`
                  <select class="edit-property-row__select"
                    .value=${String(prop.value)}
                    @change=${(e: any) => { this.formProperties[i] = { ...prop, value: e.target.value === 'true' }; this.requestUpdate(); }}>
                    <option value="true">true</option>
                    <option value="false">false</option>
                  </select>
                ` : html`
                  <input type=${prop.dataType === 'number' ? 'number' : 'text'}
                    class="edit-property-row__input edit-property-row__input--value"
                    placeholder="值" .value=${prop.value ?? ''}
                    @input=${(e: any) => { this.formProperties[i] = { ...prop, value: prop.dataType === 'number' ? Number(e.target.value) : e.target.value }; this.requestUpdate(); }} />
                `}
                <input type="text" class="edit-property-row__input edit-property-row__input--unit"
                  placeholder="-" .value=${prop.unit || ''}
                  @input=${(e: any) => { this.formProperties[i] = { ...prop, unit: e.target.value }; this.requestUpdate(); }} />
                <input type="number" class="edit-property-row__input edit-property-row__input--minmax"
                  placeholder="-" .value=${prop.minValue ?? ''}
                  @input=${(e: any) => { this.formProperties[i] = { ...prop, minValue: e.target.value ? Number(e.target.value) : undefined }; this.requestUpdate(); }} />
                <input type="number" class="edit-property-row__input edit-property-row__input--minmax"
                  placeholder="-" .value=${prop.maxValue ?? ''}
                  @input=${(e: any) => { this.formProperties[i] = { ...prop, maxValue: e.target.value ? Number(e.target.value) : undefined }; this.requestUpdate(); }} />
                <input type="text" class="edit-property-row__input edit-property-row__input--desc"
                  placeholder="-" .value=${prop.description || ''}
                  @input=${(e: any) => { this.formProperties[i] = { ...prop, description: e.target.value }; this.requestUpdate(); }} />
                <label class="edit-property-row__checkbox">
                  <input type="checkbox" ?checked=${prop.isReadOnly}
                    @change=${(e: any) => { this.formProperties[i] = { ...prop, isReadOnly: e.target.checked }; this.requestUpdate(); }} />
                </label>
                <button class="edit-property-row__remove" title="删除"
                  @click=${() => { this.formProperties = this.formProperties.filter((_, j) => j !== i); }}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
                    <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                  </svg>
                </button>
              </div>
            `)}
          </div>
        `}
      </div>
    `;
  }


  private addFormProperty() {
    this.formProperties = [...this.formProperties, { name: '', displayName: '', value: '', dataType: 'number', unit: '', isReadOnly: false, description: '' }];
    this.requestUpdate();
  }


  private renderCommandsTab() {
    return html`
      <div class="edit-section">
        <div class="edit-section__header">
          <span class="edit-section__title">物命令</span>
          <button class="edit-property-add-btn" @click=${this.addFormCommand}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
              <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
            添加命令
          </button>
        </div>
        ${this.formCommands.length === 0 ? html`
          <div class="edit-properties-empty">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32" opacity="0.3">
              <polygon points="5 3 19 12 5 21 5 3"/>
            </svg>
            <span>暂无命令定义</span>
            <span class="edit-properties-empty__hint">添加命令以支持远程控制物</span>
          </div>
        ` : html`
          <div class="edit-properties-list" style="overflow-x:auto">
            <div class="edit-properties-header">
              <span class="edit-properties-header__col edit-properties-header__col--name">命令名</span>
              <span class="edit-properties-header__col" style="grid-column:span 2">描述</span>
              <span class="edit-properties-header__col">参数 (JSON)</span>
              <span class="edit-properties-header__col edit-properties-header__col--actions"></span>
            </div>
            ${this.formCommands.map((cmd, i) => html`
              <div class="edit-property-row" style="grid-template-columns:1fr 1fr 1fr 1fr 26px">
                <input type="text" class="edit-property-row__input edit-property-row__input--name"
                  placeholder="命令名" .value=${cmd.name}
                  @input=${(e: any) => { this.formCommands[i] = { ...cmd, name: e.target.value }; this.requestUpdate(); }} />
                <input type="text" class="edit-property-row__input" style="grid-column:span 2"
                  placeholder="可选描述" .value=${cmd.description || ''}
                  @input=${(e: any) => { this.formCommands[i] = { ...cmd, description: e.target.value }; this.requestUpdate(); }} />
                <input type="text" class="edit-property-row__input"
                  placeholder='{}' .value=${cmd.parameters || ''}
                  @input=${(e: any) => { this.formCommands[i] = { ...cmd, parameters: e.target.value }; this.requestUpdate(); }} />
                <button class="edit-property-row__remove" title="删除"
                  @click=${() => { this.formCommands = this.formCommands.filter((_, j) => j !== i); }}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
                    <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                  </svg>
                </button>
              </div>
            `)}
          </div>
        `}
      </div>
    `;
  }


  private addFormCommand() {
    this.formCommands = [...this.formCommands, { name: '', description: '', parameters: '' }];
    this.requestUpdate();
  }


  renderTemplateCard(t: ProcessedTemplate) {
    const displayName = getLocalizedText(t.displayName, t.name);
    return html`
      <div
        class="card template-card"
        @click=${() => this.selectTemplate(t)}
      >
        <div class="template-card__header">
          <span class="template-card__icon">${CATEGORY_ICONS[t.category] || CATEGORY_ICONS.others}</span>
          <div class="template-card__title-wrap">
            <div class="template-card__title">${displayName}</div>
            ${t.manufacturer ? html`<div class="inline-muted">${t.manufacturer}</div>` : nothing}
          </div>
          ${t.isBuiltin ? html`<span class="template-card__badge">内置</span>` : nothing}
        </div>
        <div class="template-card__meta">
          ${t.category ? html`<span>${t.category}</span>` : nothing}
          ${t.protocolType ? html`<span>${t.protocolType}</span>` : nothing}
          ${t.version ? html`<span>v${t.version}</span>` : nothing}
        </div>
        <div class="template-card__stats">
          <span>${t.properties.length} 属性</span>
          <span>${t.commands.length} 命令</span>
        </div>
      </div>
    `;
  }


  renderTemplateOverview(t: ProcessedTemplate) {
    const displayName = getLocalizedText(t.displayName, t.name);
    const description = getLocalizedText(t.description ?? undefined, "");

    // Compute stats from template properties
    const totalProps = t.properties.length;
    const totalCmds = t.commands.length;
    const readonlyProps = t.properties.filter((p: any) => p.accessMode === "r" || p.accessMode === "R").length;
    const writableProps = totalProps - readonlyProps;

    return html`
      <!-- Template summary -->
      <div class="template-overview__summary">
        <span class="template-overview__icon">${CATEGORY_ICONS[t.category] || CATEGORY_ICONS.others}</span>
        <div class="template-overview__title-wrap">
          <div class="template-overview__title">${displayName}</div>
          <div class="template-overview__meta">
            ${t.manufacturer ? html`${t.manufacturer} · ` : nothing}${t.category}${t.version ? html` · v${t.version}` : nothing}
          </div>
        </div>
        ${t.isBuiltin ? html`<span class="template-overview__badge">内置</span>` : nothing}
      </div>

      <!-- Description -->
      ${description ? html`
        <div class="template-overview__desc">
          ${description}
        </div>
      ` : nothing}

      <!-- Meta info -->
      <div class="template-overview__meta-tags">
        ${t.protocolType ? html`<span class="template-overview__meta-tag">协议: ${t.protocolType}</span>` : nothing}
        ${t.driverName ? html`<span class="template-overview__meta-tag">驱动: ${t.driverName}</span>` : nothing}
        ${t.category ? html`<span class="template-overview__meta-tag">${CATEGORY_LABELS[t.category] || t.category}</span>` : nothing}
      </div>

      <!-- Tags -->
      ${t.tags && t.tags.length > 0 ? html`
        <div class="template-overview__tags">
          ${t.tags.map(tag => html`<span class="template-overview__tag">${tag}</span>`)}
        </div>
      ` : nothing}

      <!-- Stats grid 2x2 -->
      <div class="wizard-overview__stats">
        <div class="wizard-overview__stat">
          <div class="wizard-overview__stat-value">${totalProps}</div>
          <div class="wizard-overview__stat-label">属性数</div>
        </div>
        <div class="wizard-overview__stat">
          <div class="wizard-overview__stat-value">${totalCmds}</div>
          <div class="wizard-overview__stat-label">命令数</div>
        </div>
        <div class="wizard-overview__stat">
          <div class="wizard-overview__stat-value">${readonlyProps}</div>
          <div class="wizard-overview__stat-label">只读属性</div>
        </div>
        <div class="wizard-overview__stat">
          <div class="wizard-overview__stat-value">${writableProps}</div>
          <div class="wizard-overview__stat-label">可写属性</div>
        </div>
      </div>

      <!-- Property list -->
      ${totalProps > 0 ? html`
        <div class="wizard-overview__section-title">属性列表</div>
        <ul class="wizard-overview__list template-overview__list">
          ${t.properties.map((p: any) => html`
            <li class="wizard-overview__list-item">
              <div class="template-overview__list-item-inner">
                <span class="wizard-overview__list-item-name">${p.name || p.displayName || "unnamed"}</span>
                ${p.accessMode === "r" || p.accessMode === "R"
                  ? html`<span class="template-overview__list-badge-ro">R</span>`
                  : html`<span class="template-overview__list-badge-rw">RW</span>`
                }
              </div>
              <span class="wizard-overview__list-item-meta">
                ${p.dataType || ""}${p.unit ? ` ${p.unit}` : ""}
                ${p.minValue != null || p.maxValue != null
                  ? html` <span class="template-overview__range">[${p.minValue ?? '–'}~${p.maxValue ?? '–'}]</span>`
                  : nothing
                }
              </span>
            </li>
          `)}
        </ul>
      ` : nothing}

      <!-- Command list -->
      ${totalCmds > 0 ? html`
        <div class="wizard-overview__section-title">命令列表</div>
        <ul class="wizard-overview__list template-overview__list--commands">
          ${t.commands.map((c: any) => html`
            <li class="wizard-overview__list-item">
              <div class="template-overview__list-item-inner">
                <span class="wizard-overview__list-item-name">${c.name || "unnamed"}</span>
                ${c.parameters && c.parameters.length > 0
                  ? html`<span class="template-overview__param-count">${c.parameters.length} 参数</span>`
                  : nothing
                }
              </div>
              <span class="wizard-overview__list-item-meta">${c.description || ""}</span>
            </li>
          `)}
        </ul>
      ` : nothing}

      ${totalProps === 0 && totalCmds === 0 ? html`
        <div class="empty-hint--sm">
          该模板暂无属性和命令定义
        </div>
      ` : nothing}
    `;
  }

  renderWizard() {
    return renderWizardFn(this);
  }

  renderWizardTemplateSelection() {
    return renderWizardTemplateSelectionFn(this);
  }

  renderDetailAlarms() {
    return renderDetailAlarmsFn(this);
  }

  renderDetailProperties() {
    return renderDetailPropertiesFn(this);
  }

  renderDetailKnowledge() {
    return renderDetailKnowledgeFn(this);
  }

  renderHistoryDialog() {
    return renderHistoryDialogFn(this);
  }

  renderWizardConfigField(opt: DriverConfigOption) {
    return renderWizardConfigFieldFn(this, opt);
  }

  renderDetailEvents() {
    return renderDetailEventsFn(this);
  }

  renderDetailCommands() {
    return renderDetailCommandsFn(this);
  }

  renderWizardDeviceInfo() {
    return renderWizardDeviceInfoFn(this);
  }

  drawHistoryChart() {
    return drawHistoryChartFn(this);
  }

  renderDeviceDetail() {
    return renderDeviceDetailFn(this);
  }
}
