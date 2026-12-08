import { render, type TemplateResult } from 'lit';
import { afterEach, describe, expect, it } from 'vitest';
import { renderA2uiIcon } from './icon.js';

function mount(template: TemplateResult): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  render(template, host);
  return host;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('renderA2uiIcon', () => {
  it('hides the SVG glyph from assistive tech', () => {
    const host = mount(renderA2uiIcon({ name: 'warning' }));
    const svg = host.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute('aria-hidden')).toBe('true');
  });
});
