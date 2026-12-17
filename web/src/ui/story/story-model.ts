/**
 * 业务视角的工作纪实投影。
 *
 * 输入是 `/chat/sessions/{key}/events` 的 `session_events`（经 TimelineModel
 * 归一化后的 block 序列），输出是领导/普通用户能直接读懂的一班岗：
 *
 * - 每一步是什么业务动作（看设备、调画面、查告警、下指令……）
 * - 这一步涉及哪台设备、看到什么结果、有没有发现问题
 * - 每个画面证据（摄像头抓拍）属于哪台设备、什么时间
 * - 本轮结论、计划进度、整班统计
 *
 * 纯函数，不碰 DOM，不读全局状态；设备/画面/问题都按“用户可见的事实”合并
 * 去重，不重新解释工具协议。
 */

import type { TodoItem } from '../../api/assistant.js';
import type { PendingQuestion, TimelineBlock } from '../chat/timeline-model.js';
import { approvalCopy } from '../chat/approval-copy.js';
import { skillDisplay } from '../chat/skill-copy.js';
import { presentTool, toolToneOf, toolVerbOf } from '../tool-views/registry.js';
import type { ToolDetail } from '../tool-views/types.js';

export type StoryTone =
  | 'read'
  | 'write'
  | 'alarm'
  | 'plan'
  | 'ask'
  | 'analysis'
  | 'skill'
  | 'think';

export type StoryStepStatus = 'running' | 'done' | 'failed';

export interface StoryDeviceMetric {
  name: string;
  value: string;
}

export interface StoryDevice {
  id: string;
  name: string;
  type: string;
  zone: string;
  online?: boolean;
  health?: string;
  metrics: StoryDeviceMetric[];
  /** 最近一次被 AI 关注时做了什么（业务动词）。 */
  lastAction: string;
  lastAt: string;
  /** 被查看/操作的次数（卡牌排序与“关注热度”）。 */
  touches: number;
  lastOrder: number;
  /** 是否被真正查看过（清单里扫到但没读的设备不算巡检）。 */
  inspected: boolean;
}

export interface StoryVision {
  evidenceId: string;
  deviceId: string;
  deviceName: string;
  at: string;
  /** 例如「现场画面 · 通道 1」。 */
  caption: string;
  /** AI 对这张画面的结论（工具没有给出时为空）。 */
  finding: string;
  mime: string;
}

export interface StoryStep {
  id: string;
  title: string;
  detail: string;
  at: string;
  status: StoryStepStatus;
  tone: StoryTone;
  /** 原始工具名（展开时可看到，折叠行保持业务语言）。 */
  tool?: string;
  /** 工具展示键；卡片视觉族由它决定，不在页面里按工具名分支。 */
  viewKey?: string;
  /** 调用参数（筛选条件/时间范围等），用于区分“结果一样但参数不同”的调用。 */
  params?: ToolDetail[];
  /** 参数指纹：判断连续调用是否完全一致。 */
  argsKey?: string;
  deviceId?: string;
  visionIds: string[];
  /** 这一步发现的问题；无事发生则为空。 */
  finding?: string;
  /** 设备步骤展开后的具体运行参数。 */
  metrics?: StoryDeviceMetric[];
  /** 工具 presentation 提供的结构化展开字段。 */
  details?: ToolDetail[];
  /** todo_write 相对上一次快照的差异，只在展开工具详情时显示。 */
  planDiff?: StoryPlanDiff;
  /** Loaded skill metadata; rendered by the skill tool-view component. */
  skill?: { name: string; title: string; description: string };
  /** The skill's one-sentence conclusion from skill/completed. */
  skillConclusion?: string;
  /** completed | skipped | blocked. */
  skillOutcome?: string;
  skillCompletedAt?: string;
  skillAuto?: boolean;
  /** Tool result as stored on the event, shown only when the step is expanded. */
  rawResult?: string;
}

export interface StoryPlanDiff {
  added: number;
  updated: number;
  removed: number;
  items: {
    content: string;
    status: string;
    previousStatus?: string;
    change: 'added' | 'updated' | 'removed';
  }[];
}

export type StorySectionStatus = 'running' | 'done' | 'failed' | 'cancelled' | 'partial';

