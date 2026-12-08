import { describe, expect, it } from 'vitest';
import { type CssRule, listCssFiles, parseTopLevelRules, readCss } from './css-test-utils.js';

const LAYOUT_MOBILE = 'src/styles/layout.mobile.css';
const SHARED = 'src/styles/views/shared.css';
const TABLES = 'src/styles/components/tables.css';
const DEVICES = 'src/styles/views/devices.css';
const BUTTONS = 'src/styles/components/buttons.css';

/** Task 4.3 触控命中区：@media (pointer: coarse) 内统一 44px 的选择器 */
const TOUCH_TARGET_SELECTORS = [
  '.btn',
  '.btn--sm',
  '.cell-actions .btn',
  '.modal-close',
  '.icon-button',
  '.composer-send',
  '.composer-stop',
  '.alarm-tab',
  '.level-chip2',
  '.approval-approve',
  '.approval-deny',
];

function selectorParts(rule: CssRule): string[] {
  return rule.selector
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

/** 展开 @media / @supports 内的规则，便于按选择器查找。 */
function flattenRules(css: string): CssRule[] {
  const out: CssRule[] = [];
  for (const rule of parseTopLevelRules(css)) {
    out.push(rule);
    if (rule.selector.startsWith('@media') || rule.selector.startsWith('@supports')) {
      out.push(...flattenRules(rule.body));
    }
  }
  return out;
}

function styleRules(css: string): CssRule[] {
  return flattenRules(css).filter((rule) => !rule.selector.startsWith('@'));
}

function topLevelStyleRules(css: string): CssRule[] {
  return parseTopLevelRules(css).filter((rule) => !rule.selector.startsWith('@'));
}

function rulesWithSelector(rules: CssRule[], selector: string): CssRule[] {
  return rules.filter((rule) => selectorParts(rule).includes(selector));
}

function mediaBlocks(css: string, prelude: string): CssRule[] {
  return parseTopLevelRules(css).filter((rule) => rule.selector === prelude);
}

function mediaBlock(css: string, prelude: string): CssRule | undefined {
  return mediaBlocks(css, prelude)[0];
}

function innerRules(block: CssRule | undefined): CssRule[] {
  return parseTopLevelRules(block?.body ?? '');
}

describe('Task 4.3 移动端与触控', () => {
  it('shared.css 的 .table-container 规则含 overflow-x: auto（不再是 hidden）', () => {
    const matches = rulesWithSelector(styleRules(readCss(SHARED)), '.table-container');
    expect(matches.length).toBeGreaterThan(0);
    for (const rule of matches) {
      expect(rule.body, rule.selector).toMatch(/overflow-x:\s*auto/);
      expect(rule.body, rule.selector).not.toMatch(/overflow:\s*hidden/);
    }
  });

  it('src/styles 下没有任何 .table-container 规则把 overflow 设成 hidden', () => {
    const offenders: string[] = [];
    for (const file of listCssFiles()) {
      for (const rule of styleRules(readCss(file))) {
        if (!selectorParts(rule).includes('.table-container')) continue;
        if (/overflow:\s*hidden/.test(rule.body)) offenders.push(`${file} → ${rule.selector}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('shared.css 的 .table-container 右缘有渐隐提示', () => {
    const matches = rulesWithSelector(styleRules(readCss(SHARED)), '.table-container');
    expect(
      matches.some(
        (rule) =>
          /linear-gradient/.test(rule.body) && /background-attachment:[^;]*local/.test(rule.body),
      ),
      '.table-container 缺少随内容滚动的右缘渐隐遮罩',
    ).toBe(true);
  });

  it('layout.mobile.css 中 .content-header 不再 display: none（改为缩小字号 / 隐藏副标题）', () => {
    const css = readCss(LAYOUT_MOBILE);
    const headerRules = rulesWithSelector(styleRules(css), '.content-header');
    expect(headerRules.length).toBeGreaterThan(0);
    for (const rule of headerRules) {
      expect(rule.body, rule.selector).not.toMatch(/display:\s*none/);
    }

    const subRules = styleRules(css).filter((rule) =>
      selectorParts(rule).some((part) => part.includes('.page-sub')),
    );
    expect(subRules.length, '窄屏应隐藏副标题 .page-sub').toBeGreaterThan(0);
    expect(subRules.some((rule) => /display:\s*none/.test(rule.body))).toBe(true);

    const titleRules = styleRules(css).filter((rule) =>
      selectorParts(rule).some((part) => part.includes('.page-title')),
    );
    expect(titleRules.length, '窄屏应缩小 .page-title 字号').toBeGreaterThan(0);
    expect(titleRules.some((rule) => /font-size:\s*var\(--text-/.test(rule.body))).toBe(true);
  });

  it('存在 @media (pointer: coarse) 块，触控命中区 min-height / min-width 为 44px', () => {
    const inner = [BUTTONS, SHARED, TABLES, DEVICES, LAYOUT_MOBILE].flatMap((file) =>
      mediaBlocks(readCss(file), '@media (pointer: coarse)').flatMap((block) => innerRules(block)),
    );
    expect(inner.length, '缺少 @media (pointer: coarse) 块').toBeGreaterThan(0);

    for (const selector of TOUCH_TARGET_SELECTORS) {
      const matches = rulesWithSelector(inner, selector);
      expect(matches.length, `${selector} 未出现在 @media (pointer: coarse)`).toBeGreaterThan(0);
      for (const rule of matches) {
        expect(rule.body, selector).toMatch(/min-height:\s*44px/);
        expect(rule.body, selector).toMatch(/min-width:\s*44px/);
      }
    }
  });

  it('devices.css 的 .device-card__actions 在 @media (hover: none) 下 opacity: 1', () => {
    const css = readCss(DEVICES);
    const block = mediaBlock(css, '@media (hover: none)');
    expect(block, 'devices.css 缺少 @media (hover: none)').toBeDefined();
    const matches = rulesWithSelector(innerRules(block), '.device-card__actions');
    expect(matches.length).toBeGreaterThan(0);
    for (const rule of matches) {
      expect(rule.body, rule.selector).toMatch(/opacity:\s*1\s*;/);
    }
  });

  it('devices.css 的 .device-card__actions 默认可见，仅在 @media (hover: hover) 下隐藏', () => {
    const css = readCss(DEVICES);
    const base = rulesWithSelector(topLevelStyleRules(css), '.device-card__actions');
    expect(base.length).toBe(1);
    expect(base[0].body).toMatch(/opacity:\s*1\s*;/);

    const hoverRules = innerRules(mediaBlock(css, '@media (hover: hover)'));
    expect(
      hoverRules.some(
        (rule) =>
          selectorParts(rule).some(
            (part) => part.includes(':not(:hover)') && part.includes(':not(:focus-within)'),
          ) && /opacity:\s*0\s*;/.test(rule.body),
      ),
      '@media (hover: hover) 下应只在未 hover / 未聚焦时隐藏卡片操作',
    ).toBe(true);
  });

  it('导航横向滚动有可见提示（.nav-scroll-hint 或渐隐遮罩规则）', () => {
    const css = readCss(LAYOUT_MOBILE);
    const rules = styleRules(css);
    const hasHintRule = rules.some((rule) =>
      selectorParts(rule).some((part) => part.includes('.nav-scroll-hint')),
    );
    const hasFadeRule = rules.some(
      (rule) =>
        selectorParts(rule).some((part) => part === '.nav' || part.startsWith('.nav::')) &&
        /mask-image:\s*linear-gradient/.test(rule.body),
    );
    expect(hasHintRule || hasFadeRule, '缺少 .nav-scroll-hint 或渐隐遮罩规则').toBe(true);
    expect(css, '窄屏导航不应隐藏滚动条').not.toMatch(/scrollbar-width:\s*none/);
    expect(css, '窄屏导航不应隐藏滚动条').not.toMatch(
      /\.nav::-webkit-scrollbar\s*\{[^}]*display:\s*none/,
    );
  });

  it('tables.css 在 ≤640px 给 .data-table 最小宽度并让操作列吸右', () => {
    const inner = innerRules(mediaBlock(readCss(TABLES), '@media (max-width: 640px)'));
    expect(inner.length, 'tables.css 缺少 @media (max-width: 640px)').toBeGreaterThan(0);

    const table = rulesWithSelector(inner, '.data-table');
    expect(table.some((rule) => /min-width:\s*640px/.test(rule.body))).toBe(true);

    const actions = inner.filter((rule) =>
      selectorParts(rule).some((part) => part.includes('.cell-actions')),
    );
    expect(actions.length, '缺少 .cell-actions 吸右规则').toBeGreaterThan(0);
    expect(
      actions.some(
        (rule) =>
          /position:\s*sticky/.test(rule.body) &&
          /right:\s*0/.test(rule.body) &&
          /box-shadow/.test(rule.body),
      ),
      '操作列应 position: sticky; right: 0 且带左侧阴影',
    ).toBe(true);
  });

  it('事件表在 ≤640px 隐藏「类型」列', () => {
    const inner = innerRules(mediaBlock(readCss(TABLES), '@media (max-width: 640px)'));
    const hide = inner.filter((rule) =>
      selectorParts(rule).some(
        (part) => part.startsWith('view-events') && part.includes('nth-child(2)'),
      ),
    );
    expect(hide.length, '缺少事件表「类型」列隐藏规则').toBeGreaterThan(0);
    for (const rule of hide) {
      expect(rule.body, rule.selector).toMatch(/display:\s*none/);
    }
  });

  it('devices.css 不再有 var(--success, #2ecc71)，100vh 均有 100dvh 兜底', () => {
    const css = readCss(DEVICES);
    expect(css).not.toContain('var(--success, #2ecc71)');
    const offenders = styleRules(css)
      .filter((rule) => /100vh/.test(rule.body) && !/100dvh/.test(rule.body))
      .map((rule) => rule.selector);
    expect(offenders).toEqual([]);
  });
});
