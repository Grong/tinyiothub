/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export interface CssRule {
  selector: string;
  body: string;
}

/**
 * 读取 web/ 下的 CSS 文件（路径相对 web 根目录，可带 `web/` 前缀）。
 */
export function readCss(relPath: string): string {
  const normalized = relPath
    .replace(/^\.\//, '')
    .replace(/^web\//, '')
    .split('/')
    .join(path.sep);
  return readFileSync(path.join(WEB_ROOT, normalized), 'utf8');
}

/**
 * 只做顶层规则切分：注释先剥离，字符串内的花括号不计数。
 * at-rule（如 `@media` / `@keyframes`）也算一条顶层规则，selector 为其 prelude，
 * body 为整块内容（含嵌套规则），需要时由调用方自行再解析。
 */
export function parseTopLevelRules(css: string): CssRule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: CssRule[] = [];
  let i = 0;
  const n = source.length;

  while (i < n) {
    let prelude = '';
    let quote: string | null = null;
    while (i < n) {
      const ch = source[i];
      if (quote) {
        if (ch === quote) quote = null;
        prelude += ch;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        prelude += ch;
        i++;
        continue;
      }
      if (ch === '{' || ch === ';' || ch === '}') break;
      prelude += ch;
      i++;
    }
    if (i >= n) break;
    if (source[i] !== '{') {
      i++;
      continue;
    }
    i++;

    let body = '';
    let depth = 1;
    quote = null;
    while (i < n && depth > 0) {
      const ch = source[i];
      i++;
      if (quote) {
        if (ch === quote) quote = null;
        body += ch;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        body += ch;
        continue;
      }
      if (ch === '{') {
        depth++;
        body += ch;
        continue;
      }
      if (ch === '}') {
        depth--;
        if (depth > 0) body += ch;
        continue;
      }
      body += ch;
    }

    const selector = prelude.trim();
    if (selector) rules.push({ selector, body: body.trim() });
  }

  return rules;
}

/**
 * 列出 `src/styles` 下所有 `.css`（递归），返回相对 web 根目录的 posix 路径（已排序）。
 */
export function listCssFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.css')) {
        out.push(path.relative(WEB_ROOT, full).split(path.sep).join('/'));
      }
    }
  };
  walk(path.join(WEB_ROOT, 'src/styles'));
  return out.sort();
}