export interface StorySection {
  id: string;
  status: StorySectionStatus;
  startedAt: string;
  completedAt?: string;
  /** 触发来源（定时巡检/告警/事件/手动）。 */
  origin?: string;
  steps: StoryStep[];
  /** AI 的完整结论文本（markdown）。 */
  conclusion: string;
  /** 本轮第一段 AI 说明（中间叙述），用于开场计划卡；不参与结论。 */
  opening?: string;
  openingAt?: string;
  openingStepIndex?: number;
  /** AI 私有推理，只在“判断依据”里展开。 */
  reasoning: string;
  findingCount: number;
  /** Turn-level failure/cancel detail, when the turn did not complete. */
  error?: string;
  retries: number;
  lastRetryAt?: string;
  lastRetryError?: string;
}

export interface StoryPrompt {
  text: string;
  at: string;
}

export interface StoryFinding {
  deviceId: string;
  deviceName: string;
  label: string;
  at: string;
}

export interface StoryStats {
  /** 本班涉及的设备（含清单里扫到的）。 */
  devices: number;
  /** 真正查看过状态/参数/事件的设备。 */
  inspected: number;
  vision: number;
  findings: number;
  actions: number;
  steps: number;
}

export interface StoryRoundStats {
  devices: number;
  inspected: number;
  vision: number;
  findings: number;
  actions: number;
}

export interface StoryView {
  sections: StorySection[];
  prompts: StoryPrompt[];
  plans: TodoItem[];
  devices: StoryDevice[];
  vision: StoryVision[];
  /** 本班去重后的关键发现（按发现时间倒序）。 */
  findings: StoryFinding[];
  stats: StoryStats;
  /** 最近一轮真正看了设备/画面的章节；右栏卡牌只展示这一轮。 */
  latestSectionId: string;
  latestDevices: StoryDevice[];
  latestVision: StoryVision[];
  latestFindings: StoryFinding[];
  latestStats: StoryRoundStats;
  running?: StoryStep;
  /** 第一个触发来源，用于页头叙事。 */
  origin?: string;
}


/** 触发来源的业务文案。 */
export const STORY_ORIGIN_LABEL: Record<string, string> = {
  schedule: '定时巡检',
  scheduled: '定时巡检',
  alarm: '告警触发',
  watch: '值守规则触发',
  thing_event: '设备事件触发',
  directive: '指令触发',
  event: '事件触发',
  manual: '手动发起',
};

const HEALTH_LABEL: Record<string, string> = {
  ok: '健康正常',
  attention: '需要关注',
  bad: '健康异常',
  unknown: '健康未知',
};

const TYPE_LABEL: Record<string, string> = {
  device: '设备',
  space: '空间',
  line: '产线',
  building: '建筑',
};

