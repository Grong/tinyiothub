/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { render, type TemplateResult } from 'lit';
import { afterEach, describe, expect, it } from 'vitest';
import { icon, llmIcon, providerIcon, type IconName } from './icons.js';

/**
 * 计划 Task 4.2 要求新增的图标名（`x` 为既有的关闭字形，因此共 14 个）。
 */
const REQUIRED_ICON_NAMES = [
  'list',
  'grid',
  'tree',
  'check',
  'close',
  'warning',
  'info',
  'plus',
  'gear',
  'search',
  'clock',
  'edit',
  'link',
  'x',
] as const satisfies readonly IconName[];

/** 统一前并存于 icons.ts / 组件 / a2ui 的 Unicode 与 emoji 图标字形。 */
const FORBIDDEN_ICON_GLYPHS = [
  '✓',
  '✕',
  '⚠',
  'ℹ',
  '＋',
  '⚙',
  '◎',
  '☷',
  '⌕',
  '◆',
  '◫',
  '✎',
  '▸',
  '◷',
  'Σ',
  '☑',
  '⧉',
  '🔗',
];

const ICON_CONSUMERS = [
  './components/toast.ts',
  './chat/timeline-render.ts',
  './chat/session-drawer.ts',
  './chat/a2ui/catalog/icon.ts',
];

function mount(template: TemplateResult): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  render(template, host);
  return host;
}

function sourceOf(relPath: string): string {
  return readFileSync(new URL(relPath, import.meta.url), 'utf8');
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('icon set', () => {
  it('计划要求的 14 个名字都渲染为非空 SVG，且带 24 viewBox 与 1.5 线宽', () => {
    expect(REQUIRED_ICON_NAMES).toHaveLength(14);

    for (const name of REQUIRED_ICON_NAMES) {
      const markup = mount(icon(name)).innerHTML;
      expect(markup, name).not.toBe('');
      expect(markup, name).toContain('<svg');
      expect(markup, name).toContain('viewBox="0 0 24 24"');
      expect(markup, name).toContain('stroke-width="1.5"');
    }
  });

  it('未知图标名回退到 circle，而不是抛错', () => {
    const unknown = 'does-not-exist' as unknown as IconName;

    expect(() => icon(unknown)).not.toThrow();
    expect(mount(icon(unknown)).innerHTML).toContain('<circle');
  });
});

describe('LLM / provider icons', () => {
  it('providerIcon 的 alt 用厂商显示名', () => {
    const img = mount(providerIcon('deepseek')).querySelector('img');
    expect(img?.getAttribute('alt')).toBe('DeepSeek');
  });

  it('providerIcon 对未知厂商用通用图标，alt 与 src 都不回退到 openai', () => {
    const img = mount(providerIcon('unknown-vendor')).querySelector('img');
    const alt = img?.getAttribute('alt') ?? '';
    const src = img?.getAttribute('src') ?? '';

    expect(alt).not.toMatch(/openai/i);
    expect(src).not.toMatch(/openai/i);
  });

  it('llmIcon 的 alt 用模型所属厂商显示名', () => {
    const img = mount(llmIcon('claude-3-5-sonnet')).querySelector('img');
    expect(img?.getAttribute('alt')).toBe('Anthropic');
  });

  it('azure 模型不会被标成 OpenAI', () => {
    const img = mount(llmIcon('azure-gpt-4')).querySelector('img');
    expect(img?.getAttribute('alt')).toBe('Azure OpenAI');
    expect(img?.getAttribute('src')).toContain('azure-openai-service');
  });
});

describe('icon consumers', () => {
  it('不再把 Unicode / emoji 字形当图标文本', () => {
    for (const relPath of ICON_CONSUMERS) {
      const source = sourceOf(relPath);
      for (const glyph of FORBIDDEN_ICON_GLYPHS) {
        expect(source, `${relPath} 仍含字形 ${glyph}`).not.toContain(glyph);
      }
    }
  });
});
