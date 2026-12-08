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

  it('approves a non-danger approval on the first click and emits answered', async () => {
    hoisted.answerApproval.mockResolvedValue(undefined);
    const el = document.createElement('approval-card') as ApprovalCard;
    el.sessionKey = 'agent:ws:a/s1';
    el.pending = { approvalId: 'a1', tool: 'watch', summary: '建立条件等待' };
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

  it('keeps a 404 stale card in place and only leaves after the close button', async () => {
    const { ApiError } = await import('../../api/client.js');
    hoisted.answerApproval.mockRejectedValue(new ApiError(404, '审批不存在或已处理'));
    const el = document.createElement('approval-card') as ApprovalCard;
    el.sessionKey = 'agent:ws:a/s1';
    el.pending = { approvalId: 'a1', tool: 'watch', summary: '建立条件等待' };
    const answered: string[] = [];
    el.addEventListener('answered', (event) =>
      answered.push((event as CustomEvent<string>).detail),
    );
    document.body.appendChild(el);
    await el.updateComplete;
    (el.shadowRoot!.querySelector('.approval-deny') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(hoisted.answerApproval).toHaveBeenCalled());
    await el.updateComplete;
    expect(answered).toEqual([]);
    expect(el.shadowRoot!.textContent).toContain('审批已失效，请刷新会话确认执行结果');
    expect(el.shadowRoot!.textContent).not.toContain('未执行任何操作');
    expect(el.shadowRoot!.querySelector('.approval-close')).not.toBeNull();
    expect(el.shadowRoot!.querySelector('.approval-approve')).toBeNull();
    (el.shadowRoot!.querySelector('.approval-close') as HTMLButtonElement).click();
    await el.updateComplete;
    expect(answered).toEqual(['a1']);
  });

  it('keeps a 409 stale card in place with the not-executed copy', async () => {
    const { ApiError } = await import('../../api/client.js');
    hoisted.answerApproval.mockRejectedValue(new ApiError(409, '审批已关闭'));
    const el = document.createElement('approval-card') as ApprovalCard;
    el.sessionKey = 'agent:ws:a/s1';
    el.pending = { approvalId: 'a1', tool: 'watch', summary: '建立条件等待' };
    const answered: string[] = [];
    el.addEventListener('answered', (event) =>
      answered.push((event as CustomEvent<string>).detail),
    );
    document.body.appendChild(el);
    await el.updateComplete;
    (el.shadowRoot!.querySelector('.approval-approve') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(hoisted.answerApproval).toHaveBeenCalled());
    await el.updateComplete;
    expect(answered).toEqual([]);
    expect(el.shadowRoot!.textContent).toContain('未执行任何操作');
    expect(el.shadowRoot!.querySelector('.approval-close')).not.toBeNull();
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

  it('requires a second click for a real set_device approval without viewKey or danger', async () => {
    hoisted.answerApproval.mockResolvedValue(undefined);
    const el = await mount({
      approvalId: 'ap-real-1',
      tool: 'set_device',
      title: '冷却塔 A · 调整设备属性',
      description: '设备：dev-cooling-tower-a\n内容：调整属性值',
      summary: JSON.stringify({
        thingId: 'dev-cooling-tower-a',
        properties: { targetTemperature: 26 },
      }),
    });
    const approve = el.shadowRoot!.querySelector('.approval-approve') as HTMLButtonElement;
    approve.click();
    await el.updateComplete;
    expect(hoisted.answerApproval).not.toHaveBeenCalled();
    expect(el.shadowRoot!.textContent).toContain('再点一次确认执行');
    (el.shadowRoot!.querySelector('.approval-approve') as HTMLButtonElement).click();
    await el.updateComplete;
    expect(hoisted.answerApproval).toHaveBeenCalledWith(
      'agent:ws:a/s1',
      'ap-real-1',
      'approved',
    );
  });

  it('renders the written properties below the real description', async () => {
    const el = await mount({
      approvalId: 'ap-real-1',
      tool: 'set_device',
      title: '冷却塔 A · 调整设备属性',
      description: '设备：dev-cooling-tower-a\n内容：调整属性值',
      summary: JSON.stringify({
        thingId: 'dev-cooling-tower-a',
        properties: { targetTemperature: 26 },
      }),
    });
    const params = el.shadowRoot!.querySelector('.approval-params')!.textContent!;
    expect(params).toContain('设备：dev-cooling-tower-a');
    expect(params).toContain('属性：targetTemperature → 26');
    expect(params.indexOf('内容：调整属性值')).toBeLessThan(
      params.indexOf('属性：targetTemperature → 26'),
    );
  });

  it('mirrors danger onto the host attribute for the host-level style', async () => {
    const el = await mount({
      approvalId: 'ap-real-1',
      tool: 'call_device',
      summary: '{"action":"turn_off"}',
    });
    expect(el.getAttribute('data-danger')).toBe('true');
  });

  it('ignores a decision that lands after the card moved to another approval', async () => {
    let finish: () => void = () => {};
    hoisted.answerApproval.mockImplementation(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const el = await mount({ approvalId: 'a1', tool: 'watch', summary: '建立条件等待' });
    const answered: string[] = [];
    el.addEventListener('answered', (event) =>
      answered.push((event as CustomEvent<string>).detail),
    );
    (el.shadowRoot!.querySelector('.approval-deny') as HTMLButtonElement).click();
    await el.updateComplete;

    el.pending = { approvalId: 'a2', tool: 'watch', summary: '另一个等待' };
    await el.updateComplete;
    finish();
    await vi.waitFor(() => expect(hoisted.answerApproval).toHaveBeenCalled());
    await el.updateComplete;

    expect(answered).toEqual([]);
    expect(el.shadowRoot!.textContent).not.toContain('已处理');
    expect(el.shadowRoot!.querySelector('.approval-approve')).not.toBeNull();
  });

  it('keeps 44px touch targets inside the shadow root', async () => {
    await mount({ approvalId: 'a1', tool: 'watch', summary: '建立条件等待' });
    const styles = ApprovalCard.styles.toString();
    expect(styles).toContain('@media (pointer: coarse)');
    expect(styles).toContain('min-height: 44px');
    expect(styles).toMatch(/\.approval-approve,[\s\S]*?\.approval-deny[\s\S]*?min-height: 44px/);
  });
});