const DEVICE_TRIGGER_KEYS = ['thingId', 'thing_id', 'deviceId', 'device_id', 'id'];
const DEVICE_NAME_KEYS = ['displayName', 'display_name', 'name', 'title'];

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseJsonValue(text?: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function firstString(source: Record<string, unknown> | null | undefined, keys: string[]): string {
  if (!source) return '';
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function clampText(value: string, max = 120): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function quoteDevice(name: string): string {
  return `「${name}」`;
}

function deviceLabel(device: StoryDevice | null | undefined): string {
  return device ? quoteDevice(device.name) : '设备';
}

function metricEntries(record: Record<string, unknown>): StoryDeviceMetric[] {
  const properties = Array.isArray(record.properties) ? record.properties : [];
  return properties
    .map(recordOf)
    .filter((property): property is Record<string, unknown> => property !== null)
    .slice(0, 4)
    .map((property) => ({
      name: firstString(property, ['displayName', 'name']) || '属性',
      value: clampText(
        `${displayValue(property.currentValue)}${typeof property.unit === 'string' && property.unit ? ` ${property.unit}` : ''}`,
        24,
      ),
    }));
}

function deviceFromRecord(record: Record<string, unknown>): StoryDevice | null {
  const id = firstString(record, DEVICE_TRIGGER_KEYS);
  if (!id) return null;
  const name = firstString(record, DEVICE_NAME_KEYS) || id;
  return {
    id,
    name,
    type: firstString(record, ['thingType', 'thing_type', 'type']),
    zone: firstString(record, ['zone', 'position', 'address']),
    online: typeof record.online === 'boolean' ? record.online : undefined,
    health: firstString(record, ['health']),
    metrics: metricEntries(record),
    lastAction: '',
    lastAt: '',
    touches: 0,
    lastOrder: -1,
    inspected: false,
  };
}

function deviceRecordsFromValue(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.map(recordOf).filter((item): item is Record<string, unknown> => item !== null);
  }
  const record = recordOf(value);
  if (!record) return [];
  for (const key of ['items', 'things', 'devices']) {
    const items = record[key];
    if (Array.isArray(items)) {
      return items.map(recordOf).filter((item): item is Record<string, unknown> => item !== null);
    }
  }
  const thing = recordOf(record.thing);
  if (thing) {
    return [{
      ...thing,
      properties: record.properties,
      zone: record.zone ?? thing.zone,
    }];
  }
  return [record];
}

function upsertDevice(
  devices: Map<string, StoryDevice>,
  record: Record<string, unknown>,
  part: Extract<TimelineBlock, { kind: 'tool' }>,
  order: number,
  inspected: boolean,
): StoryDevice | null {
  const next = deviceFromRecord(record);
  if (!next) return null;
  const existing = devices.get(next.id);
  if (!existing) {
    next.touches = 1;
    next.lastOrder = order;
    next.lastAt = part.at;
    next.inspected = inspected;
    devices.set(next.id, next);
    return next;
  }
  existing.touches += 1;
  existing.inspected = existing.inspected || inspected;
  existing.lastOrder = Math.max(existing.lastOrder, order);
  existing.lastAt = part.at || existing.lastAt;
  if (next.name && next.name !== next.id) existing.name = next.name;
  if (next.type) existing.type = next.type;
  if (next.zone) existing.zone = next.zone;
  if (next.online !== undefined) existing.online = next.online;
  if (next.health) existing.health = next.health;
  if (next.metrics.length > 0) existing.metrics = next.metrics;
  return existing;
}

const DEVICE_TOOLS = new Set([
  'list_devices',
  'list_things',
  'search_things',
  'read_device',
  'get_thing',
  'get_thing_profile',
  'read_property',
  'read_properties',
  'set_device',
  'write_properties',
  'call_device',
  'invoke_action',
  'send_command',
  'stop',
  'watch',
  'unwatch',
  'query_events',
  'get_device_history',
  'get_thing_tree',
  'list_composites',
  'run_composite',
]);

function collectDevices(
  devices: Map<string, StoryDevice>,
  part: Extract<TimelineBlock, { kind: 'tool' }>,
  order: number,
): StoryDevice | null {
  if (!DEVICE_TOOLS.has(part.name)) return null;
  const parsed = parseJsonValue(part.result);
  const inspected = !['list_things', 'list_devices', 'search_things'].includes(part.name);
  let primary: StoryDevice | null = null;
  for (const record of deviceRecordsFromValue(parsed)) {
    const touched = upsertDevice(devices, record, part, order, inspected);
    if (touched && !primary) primary = touched;
  }

  const argId = firstString(recordOf(part.args), DEVICE_TRIGGER_KEYS);
  if (argId && !devices.has(argId)) {
    primary =
      upsertDevice(
        devices,
        {
          thingId: argId,
          name: firstString(recordOf(part.args), ['deviceName', 'thingName']) || argId,
        },
        part,
        order,
        inspected,
      ) ?? primary;
  }
  if (!primary && argId) primary = devices.get(argId) ?? null;
  return primary;
}

function findingOf(
  part: Extract<TimelineBlock, { kind: 'tool' }>,
  device: StoryDevice | null,
): string | undefined {
  // 清单/搜索只是在“圈定范围”，不能把某台设备的状态算成这一步的发现。
  if (['list_things', 'list_devices', 'search_things'].includes(part.name)) return undefined;
  if (device?.online === false) return '设备离线';
  if (device?.health === 'bad') return '健康异常';
  if (device?.health === 'attention') return '需要关注';

  const parsed = recordOf(parseJsonValue(part.result));
  if (parsed) {
    const alarms = parsed.alarms ?? parsed.items ?? parsed.data;
    if (Array.isArray(alarms) && alarms.length > 0 && part.name.includes('alarm')) {
      return `发现 ${alarms.length} 条告警`;
    }
    const sources = Array.isArray(parsed.sources) ? parsed.sources.map(recordOf) : [];
    const detection = sources.find((source) => source?.dataKind === 'detections');
    if (detection) {
      const text = firstString(detection, ['text']);
      if (text) return `画面：${clampText(text, 40)}`;
      if (Array.isArray(detection.data) && detection.data.length > 0) {
        return `画面识别 ${detection.data.length} 个目标`;
      }
    }
  }
  // A failed attempt is execution status, not a business finding.
  return undefined;
}

function visionOf(
  part: Extract<TimelineBlock, { kind: 'tool' }>,
  device: StoryDevice | null,
): StoryVision[] {
  const refs = Array.isArray(part.evidence) ? part.evidence : [];
  if (refs.length === 0) return [];
  const parsed = recordOf(parseJsonValue(part.result));
  const sources = Array.isArray(parsed?.sources) ? parsed.sources : [];
  const snapshot = recordOf(parsed?.snapshot);
  const analysis =
    firstString(parsed, ['analysis', 'verdict', 'finding', 'description']) ||
    firstString(snapshot, ['analysis', 'finding']) ||
    '';
  return refs.flatMap((raw) => {
    const reference = recordOf(raw);
    if (!reference) return [];
    const evidenceId = firstString(reference, ['evidenceId', 'evidence_id']);
    if (!evidenceId) return [];
    const sourceEntry = sources
      .map(recordOf)
      .find((entry) => entry && recordOf(entry.evidence)?.evidenceId === evidenceId);
    const sourceName =
      firstString(recordOf(sourceEntry?.evidence), ['source']) ||
      firstString(sourceEntry, ['source']) ||
      firstString(snapshot, ['source']);
    return [
      {
        evidenceId,
        deviceId: device?.id ?? '',
        deviceName: device?.name ?? '现场设备',
        at: firstString(reference, ['mediaTime', 'media_time']) || part.at,
        caption: sourceName === 'snapshot' ? '抓拍画面' : sourceName ? `现场画面 · ${sourceName}` : '现场画面',
        finding: analysis ? clampText(analysis, 100) : '',
        mime: firstString(reference, ['mime']) || 'image/jpeg',
      },
    ];
  });
}

function todoItemsFromArgs(args: unknown): { content: string; status: string }[] {
  const record = recordOf(args);
  const items = Array.isArray(record?.todos) ? record.todos : [];
  return items
    .map((item) => {
      const todo = recordOf(item);
      const content = firstString(todo, ['content']);
      const status = firstString(todo, ['status']);
      return content && status ? { content, status } : null;
    })
    .filter((item): item is { content: string; status: string } => item !== null);
}

function planDiff(
  previous: { content: string; status: string }[],
  current: { content: string; status: string }[],
): StoryPlanDiff {
  const before = new Map(previous.map((item) => [item.content, item.status]));
  const items: StoryPlanDiff['items'] = [];
  let added = 0;
  let updated = 0;
  for (const item of current) {
    const previousStatus = before.get(item.content);
    before.delete(item.content);
    if (previousStatus === undefined) {
      added += 1;
      items.push({ content: item.content, status: item.status, change: 'added' });
    } else if (previousStatus !== item.status) {
      updated += 1;
      items.push({
        content: item.content,
        status: item.status,
        previousStatus,
        change: 'updated',
      });
    }
  }
  const removed = before.size;
  for (const content of before.keys()) {
    items.push({ content, status: '', change: 'removed' });
  }
  return { added, updated, removed, items };
}

/** 稳定的参数指纹：同样的筛选条件得到同样的 key。 */
function stableArgs(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableArgs).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableArgs(record[key])}`)
    .join(',')}}`;
}

