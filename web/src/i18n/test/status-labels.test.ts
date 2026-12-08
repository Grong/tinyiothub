import { describe, expect, it } from 'vitest';
import {
  EVENT_LABELS,
  OUTCOME_LABELS,
  STATUS_LABEL,
  STATUS_LABELS,
  statusLabel,
} from '../../ui/components/global-hud.js';
import {
  TIMELINE_STATUS_LABELS,
  statusLabel as timelineStatusLabel,
} from '../../ui/chat/timeline-render.js';

type Bilingual = Record<'zh-CN' | 'en', string>;

function expectBilingual(table: Record<string, Bilingual>) {
  for (const [key, entry] of Object.entries(table)) {
    expect(entry['zh-CN'], `${key}.zh-CN`).toBeTruthy();
    expect(entry.en, `${key}.en`).toBeTruthy();
  }
}

describe('single-source status copy', () => {
  it('keeps every HUD status table bilingual and reachable through statusLabel', () => {
    for (const table of [STATUS_LABELS, EVENT_LABELS, OUTCOME_LABELS]) {
      expectBilingual(table);
    }
    for (const [key, entry] of Object.entries({
      ...STATUS_LABELS,
      ...EVENT_LABELS,
      ...OUTCOME_LABELS,
    })) {
      expect(statusLabel(key), key).toBe(entry['zh-CN']);
      expect(statusLabel(key, 'en'), key).toBe(entry.en);
    }
  });

  it('keeps the legacy flat zh-CN STATUS_LABEL view', () => {
    expect(STATUS_LABEL.waiting_for_user).toBe('等待你');
    expect(STATUS_LABEL.working).toBe('运行中');
  });

  it('keeps every timeline state bilingual and reachable through statusLabel', () => {
    expectBilingual(TIMELINE_STATUS_LABELS);
    for (const [key, entry] of Object.entries(TIMELINE_STATUS_LABELS)) {
      expect(timelineStatusLabel(key), key).toBe(entry['zh-CN']);
      expect(timelineStatusLabel(key, 'en'), key).toBe(entry.en);
    }
  });

  it('falls back to the key itself for unknown status keys', () => {
    expect(statusLabel('not.a.status')).toBe('not.a.status');
    expect(timelineStatusLabel('not.a.state')).toBe('not.a.state');
  });
});
