/// <reference types="node" />
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { listCssFiles, readCss } from './css-test-utils.js';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** 列出 `src/ui` 下所有非测试 `.ts` 与 `.css`（递归），返回相对 web 根目录的 posix 路径（已排序）。 */
function listUiSourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.css')) {
        out.push(path.relative(WEB_ROOT, full).split(path.sep).join('/'));
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
        out.push(path.relative(WEB_ROOT, full).split(path.sep).join('/'));
      }
    }
  };
  walk(path.join(WEB_ROOT, 'src/ui'));
  return out.sort();
}

const TARGET_FILES = [...listCssFiles(), ...listUiSourceFiles()];

const BARE_FONT_SIZE_PX = /font-size:\s*(-?\d+(?:\.\d+)?)px\b/g;
const FONT_SIZE_DECLARATION = /font-size:\s*([^;}\n]+)/g;
const PX_IN_DECLARATION = /(-?\d+(?:\.\d+)?)px\b/g;
const BARE_LETTER_SPACING_PX = /letter-spacing:\s*(-?\d+(?:\.\d+)?)px\b/g;

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

describe('字号与字距令牌', () => {
  it('src/styles/**/*.css 与 src/ui/**/*.{ts,css} 中不存在 font-size 裸 px 值', () => {
    const offenders: string[] = [];
    for (const file of TARGET_FILES) {
      const source = readCss(file);
      for (const match of source.matchAll(BARE_FONT_SIZE_PX)) {
        offenders.push(`${file}:${lineOf(source, match.index ?? 0)} → font-size: ${match[1]}px`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('font-size 中不存在小于 11px 的 px 值', () => {
    const offenders: string[] = [];
    for (const file of TARGET_FILES) {
      const source = readCss(file);
      for (const decl of source.matchAll(FONT_SIZE_DECLARATION)) {
        const value = (decl[1] ?? '').trim();
        for (const px of value.matchAll(PX_IN_DECLARATION)) {
          if (parseFloat(px[1]) < 11) {
            offenders.push(`${file}:${lineOf(source, decl.index ?? 0)} → font-size: ${value}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('src/styles/**/*.css 与 src/ui/**/*.{ts,css} 中不存在 letter-spacing 裸 px 值', () => {
    const offenders: string[] = [];
    for (const file of TARGET_FILES) {
      const source = readCss(file);
      for (const match of source.matchAll(BARE_LETTER_SPACING_PX)) {
        offenders.push(
          `${file}:${lineOf(source, match.index ?? 0)} → letter-spacing: ${match[1]}px`,
        );
      }
    }
    expect(offenders).toEqual([]);
  });
});