function stepFromTool(
  part: Extract<TimelineBlock, { kind: 'tool' }>,
  device: StoryDevice | null,
): StoryStep {
  const tone: StoryTone = toolToneOf(part.viewKey) ?? 'read';
  const verb = toolVerbOf(part.viewKey) ?? part.name;
  const failed = part.status === 'failed';
  const status: StoryStepStatus = failed ? 'failed' : part.result ? 'done' : 'running';
  const presentation = presentTool({
    name: part.name,
    viewKey: part.viewKey,
    args: part.args,
    result: part.result ?? null,
    evidence: part.evidence,
    status: failed ? 'failed' : part.result ? 'ok' : 'running',
    error: part.error,
  });
  const dedicated = presentation.viewKey !== 'generic';
  return {
    id: part.id,
    title: dedicated ? presentation.title : device ? `${verb}${deviceLabel(device)}` : verb,
    detail: presentation.summary,
    at: part.at,
    status,
    tone,
    tool: part.name,
    viewKey: part.viewKey,
    params: presentation.params,
    argsKey: stableArgs(part.args),
    deviceId: device?.id,
    visionIds: visionOf(part, device).map((item) => item.evidenceId),
    finding: findingOf(part, device),
    metrics: presentation.metrics?.map((metric) => ({ name: metric.label, value: metric.value })) ?? device?.metrics,
    details: presentation.details,
    rawResult: part.result,
  };
}

