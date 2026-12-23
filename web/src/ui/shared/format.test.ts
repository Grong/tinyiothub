/**
 * format 契约测试（Task 3.0）。
 *
 * locale 一律取自 i18n.getLocale()；这里把真实 i18n 切到 zh-CN 再断言，
 * 不在实现里硬编码 locale。
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { i18n } from '../../i18n/index.js';
import { formatDateTime, formatNumber, formatRelative, levelLabel } from './format.js';

beforeAll(async () => {
  await i18n.setLocale('zh-CN');
});

describe('formatDateTime', () => {
  it('zh-CN 下输出含年份与月份，且不含 ISO 的 T', () => {
    expect(i18n.getLocale()).toBe('zh-CN');

    const out = formatDateTime('2026-12-08T04:06:23Z');
    expect(out).toContain('2026');
    expect(out).toContain('12');
    expect(out).not.toContain('T');
  });

  it('空值与非法值返回 —', () => {
    expect(formatDateTime(undefined)).toBe('—');
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime('')).toBe('—');
    expect(formatDateTime('not-a-date')).toBe('—');
  });
});

describe('formatRelative', () => {
  it('5 分钟前返回含「分钟」的相对时间', () => {
    const iso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    expect(formatRelative(iso)).toContain('分钟');
  });

  it('30 天前返回绝对时间（等同 formatDateTime）', () => {
    const iso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    expect(formatRelative(iso)).toBe(formatDateTime(iso));
  });

  it('空值与非法值返回 —', () => {
    expect(formatRelative(undefined)).toBe('—');
    expect(formatRelative(null)).toBe('—');
    expect(formatRelative('not-a-date')).toBe('—');
  });
});

describe('formatNumber', () => {
  it('zh-CN 下带千分位', () => {
    expect(formatNumber(1250)).toBe('1,250');
  });

  it('空值返回 —', () => {
    expect(formatNumber(undefined)).toBe('—');
    expect(formatNumber(null)).toBe('—');
    expect(formatNumber(Number.NaN)).toBe('—');
  });
});

describe('levelLabel', () => {
  it('字符串级别映射中文标签', () => {
    expect(levelLabel('critical')).toBe('严重');
    expect(levelLabel('error')).toBe('严重');
    expect(levelLabel('warning')).toBe('警告');
    expect(levelLabel('info')).toBe('信息');
  });

  it('数字级别按 catalog（EventLevel 权重）映射，不回显数字', () => {
    expect(levelLabel(2)).not.toBe('2');
    expect(levelLabel(2)).toBe('信息');
    expect(levelLabel(1)).toBe('调试');
    expect(levelLabel(3)).toBe('警告');
    expect(levelLabel(4)).toBe('严重');
    expect(levelLabel(5)).toBe('严重');
  });

  it('未知级别返回 未知', () => {
    expect(levelLabel('weird')).toBe('未知');
    expect(levelLabel(undefined)).toBe('未知');
    expect(levelLabel(9)).toBe('未知');
  });
});
