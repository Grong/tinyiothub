/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import { type CssRule, listCssFiles, parseTopLevelRules, readCss } from './css-test-utils.js';

const BASE = 'src/styles/base.css';
/** Task 4.1 拥有、但不在 `src/styles` 下的样式文件 */
const HOME = 'src/ui/views/home.css';

const STYLE_FILES = [...listCssFiles(), HOME];

const DEFINITION = /(--[A-Za-z0-9_-]+)\s*:/g;
const REFERENCE = /var\(\s*(--[A-Za-z0-9_-]+)/g;
const RAW_BLUR = /backdrop-filter:\s*[^;{}]*\bblur\(/g;
const VH = /\b100vh\b/;
const DVH = /\b100dvh\b/;

/**
 * 由组件内联 style / 脚本写入的令牌：CSS 里不会有定义，只能走允许清单。
 * 清单与 Task 4.1 计划一致，注释说明每个令牌的写入方。
 */
const INLINE_STYLE_TOKENS = new Set([
  '--i', // 交错序号：story-map.ts / vision-deck.ts / device-deck.ts 写 style="--i: n"
  '--n', // 堆叠卡片数量：story-map.ts 写 style="--n: n"
  '--r', // 粒子旋转角：home.css keyframes 读取，home 视图内联写入
  '--conf', // 置信度：knowledge 视图脚本写入
  '--delay', // 动画延迟：agents 视图内联写入
  '--fg', // A2UI 组件局部前景色：catalog 组件内联写入
  '--mouse-x', // 指针位置：home-panel.ts 写入
  '--mouse-y',
  '--theme-index', // 主题切换序号：theme-toggle.ts 写入
  '--bar-max-width', // 图表条最大宽度：脚本按数据写入
  '--chip-color', // 状态 chip 颜色：脚本写入
  '--lc-color', // 级别 chip 颜色：alarms.ts 写入
  '--role-color', // 角色色：脚本写入
  '--provider-color', // 厂商色：脚本写入
]);
/** `--shell-*` 定义在 layout.css 的 `.shell` 作用域内，chat.css / core.css 在其后代上消费 */
const INLINE_STYLE_PREFIXES = ['--shell-'];

/** 裸 blur() 尚未收敛、且不在 Task 4.1 文件清单内的样式（后续任务处理，见报告遗留问题） */
const RAW_BLUR_EXEMPT = new Set([
  'src/styles/components/chat.css',
  'src/styles/components/core.css',
  'src/styles/components/modals.css',
  'src/styles/layout.css',
  'src/styles/views/local-resources.css',
  'src/styles/views/marketplace.css',
  'src/styles/views/workspace.css',
]);

/** `100vh` 由 Task 4.3（移动端）处理 */
const VH_EXEMPT = new Set(['src/styles/views/devices.css']);

/** 剥离注释但保留换行与列宽，让行号仍然指向原文件 */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

/** 顶层规则 + at-rule（`@media` / `@supports` / `@keyframes`）内的嵌套规则 */
function allRules(css: string): CssRule[] {
  const out: CssRule[] = [];
  const visit = (rules: CssRule[]): void => {
    for (const rule of rules) {
      out.push(rule);
      if (rule.selector.startsWith('@')) visit(parseTopLevelRules(rule.body));
    }
  };
  visit(parseTopLevelRules(css));
  return out;
}

function tokensDefinedIn(source: string): Set<string> {
  const set = new Set<string>();
  for (const match of stripComments(source).matchAll(DEFINITION)) set.add(match[1]);
  return set;
}

/** base.css 全文 + 任意文件里 `:root` / `[data-theme]` 规则中定义的令牌 */
const GLOBAL_DEFINITIONS = ((): Set<string> => {
  const set = new Set<string>();
  for (const file of STYLE_FILES) {
    for (const rule of allRules(readCss(file))) {
      if (file !== BASE && !/:root|\[data-theme/.test(rule.selector)) continue;
      for (const token of tokensDefinedIn(rule.body)) set.add(token);
    }
  }
  return set;
})();

interface LeafRule {
  selector: string;
  body: string;
  inDvhSupports: boolean;
}

function leafRules(css: string, inDvhSupports = false, out: LeafRule[] = []): LeafRule[] {
  for (const rule of parseTopLevelRules(css)) {
    if (rule.selector.startsWith('@')) {
      const dvh = /@supports[^{]*\bheight:\s*100dvh\b/.test(rule.selector);
      leafRules(rule.body, inDvhSupports || dvh, out);
    } else {
      out.push({ selector: rule.selector, body: rule.body, inDvhSupports });
    }
  }
  return out;
}

describe('Task 4.1 令牌、玻璃配方与 100vh', () => {
  it('所有 var(--x) 引用的令牌都在 base.css / 引用文件自身 / :root|[data-theme] 规则里有定义', () => {
    const offenders: string[] = [];
    for (const file of STYLE_FILES) {
      const source = readCss(file);
      const own = tokensDefinedIn(source);
      for (const match of stripComments(source).matchAll(REFERENCE)) {
        const token = match[1];
        if (GLOBAL_DEFINITIONS.has(token) || own.has(token)) continue;
        if (INLINE_STYLE_TOKENS.has(token)) continue;
        if (INLINE_STYLE_PREFIXES.some((prefix) => token.startsWith(prefix))) continue;
        offenders.push(`${file}:${lineOf(source, match.index ?? 0)} → var(${token})`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('backdrop-filter 不出现裸 blur()（统一走 --glass-blur / -shell / -card）', () => {
    const offenders: string[] = [];
    for (const file of STYLE_FILES) {
      if (RAW_BLUR_EXEMPT.has(file)) continue;
      const source = readCss(file);
      for (const match of source.matchAll(RAW_BLUR)) {
        offenders.push(`${file}:${lineOf(source, match.index ?? 0)} → ${match[0].trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('100vh 必须有同一选择器、同一属性的 100dvh 兜底', () => {
    const offenders: string[] = [];
    const vhPropsOf = (body: string): string[] =>
      [...body.matchAll(/\b(min-height|height)\s*:\s*([^;]+);/g)]
        .filter((match) => VH.test(match[2]))
        .map((match) => match[1]);
    for (const file of STYLE_FILES) {
      if (VH_EXEMPT.has(file)) continue;
      const leaves = leafRules(readCss(file));
      const fallbacks = new Set<string>();
      for (const leaf of leaves) {
        if (!leaf.inDvhSupports) continue;
        for (const match of leaf.body.matchAll(/\b(min-height|height)\s*:\s*([^;]+);/g)) {
          if (DVH.test(match[2])) fallbacks.add(`${leaf.selector}|${match[1]}`);
        }
      }
      for (const leaf of leaves) {
        for (const prop of vhPropsOf(leaf.body)) {
          if (fallbacks.has(`${leaf.selector}|${prop}`)) continue;
          offenders.push(`${file} → ${leaf.selector} { ${prop}: 100vh }`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('新增的玻璃 / hover / 语义文字令牌都至少被引用一次', () => {
    const referenced = new Set<string>();
    for (const file of STYLE_FILES) {
      for (const match of stripComments(readCss(file)).matchAll(REFERENCE)) {
        referenced.add(match[1]);
      }
    }
    for (const token of [
      '--glass-blur-shell',
      '--glass-blur-card',
      '--bg-hover-strong',
      '--danger-text-strong',
    ]) {
      expect(referenced.has(token), `${token} 已定义但无人消费`).toBe(true);
    }
  });
});