function statusOf(status: string): StorySectionStatus {
  if (status === 'completed') return 'done';
  if (status === 'partial') return 'partial';
  if (status === 'failed') return 'failed';
  if (status === 'cancelled') return 'cancelled';
  return 'running';
}

function uniqueFindingKey(step: StoryStep): string | null {
  if (!step.finding) return null;
  return `${step.deviceId ?? 'global'}:${step.finding}`;
}

export interface FailureCopy {
  detail: string;
  category: 'quota' | 'timeout' | 'auth' | 'network' | 'unknown';
}

/** Translate provider/turn errors into operator-facing copy. */
export function failureCopy(error: string): FailureCopy {
  const text = error.replace(/\s+/g, ' ').trim();
  if (/429|rate[ _-]?limit|token plan|用量上限|quota/i.test(text)) {
    return {
      category: 'quota',
      detail: '模型额度不足或已达到用量上限。请检查 Token Plan / 模型额度，下一轮会自动重试。',
    };
  }
  if (/timeout|timed out/i.test(text)) {
    return { category: 'timeout', detail: '模型响应超时，请稍后重试。' };
  }
  if (/401|403|unauthorized|api key|invalid key/i.test(text)) {
    return { category: 'auth', detail: '模型鉴权失败，请检查 API Key / 模型配置。' };
  }
  if (/connect|network|dns|socket/i.test(text)) {
    return { category: 'network', detail: '模型网络连接失败，请检查网络后重试。' };
  }
  return {
    category: 'unknown',
    detail: text ? clampText(text, 180) : '本轮执行失败，请查看工程师视图中的详细轨迹。',
  };
}

