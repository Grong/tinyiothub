/** User-facing copy for an approval, including legacy payloads without title/description. */
export interface ApprovalCopyInput {
  tool: string;
  title?: string;
  description?: string;
  summary: string;
  viewKey?: string;
  danger?: boolean;
}

const ACTION_LABELS: Record<string, string> = {
  turn_on: '开启设备',
  turn_off: '关闭设备',
  reboot: '重启设备',
  reconnect: '重连设备',
  lock: '上锁',
  unlock: '解锁',
  set_brightness: '调整亮度',
  open: '打开',
  close: '关闭',
};

const TOOL_LABELS: Record<string, string> = {
  call_device: '执行设备操作',
  invoke_action: '执行设备操作',
  send_command: '执行设备命令',
  set_device: '调整设备属性',
  write_properties: '调整设备属性',
};

const VIEW_KEY_LABELS: Record<string, string> = {
  'device.write': '调整设备属性',
  'device.action': '执行设备操作',
  'device.stop': '停止设备操作',
  'composite.run': '执行动作链',
};

/** View keys that write to the physical world and therefore need a second click. */
const DANGER_VIEW_KEYS = ['device.write', 'device.action', 'device.stop', 'composite.run'];

/**
 * Canonical/alias tool names that touch the physical world. `approval/requested`
 * carries only `action` (the tool name) — no viewKey and no danger flag — so this
 * mapping is the only production source for the two-step confirm.
 */
const DANGER_TOOLS = new Set([
  'set_device',
  'write_properties',
  'call_device',
  'invoke_action',
  'send_command',
  'stop',
  'run_composite',
]);

const SENSITIVE_PARAM = /token|secret|password|credential|authorization/i;

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function paramText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Extra parameters shown under a backend-provided description (e.g. set_device properties). */
function supplementaryParams(args: Record<string, unknown> | null): string[] {
  if (!args) return [];
  const lines: string[] = [];
  const properties = recordOf(args.properties);
  if (properties) {
    for (const [name, value] of Object.entries(properties)) {
      if (SENSITIVE_PARAM.test(name)) continue;
      lines.push(`属性：${name} → ${paramText(value)}`);
    }
  }
  for (const key of ['params', 'args'] as const) {
    const bag = recordOf(args[key]);
    if (!bag) continue;
    const entries = Object.entries(bag).filter(([name]) => !SENSITIVE_PARAM.test(name));
    if (entries.length === 0) continue;
    lines.push(
      `${key === 'params' ? '参数' : '指令参数'}：${entries
        .map(([name, value]) => `${name}=${paramText(value)}`)
        .join(' · ')}`,
    );
  }
  return lines;
}

function parseArgs(summary: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(summary);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

function viewKeyOf(input: ApprovalCopyInput, args: Record<string, unknown> | null): string {
  return firstString(input.viewKey, args?.viewKey);
}

/** Danger is a property of the tool's view key, never of the model-written copy. */
export function isDangerousApproval(input: ApprovalCopyInput): boolean {
  if (input.danger === true) return true;
  const args = parseArgs(input.summary);
  if (args?.danger === true) return true;
  const viewKey = viewKeyOf(input, args);
  if (DANGER_VIEW_KEYS.some((danger) => viewKey.startsWith(danger))) return true;
  return DANGER_TOOLS.has(input.tool);
}

function sanitized(summary: string): string {
  const args = parseArgs(summary);
  if (!args) return summary;
  const clean = { ...args };
  delete clean.confirmationToken;
  delete clean.confirmation_token;
  return JSON.stringify(clean, null, 2);
}

export function approvalCopy(input: ApprovalCopyInput): { title: string; description: string } {
  const args = parseArgs(input.summary);
  const rawAction =
    typeof args?.action === 'string'
      ? args.action
      : typeof args?.actionName === 'string'
        ? args.actionName
        : '';
  const viewKey = viewKeyOf(input, args);
  const thingId = typeof args?.thingId === 'string' ? args.thingId : '';
  const deviceName = firstString(args?.thingName, args?.displayName, args?.name);
  const device = deviceName || thingId;
  const actionTitle =
    ACTION_LABELS[rawAction] ||
    TOOL_LABELS[input.tool] ||
    VIEW_KEY_LABELS[viewKey] ||
    '设备操作需要批准';
  const title = input.title || (deviceName ? `${deviceName} · ${actionTitle}` : actionTitle);
  if (input.description) {
    // The backend description omits set_device properties, so keep it and append
    // the sanitized parameters parsed from the raw summary underneath.
    const extra = supplementaryParams(args);
    return {
      title,
      description: extra.length > 0 ? `${input.description}\n${extra.join('\n')}` : input.description,
    };
  }
  if (rawAction || thingId) {
    const label = ACTION_LABELS[rawAction]?.replace('设备', '') || rawAction || '未提供';
    const params =
      args?.params && typeof args.params === 'object' && !Array.isArray(args.params)
        ? { ...(args.params as Record<string, unknown>) }
        : null;
    if (params) {
      delete params.confirmationToken;
      delete params.confirmation_token;
    }
    return {
      title,
      description: [
        device ? `设备：${device}` : '',
        `动作：${label}（${rawAction || '未提供'}）`,
        params && Object.keys(params).length > 0 ? `参数：${JSON.stringify(params)}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }
  return { title, description: sanitized(input.summary) };
}
