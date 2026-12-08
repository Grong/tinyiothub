/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import { listCssFiles, readCss } from './css-test-utils.js';

const DESIGN_SYSTEM = 'DESIGN_SYSTEM.md';
const ROOT_DESIGN = '../DESIGN.md';
const BASE = 'src/styles/base.css';

const FENCED_CODE = /```[\s\S]*?```/g;
const CSS_COMMENT = /\/\*[\s\S]*?\*\//g;
const DEFINITION = /(--[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*)\s*:/g;
/** Token Reference 里连未加反引号的令牌也要校验 */
const TOKEN = /--[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*/g;
/** 根 DESIGN.md 只认整段反引号包裹的精确令牌名：`--space-*` 通配和 `.x--y` 类名不参与校验 */
const BACKTICKED_TOKEN = /`(--[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*)`/g;
const MANIFEST_FILE = /`(src\/styles\/[A-Za-z0-9_./-]+\.css)`/g;

function tokenReferenceSection(markdown: string): string {
  const start = markdown.indexOf('## 2. Token Reference');
  if (start === -1) return '';
  const end = markdown.indexOf('\n## ', start + 1);
  return markdown.slice(start, end === -1 ? undefined : end);
}

function tokensDefinedInBase(): Set<string> {
  const source = readCss(BASE).replace(CSS_COMMENT, '');
  return new Set([...source.matchAll(DEFINITION)].map((match) => match[1]));
}

/** 代码围栏里的示例可以出现视图作用域令牌（如 `--home-*`），不参与令牌校验 */
function withoutCodeFences(markdown: string): string {
  return markdown.replace(FENCED_CODE, '');
}

describe('Task 4.6 设计文档与代码同步', () => {
  it('文档中引用的每个令牌都在 base.css 定义', () => {
    const defined = tokensDefinedInBase();
    const offenders: string[] = [];
    const designSystem = readCss(DESIGN_SYSTEM);
    const section = tokenReferenceSection(designSystem);
    expect(section, `${DESIGN_SYSTEM} 缺少 §2 Token Reference`).not.toBe('');

    const checks: Array<{ name: string; markdown: string; pattern: RegExp }> = [
      {
        name: `${DESIGN_SYSTEM} §2 Token Reference`,
        markdown: withoutCodeFences(tokenReferenceSection(designSystem)),
        pattern: TOKEN,
      },
      {
        name: ROOT_DESIGN,
        markdown: withoutCodeFences(readCss(ROOT_DESIGN)),
        pattern: BACKTICKED_TOKEN,
      },
    ];

    for (const { name, markdown, pattern } of checks) {
      for (const match of markdown.matchAll(pattern)) {
        const token = match[1] ?? match[0];
        if (!defined.has(token)) offenders.push(`${name} → ${token}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('DESIGN_SYSTEM.md 的文件清单与 src/styles 实际文件一致', () => {
    const listed = [...readCss(DESIGN_SYSTEM).matchAll(MANIFEST_FILE)].map((match) => match[1]);

    expect([...new Set(listed)].sort()).toEqual(listCssFiles());
  });
});
