import { afterEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({ answerApproval: vi.fn() }));
vi.mock('../../api/assistant.js', () => ({ answerApproval: hoisted.answerApproval }));

import './approval-card.js';
import { ApprovalCard } from './approval-card.js';
import type { PendingApproval } from './timeline-model.js';

async function mount(
  pending: PendingApproval,
  attrs: Record<string, string> = {},
): Promise<ApprovalCard> {
  const el = document.createElement('approval-card') as ApprovalCard;
  el.sessionKey = 'agent:ws:a/s1';
  el.pending = pending;
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

describe('approval-card', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    hoisted.answerApproval.mockReset();
  });

  it('approves and emits answered', async () => {
    hoisted.answerApproval.mockResolvedValue(undefined);
    const el = document.createElement('approval-card') as ApprovalCard;
    el.sessionKey = 'agent:ws:a/s1';
    el.pending = { approvalId: 'a1', tool: 'set_device', summary: '设 24℃' };
    const answered: string[] = [];
    el.addEventListener('answered', (event) =>
      answered.push((event as CustomEvent<string>).detail),
    );
    document.body.appendChild(el);
    await el.updateComplete;
    (el.shadowRoot!.querySelector('.approval-approve') as HTMLButtonElement).click();
    await el.updateComplete;
    expect(hoisted.answerApproval).toHaveBeenCalledWith('agent:ws:a/s1', 'a1', 'approved');
    expect(answered).toEqual(['a1']);
  });

  it('exposes an alertdialog root labelled by its title', async () => {
    const el = await mount({ approvalId: 'a1', tool: 'set_device', summary: '设 24℃' });
    const root = el.shadowRoot!.querySelector('.card')!;
    expect(root.getAttribute('role')).toBe('alertdialog');
    expect(root.getAttribute('aria-modal')).toBe('false');
    const labelledBy = root.getAttribute('aria-labelledby')!;
    expect(labelledBy).toBeTruthy();
    expect(el.shadowRoot!.getElementById(labelledBy)).not.toBeNull();
    const describedBy = root.getAttribute('aria-describedby')!;
    expect(describedBy).toBeTruthy();
    expect(el.shadowRoot!.getElementById(describedBy)).not.toBeNull();
  });

  it('puts deny before approve and focuses deny by default', async () => {
    const el = await mount({ approvalId: 'a1', tool: 'set_device', summary: '设 24℃' });
    const buttons = [...el.shadowRoot!.querySelectorAll('button')];
    const deny = el.shadowRoot!.querySelector<HTMLButtonElement>('.approval-deny')!;
    const approve = el.shadowRoot!.querySelector<HTMLButtonElement>('.approval-approve')!;
    expect(deny).not.toBeNull();
    expect(approve).not.toBeNull();
    expect(buttons.indexOf(deny)).toBeLessThan(buttons.indexOf(approve));
    expect(el.shadowRoot!.activeElement).toBe(deny);
  });

  it('expands long parameters instead of scrolling inside the card', async () => {
    const el = await mount({
      approvalId: 'a1',
      tool: 'set_device',
      summary: JSON.stringify({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 }),
    });
    const styles = ApprovalCard.styles.toString();
    expect(styles).not.toContain('overflow: auto');
    expect(styles).not.toContain('max-height: 132px');
    const params = el.shadowRoot!.querySelector('.approval-params')!;
    expect(
      params.textContent!.split('\n').filter((line) => line.trim()).length,
    ).toBeLessThanOrEqual(6);
    const expand = el.shadowRoot!.querySelector('.approval-expand') as HTMLButtonElement;
    expect(expand.textContent).toContain('展开全部参数');
    expand.click();
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('.approval-expand')).toBeNull();
    expect(
      el.shadowRoot!.querySelector('.approval-params')!.textContent!.split('\n').length,
    ).toBeGreaterThan(6);
  });

  it('dismisses an already-closed approval after a 404 or 409 response', async () => {
    const { ApiError } = await import('../../api/client.js');
    hoisted.answerApproval.mockRejectedValue(new ApiError(404, '审批不存在或已处理'));
    const el = document.createElement('approval-card') as ApprovalCard;
    el.sessionKey = 'agent:ws:a/s1';
    el.pending = { approvalId: 'a1', tool: 'call_device', summary: '重连设备' };
    const answered: string[] = [];
    el.addEventListener('answered', (event) =>
      answered.push((event as CustomEvent<string>).detail),
    );
    document.body.appendChild(el);
    await el.updateComplete;
    (el.shadowRoot!.querySelector('.approval-deny') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(answered).toEqual(['a1']));
    await el.updateComplete;
    expect(el.shadowRoot!.textContent).toContain('未执行任何操作');
    expect(el.shadowRoot!.textContent).not.toContain('已处理');
  });

  it('titles the card with the device display name instead of the raw thing id', async () => {
    const el = await mount({
      approvalId: 'a1',
      tool: 'call_device',
      summary: JSON.stringify({ action: 'turn_on', thingId: 'dev-1', displayName: '3号楼空调' }),
    });
    const title = el.shadowRoot!.querySelector('.approval-title')!;
    expect(title.textContent).toContain('3号楼空调');
    expect(el.shadowRoot!.textContent).not.toContain('dev-1');
  });

  it('requires a second click to approve a danger approval', async () => {
    hoisted.answerApproval.mockResolvedValue(undefined);
    const el = await mount(
      { approvalId: 'a1', tool: 'call_device', summary: '关闭设备' },
      { 'data-danger': 'true' },
    );
    const decided: unknown[] = [];
    el.addEventListener('approval-decide', (event) => decided.push((event as CustomEvent).detail));
    const approve = el.shadowRoot!.querySelector('.approval-approve') as HTMLButtonElement;
    approve.click();
    await el.updateComplete;
    expect(decided).toEqual([]);
    expect(hoisted.answerApproval).not.toHaveBeenCalled();
    expect(el.shadowRoot!.textContent).toContain('再点一次确认执行');
    (el.shadowRoot!.querySelector('.approval-approve') as HTMLButtonElement).click();
    await el.updateComplete;
    expect(decided).toHaveLength(1);
    expect(hoisted.answerApproval).toHaveBeenCalledWith('agent:ws:a/s1', 'a1', 'approved');
  });
});
