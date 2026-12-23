/**
 * 共享格式化（Task 3.0）：时间 / 相对时间 / 数字 / 级别标签。
 *
 * locale 一律取 `i18n.getLocale()`，不在实现里硬编码；空值统一返回「—」。
 */
import { i18n } from '../../i18n/index.js';

const EMPTY = '—';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const RELATIVE_UNITS: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [
  ['day', 24 * 60 * 60 * 1000],
  ['hour', 60 * 60 * 1000],
  ['minute', 60 * 1000],
  ['second', 1000],
];

const LEVEL_LABELS: Record<string, string> = {
  critical: '严重',
  error: '严重',
  warning: '警告',
  info: '信息',
  debug: '调试',
};

/** EventLevel 数字权重（crates/core/src/models/event/event_level.rs）：1=debug … 5=critical */
const NUMERIC_LEVELS: Record<string, string> = {
  '1': 'debug',
  '2': 'info',
  '3': 'warning',
  '4': 'error',
  '5': 'critical',
};

function parseDate(iso: string | undefined | null): Date | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDateTime(iso: string | undefined | null): string {
  const date = parseDate(iso);
  if (!date) return EMPTY;
  return new Intl.DateTimeFormat(i18n.getLocale(), {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(date);
}

export function formatRelative(iso: string | undefined | null): string {
  const date = parseDate(iso);
  if (!date) return EMPTY;

  const diffMs = date.getTime() - Date.now();
  if (Math.abs(diffMs) >= SEVEN_DAYS_MS) return formatDateTime(iso);

  const [unit, unitMs] =
    RELATIVE_UNITS.find(([, ms]) => Math.abs(diffMs) >= ms) ??
    RELATIVE_UNITS[RELATIVE_UNITS.length - 1];
  return new Intl.RelativeTimeFormat(i18n.getLocale(), { numeric: 'auto' }).format(
    Math.round(diffMs / unitMs),
    unit,
  );
}

export function formatNumber(n: number | undefined | null): string {
  if (n === undefined || n === null || Number.isNaN(n)) return EMPTY;
  return new Intl.NumberFormat(i18n.getLocale()).format(n);
}

export function levelLabel(level: string | number | undefined): string {
  if (level === undefined || level === null) return '未知';
  const key = String(level).trim().toLowerCase();
  const name = NUMERIC_LEVELS[key] ?? key;
  return LEVEL_LABELS[name] ?? '未知';
}
