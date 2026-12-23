import { describe, expect, it } from 'vitest';
import { type CssRule, listCssFiles, parseTopLevelRules, readCss } from './css-test-utils.js';

const BUTTONS = 'src/styles/components/buttons.css';
const TICKETS = 'src/ui/views/tickets.css';
const AGENTS = 'src/styles/components/agents.css';
const FORMS = 'src/styles/components/forms.css';
const SHARED = 'src/styles/views/shared.css';
const BASE = 'src/styles/base.css';
const UTILITIES = 'src/styles/utilities.css';

function topLevelRules(css: string): CssRule[] {
  return parseTopLevelRules(css).filter((rule) => !rule.selector.startsWith('@'));
}

function selectorParts(rule: CssRule): string[] {
  return rule.selector
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function rulesWithSelector(rules: CssRule[], selector: string): CssRule[] {
  return rules.filter((rule) => selectorParts(rule).includes(selector));
}

/** 目标是 `.btn` / `button` 本身（不含 `.btn--icon` 这类变体）的选择器 */
const BTN_TARGET = /^(?:\.btn|button)(?:[.:[]|$)/;

/** 未限定作用域的 `.btn` / `.btn--primary` / `.btn--ghost`（可带伪类） */
const UNSCOPED_BTN = /^\.btn(?:--primary|--ghost)?(?::[a-z-]+)?$/;

function importantBtnSelectors(css: string): string[] {
  return topLevelRules(css)
    .filter((rule) => rule.body.includes('!important'))
    .filter((rule) => selectorParts(rule).some((part) => BTN_TARGET.test(part)))
    .map((rule) => rule.selector);
}

describe('Task 1.1 按钮变体归位', () => {
  it('buttons.css 顶层定义 .btn--primary：纯主题色、白字、无渐变、无边框', () => {
    const rules = topLevelRules(readCss(BUTTONS));
    const matches = rulesWithSelector(rules, '.btn--primary');
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.some((rule) => /background:\s*var\(--accent-solid\)/.test(rule.body))).toBe(true);
    expect(matches.some((rule) => /color:\s*var\(--on-accent\)/.test(rule.body))).toBe(true);
    for (const rule of matches) {
      expect(rule.body, rule.selector).not.toContain('gradient(');
      expect(rule.body, rule.selector).not.toMatch(/border:\s*1px/);
    }
  });

  it('buttons.css 顶层定义 .btn--ghost 且背景透明', () => {
    const rules = topLevelRules(readCss(BUTTONS));
    const matches = rulesWithSelector(rules, '.btn--ghost');
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.some((rule) => /background:\s*transparent\s*;/.test(rule.body))).toBe(true);
  });

  it('tickets.css 不泄漏未限定作用域的 .btn / .btn--primary / .btn--ghost', () => {
    const rules = topLevelRules(readCss(TICKETS));
    const unscoped: string[] = [];
    for (const rule of rules) {
      for (const part of selectorParts(rule)) {
        if (UNSCOPED_BTN.test(part)) unscoped.push(part);
      }
    }
    expect(unscoped).toEqual([]);

    const scoped = rules.filter((rule) => rule.selector.startsWith('.tickets-page'));
    for (const selector of ['.btn', '.btn--primary', '.btn--ghost']) {
      expect(scoped.some((rule) => selectorParts(rule).includes(`.tickets-page ${selector}`))).toBe(
        true,
      );
    }
  });

  it('tickets.css 不再使用未定义的 --surface / --bg-soft', () => {
    const css = readCss(TICKETS);
    expect(css).not.toContain('var(--surface');
    expect(css).not.toContain('var(--bg-soft');
  });

  it('agents.css 与 forms.css 中不再有 !important 的 .btn / button 规则', () => {
    expect(importantBtnSelectors(readCss(AGENTS))).toEqual([]);
    expect(importantBtnSelectors(readCss(FORMS))).toEqual([]);
  });

  it('全仓库没有对 input / textarea / select 的 !important 边框复位（含 @media）', () => {
    const offenders: string[] = [];
    const TARGET = /(?:^|,)\s*(?:input|textarea|select)(?:[^\w-]|$)/;
    for (const file of listCssFiles()) {
      const css = readCss(file);
      for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = match[1].trim().split('\n').pop() ?? '';
        const body = match[2];
        if (TARGET.test(selector) && /border(?:-top|-right|-bottom|-left)?:\s*none\s*!important/.test(body)) {
          offenders.push(`${file}: ${selector}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('.btn--primary:hover 仍用纯主题色（--accent-hover），不使用任何渐变', () => {
    const rules = topLevelRules(readCss(BUTTONS));
    const hover = rules.filter((rule) => selectorParts(rule).includes('.btn--primary:hover'));
    expect(hover.length).toBeGreaterThan(0);
    expect(hover.some((rule) => rule.body.includes('var(--accent-solid-hover)'))).toBe(true);
    expect(hover.some((rule) => rule.body.includes('gradient('))).toBe(false);
  });

  it('buttons.css 里没有任何按钮使用渐变背景', () => {
    const offenders = topLevelRules(readCss(BUTTONS))
      .filter((rule) => /background[^;]*gradient\(/.test(rule.body))
      .map((rule) => rule.selector);
    expect(offenders).toEqual([]);
  });
});

describe('Task 1.2 状态点与光晕修复', () => {
  it('shared.css 顶层 .status-dot 声明完整且四个变体各自独立', () => {
    const rules = topLevelRules(readCss(SHARED));
    const base = rulesWithSelector(rules, '.status-dot');
    expect(base.length).toBe(1);
    expect(base[0].body).toContain('border-radius: 50%');
    for (const variant of [
      '.status-dot--success',
      '.status-dot--warning',
      '.status-dot--danger',
      '.status-dot--glow',
    ]) {
      expect(rulesWithSelector(rules, variant).length, variant).toBe(1);
    }
  });

  it('src/styles 下没有把 --*-glow-sm 当颜色拼进 box-shadow 的声明', () => {
    const glowVar = /var\(--(?:ok|warn|danger|accent|info)-glow-sm\)/;
    const wholeShadow = /^var\(--(?:ok|warn|danger|accent|info)-glow-sm\)$/;
    const offenders: string[] = [];
    for (const file of listCssFiles()) {
      const css = readCss(file);
      for (const match of css.matchAll(/box-shadow:\s*([^;{}]+)/g)) {
        const value = match[1].trim();
        if (!glowVar.test(value) || wholeShadow.test(value)) continue;
        offenders.push(`${file}: box-shadow: ${value}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/* ===== Task 1.3 对比度 ===== */

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean.slice(0, 6);
  const channel = (offset: number): number => {
    const value = parseInt(full.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

function contrastRatio(fg: string, bg: string): number {
  const a = relativeLuminance(fg);
  const b = relativeLuminance(bg);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

/** 从 base.css 的某个作用域块里解析 `令牌: #hex`（值不写死，跟着 base.css 走） */
function tokensOf(css: string, scope: string): Record<string, string> {
  const rule = parseTopLevelRules(css).find((item) => item.selector === scope);
  if (!rule) throw new Error(`base.css 缺少 ${scope} 规则`);
  const out: Record<string, string> = {};
  for (const match of rule.body.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{3,8})\b/g)) {
    out[match[1]] = match[2];
  }
  return out;
}

describe('Task 1.3 对比度令牌与文字色分离', () => {
  const baseCss = readCss(BASE);
  const dark = tokensOf(baseCss, ':root');
  const light = tokensOf(baseCss, ':root[data-theme="light"]');

  const TEXT_TOKENS = [
    'muted',
    'muted-strong',
    'accent-text',
    'ok-text',
    'warn-text',
    'danger-text',
    'danger-text-strong',
    'info-text',
  ];

  function expectTokens(tokens: Record<string, string>, background: string, label: string): void {
    for (const name of TEXT_TOKENS) {
      expect(tokens[name], `${label} --${name} 未定义`).toBeDefined();
      expect(contrastRatio(tokens[name], background), `${label} --${name}`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
    expect(tokens['border-input'], `${label} --border-input 未定义`).toBeDefined();
    expect(
      contrastRatio(tokens['border-input'], background),
      `${label} --border-input`,
    ).toBeGreaterThanOrEqual(3);
  }

  it('暗色主题文字色 / 输入边框在 card 上达标', () => {
    expectTokens(dark, dark.card, 'dark');
  });

  it('亮色主题文字色 / 输入边框在白底上达标', () => {
    expectTokens(light, '#ffffff', 'light');
  });

  it('主按钮白字在实心主题蓝（含 hover）上达标', () => {
    for (const [label, tokens] of [
      ['dark', dark],
      ['light', light],
    ] as const) {
      expect(tokens['on-accent'], `${label} --on-accent 未定义`).toBeDefined();
      for (const bg of [tokens['accent-solid'], tokens['accent-solid-hover']]) {
        expect(
          contrastRatio(tokens['on-accent'], bg),
          `${label} --on-accent on ${bg}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('--muted-strong 比 --muted 更强（层级不反转）', () => {
    for (const [label, tokens, bg] of [
      ['dark', dark, dark.card],
      ['light', light, '#ffffff'],
    ] as const) {
      expect(
        contrastRatio(tokens['muted-strong'], bg),
        `${label} --muted-strong 应强于 --muted`,
      ).toBeGreaterThan(contrastRatio(tokens['muted'], bg));
    }
  });
});

describe('Task 1.4a 字号与字距令牌定义', () => {
  const baseCss = readCss(BASE);
  const root = parseTopLevelRules(baseCss).find((rule) => rule.selector === ':root');
  const body = parseTopLevelRules(baseCss).find((rule) => rule.selector === 'body');

  const FONT_SIZE_TOKENS: Record<string, string> = {
    'text-2xs': '11px',
    'text-xs': '12px',
    'text-sm': '13px',
    'text-base': '14px',
    'text-lg': '15px',
    'text-xl': '18px',
    'text-2xl': '24px',
    'text-3xl': '32px',
    'text-display': '48px',
  };
  const TRACKING_TOKENS: Record<string, string> = {
    'tracking-display': '-0.03em',
    'tracking-tight': '-0.02em',
    'tracking-label': '0.04em',
  };

  it('base.css :root 定义 9 个字号令牌与 3 个字距令牌', () => {
    expect(root, 'base.css 缺少 :root 规则').toBeDefined();
    const declarations = root?.body ?? '';
    for (const [name, value] of Object.entries({ ...FONT_SIZE_TOKENS, ...TRACKING_TOKENS })) {
      const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(declarations);
      expect(match, `--${name} 未定义`).not.toBeNull();
      expect(match?.[1].trim(), `--${name}`).toBe(value);
    }
  });

  it('body 的 font 简写使用 var(--text-base)', () => {
    expect(body, 'base.css 缺少 body 规则').toBeDefined();
    expect(body?.body).toContain('font: 400 var(--text-base)/1.55 var(--font-body);');
  });
});

describe('Task 1.5 焦点环改为 outline', () => {
  const baseCss = readCss(BASE);
  const utilitiesCss = readCss(UTILITIES);

  it('base.css 的 :focus-visible 使用 outline + outline-offset', () => {
    const rules = parseTopLevelRules(baseCss).filter((rule) => !rule.selector.startsWith('@'));
    const focusRules = rules.filter((rule) => rule.selector.includes(':focus-visible'));
    expect(focusRules.length).toBeGreaterThan(0);
    for (const rule of focusRules) {
      expect(rule.body, rule.selector).toMatch(/outline:\s*2px solid/);
      expect(rule.body, rule.selector).toMatch(/outline-offset:\s*\d/);
      expect(rule.body, rule.selector).not.toContain('box-shadow');
    }
  });

  it('base.css 存在 @media (forced-colors: active) 块', () => {
    const forced = parseTopLevelRules(baseCss).find(
      (rule) => rule.selector === '@media (forced-colors: active)',
    );
    expect(forced, 'base.css 缺少 @media (forced-colors: active)').toBeDefined();
    expect(forced?.body).toContain(':focus-visible');
    expect(forced?.body).toMatch(/outline:\s*2px solid Highlight/);
  });

  it('utilities.css 不再有 *:focus-visible 的 box-shadow 焦点环', () => {
    const offenders = parseTopLevelRules(utilitiesCss)
      .filter((rule) => rule.selector.includes('focus-visible'))
      .filter((rule) => rule.body.includes('box-shadow'))
      .map((rule) => rule.selector);
    expect(offenders).toEqual([]);
  });
});