export function buildStory(
  blocks: TimelineBlock[],
  todos: TodoItem[] = [],
  pendingQuestion: PendingQuestion | null = null,
): StoryView {
  const devices = new Map<string, StoryDevice>();
  const vision: StoryVision[] = [];
  const sections: StorySection[] = [];
  const prompts: StoryPrompt[] = [];
  let current: StorySection | null = null;
  let pendingOrigin: string | undefined;
  let order = 0;
  let previousTodos: { content: string; status: string }[] = [];

  const ensureSection = (at: string): StorySection => {
    if (!current) {
      current = {
        id: 'story-live',
        status: 'running',
        startedAt: at,
        origin: pendingOrigin,
        steps: [],
        conclusion: '',
        reasoning: '',
        findingCount: 0,
        retries: 0,
      };
      pendingOrigin = undefined;
      sections.push(current);
    }
    return current;
  };

  for (const part of blocks) {
    switch (part.kind) {
      case 'origin':
        pendingOrigin = part.source;
        break;
      case 'turn':
        previousTodos = [];
        current = {
          id: part.id,
          status: statusOf(part.status),
          startedAt: part.at,
          completedAt: part.completedAt,
          origin: pendingOrigin,
          steps: [],
          conclusion: '',
          reasoning: '',
          findingCount: 0,
          error: part.error,
          retries: 0,
        };
        pendingOrigin = undefined;
        sections.push(current);
        break;
      case 'user':
        if (part.text.trim()) prompts.push({ text: part.text, at: part.at });
        break;
      case 'assistant': {
        if (!part.text.trim()) break;
        const section = current ?? ensureSection(part.at);
        // Only the latest assistant settlement is the turn conclusion;
        // intermediate step narration must not become a premature summary.
        if (!section.opening) {
          section.opening = part.text;
          section.openingAt = part.at;
          section.openingStepIndex = section.steps.length;
        }
        section.conclusion = part.text;
        break;
      }
      case 'reasoning': {
        if (!part.text.trim()) break;
        const section = current ?? ensureSection(part.at);
        section.reasoning = section.reasoning ? `${section.reasoning}${part.text}` : part.text;
        section.steps.push({
          id: part.id,
          title: 'AI 在思考',
          detail: part.text,
          at: part.at,
          status: part.streaming ? 'running' : 'done',
          tone: 'think',
          visionIds: [],
        });
        break;
      }
      case 'question': {
        const first = part.questions[0];
        const pending = part.outcome === 'pending';
        const answered = part.outcome === 'answered';
        const section = current ?? ensureSection(part.at);
        section.steps.push({
          id: `question:${part.questionId}`,
          title: pending
            ? first?.header
              ? `等待你确认：${first.header}`
              : '等待你确认'
            : answered
              ? first?.header
                ? `已确认：${first.header}`
                : '已确认'
              : first?.header
                ? `确认未完成：${first.header}`
                : '确认未完成',
          detail: first?.question ?? '',
          at: part.at,
          status: pending ? 'running' : answered ? 'done' : 'failed',
          tone: pending ? 'ask' : answered ? 'read' : 'alarm',
          viewKey: 'interaction.ask',
          visionIds: [],
        });
        break;
      }
      case 'approval': {
        const pending = part.outcome === 'pending';
        const section = current ?? ensureSection(part.at);
        const copy = approvalCopy(part);
        section.steps.push({
          id: `approval:${part.approvalId}`,
          title: pending ? `等待审批：${copy.title}` : `审批已处理：${copy.title}`,
          detail: copy.description,
          at: part.at,
          status: pending ? 'running' : 'done',
          tone: pending ? 'ask' : 'read',
          viewKey: 'approval.request',
          visionIds: [],
        });
        break;
      }
      case 'retry': {
        const section = current ?? ensureSection(part.at);
        section.retries += 1;
        section.lastRetryAt = part.at;
        section.lastRetryError = part.error;
        break;
      }
      case 'tool': {
        if (part.name === 'canvas') break;
        if (part.name === 'todo_write') {
          const items = todoItemsFromArgs(part.args);
          if (items.length === 0) break;
          const section = current ?? ensureSection(part.at);
          const done = items.filter((item) => item.status === 'completed').length;
          const active = items.find((item) => item.status === 'in_progress')?.content;
          const diff = planDiff(previousTodos, items);
          previousTodos = items;
          section.steps.push({
            id: part.id,
            title: '更新计划',
            detail: `${done}/${items.length} 项完成${active ? ` · ${active}` : ''}`,
            at: part.at,
            status: part.status === 'failed' ? 'failed' : part.result ? 'done' : 'running',
            tone: 'plan',
            tool: part.name,
            viewKey: 'todo.write',
            visionIds: [],
            planDiff: diff,
          });
          break;
        }
        const device = collectDevices(devices, part, order);
        order += 1;
        const step = stepFromTool(part, device);
        const section = current ?? ensureSection(part.at);
        section.steps.push(step);
        if (device) {
          device.lastAction = step.title;
          device.lastAt = part.at || device.lastAt;
        }
        for (const item of visionOf(part, device)) vision.push(item);
        break;
      }
      case 'skill': {
        const section = current ?? ensureSection(part.at);
        const copy = skillDisplay(part.name, part.title, part.description);
        const step: StoryStep = {
          id: part.id,
          title: `应用「${copy.title}」作业规范`,
          detail: copy.description || (part.version ? `版本 ${part.version}` : '已载入'),
          at: part.at,
          status: 'done',
          tone: 'skill',
          tool: 'get_skill',
          viewKey: 'skill.load',
          visionIds: [],
          skill: { name: part.name, title: copy.title, description: copy.description },
        };
        if (part.summary) {
          step.skillConclusion = part.summary;
          step.skillOutcome = part.outcome;
          step.skillCompletedAt = part.completedAt;
          step.skillAuto = part.auto;
        }
        section.steps.push(step);
        break;
      }
      case 'subagent': {
        const section = current ?? ensureSection(part.at);
        section.steps.push({
          id: part.id,
          title: part.description
            ? `安排专项分析：${clampText(part.description, 40)}`
            : '安排专项分析',
          detail: part.summary ? clampText(part.summary, 90) : '',
          at: part.at,
          status:
            part.status === 'failed' ? 'failed' : part.status === 'completed' ? 'done' : 'running',
          tone: 'analysis',
          viewKey: 'subagent.spawn',
          visionIds: [],
        });
        break;
      }
      case 'notice': {
        // The turn header/status and the failure card explain terminal state;
        // a generic "会话结束：failed/cancelled" row is duplicate noise.
        if (part.text.startsWith('会话结束：')) break;
        const section = current ?? ensureSection(part.at);
        section.steps.push({
          id: part.id,
          title: part.text,
          detail: '',
          at: part.at,
          status: 'done',
          tone: 'ask',
          visionIds: [],
        });
        break;
      }
      default:
        break;
    }
  }

  if (
    pendingQuestion &&
    !blocks.some(
      (block) => block.kind === 'question' && block.questionId === pendingQuestion.questionId,
    )
  ) {
    const section = sections[sections.length - 1];
    const first = pendingQuestion.questions[0];
    if (section) {
      section.steps.push({
        id: `question:${pendingQuestion.questionId}`,
        title: first?.header ? `等待你确认：${first.header}` : '等待你确认',
        detail: first?.question ?? 'AI 正在等待你的回答。',
        at: pendingQuestion.at ?? section.startedAt,
        status: 'running',
        tone: 'ask',
        visionIds: [],
      });
    }
  }

  for (const section of sections) {
    if (section.retries > 0) {
      section.steps.push({
        id: `${section.id}:retry`,
        title: '模型调用重试',
        detail: `共 ${section.retries} 次`,
        at: section.lastRetryAt ?? section.startedAt,
        status: 'done',
        tone: 'analysis',
        visionIds: [],
      });
    }
    if (section.status === 'failed' || section.status === 'cancelled') {
      const copy = failureCopy(section.error ?? section.lastRetryError ?? '');
      const retryNote = section.retries > 0 ? ` 已重试 ${section.retries} 次。` : '';
      section.steps.push({
        id: `${section.id}:failure`,
        title: section.status === 'failed' ? '本轮未完成' : '本轮已取消',
        detail: `${copy.detail}${retryNote}`,
        at: section.completedAt ?? section.startedAt,
        status: section.status === 'failed' ? 'failed' : 'done',
        tone: 'alarm',
        visionIds: [],
      });
    }
    const seenInSection = new Set<string>();
    section.findingCount = section.steps.filter((step) => {
      const key = uniqueFindingKey(step);
      if (!key || seenInSection.has(key)) return false;
      seenInSection.add(key);
      return true;
    }).length;
  }

  const findingKeys = new Set<string>();
  const findings: StoryFinding[] = [];
  let actions = 0;
  let steps = 0;
  for (const section of sections) {
    for (const step of section.steps) {
      steps += 1;
      const key = uniqueFindingKey(step);
      if (key && step.finding && !findingKeys.has(key)) {
        findingKeys.add(key);
        findings.push({
          deviceId: step.deviceId ?? '',
          deviceName: step.deviceId
            ? (devices.get(step.deviceId)?.name ?? step.deviceId)
            : step.finding?.includes('告警')
              ? '告警'
              : '现场',
          label: step.finding,
          at: step.at,
        });
      }
      if (step.tone === 'write' && step.status !== 'failed') actions += 1;
    }
  }
  findings.reverse();

  // A terminal Turn owns no live work. Subagent completion events can be
  // missing on abort/error paths; settle any orphaned running rows here so the
  // bottom "正在..." banner cannot outlive the Turn.
  for (const section of sections) {
    if (section.status === 'running') continue;
    const settled = section.status === 'failed' || section.status === 'cancelled' ? 'failed' : 'done';
    for (const step of section.steps) {
      if (step.status === 'running') step.status = settled;
    }
  }

  const sortedDevices = [...devices.values()]
    .filter((device) => device.touches > 0)
    .sort((a, b) => b.lastOrder - a.lastOrder);
  const sortedVision = [...vision].sort((a, b) => {
    const left = new Date(a.at).getTime();
    const right = new Date(b.at).getTime();
    return (Number.isFinite(right) ? right : 0) - (Number.isFinite(left) ? left : 0);
  });
  const running =
    [...sections]
      .reverse()
      .flatMap((section) => [...section.steps].reverse())
      .find((step) => step.status === 'running') ?? undefined;

  // 右栏只回答“最近一轮发生了什么”。若最新一轮只有文字（例如追问），
  // 回退到最近一轮真正查看了设备/画面的章节。
  for (const section of sections) {
    if (section.opening && section.opening !== section.conclusion) {
      const step: StoryStep = {
        id: `opening:${section.id}`,
        title: '本轮开场',
        detail: section.opening,
        at: section.openingAt || section.startedAt,
        status: 'done',
        tone: 'plan',
        visionIds: [],
      };
      section.steps.splice(section.openingStepIndex ?? 0, 0, step);
    }
    delete section.opening;
    delete section.openingAt;
    delete section.openingStepIndex;
  }

  const latestSection =
    [...sections]
      .reverse()
      .find((section) =>
        section.steps.some((step) => step.deviceId || step.visionIds.length > 0),
      ) ?? sections[sections.length - 1];
  const latestDeviceIds = new Set<string>();
  const latestVisionIds = new Set<string>();
  const latestFindingKeys = new Set<string>();
  const latestFindings: StoryFinding[] = [];
  let latestActions = 0;
  for (const step of latestSection?.steps ?? []) {
    if (step.deviceId) latestDeviceIds.add(step.deviceId);
    for (const evidenceId of step.visionIds) latestVisionIds.add(evidenceId);
    const key = uniqueFindingKey(step);
    if (key && step.finding && !latestFindingKeys.has(key)) {
      latestFindingKeys.add(key);
      latestFindings.push({
        deviceId: step.deviceId ?? '',
        deviceName: step.deviceId
          ? (devices.get(step.deviceId)?.name ?? step.deviceId)
          : step.finding.includes('告警')
            ? '告警'
            : '现场',
        label: step.finding,
        at: step.at,
      });
    }
    if (step.tone === 'write' && step.status !== 'failed') latestActions += 1;
  }
  latestFindings.reverse();
  const latestDevices = sortedDevices.filter((device) => latestDeviceIds.has(device.id));
  const latestVision = sortedVision.filter((item) => latestVisionIds.has(item.evidenceId));

  return {
    sections,
    prompts,
    plans: todos,
    devices: sortedDevices,
    vision: sortedVision,
    findings,
    stats: {
      devices: sortedDevices.length,
      inspected: sortedDevices.filter((device) => device.inspected).length,
      vision: sortedVision.length,
      findings: findings.length,
      actions,
      steps,
    },
    latestSectionId: latestSection?.id ?? '',
    latestDevices,
    latestVision,
    latestFindings,
    latestStats: {
      devices: latestDevices.length,
      inspected: latestDevices.filter((device) => device.inspected).length,
      vision: latestVision.length,
      findings: latestFindings.length,
      actions: latestActions,
    },
    running,
    origin: sections.find((section) => section.origin)?.origin ?? pendingOrigin,
  };
}

export const EMPTY_STORY: StoryView = buildStory([], []);

/** 设备类型/健康的短标签（卡片与测试共用）。 */
export function deviceTypeLabel(type: string): string {
  return TYPE_LABEL[type] ?? type;
}

export function deviceHealthLabel(health: string | undefined): string {
  return health ? (HEALTH_LABEL[health] ?? health) : '';
}

/** 统一时间文案：无效/空值返回 —，同日只显示时:分。 */
export function formatStoryClock(iso: string, now = new Date()): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  const clock = date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  if (date.toDateString() === now.toDateString()) return clock;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
}
