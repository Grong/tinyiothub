import { describe, expect, it } from 'vitest';
import { approvalCopy, isDangerousApproval } from './approval-copy.js';

describe('approvalCopy', () => {
  it('turns invoke_action actionName and params into a Chinese device action', () => {
    const copy = approvalCopy({
      tool: 'invoke_action',
      summary: JSON.stringify({
        actionName: 'set_brightness',
        thingId: 'device-light-warehouse',
        params: { brightness: 70, confirmationToken: 'secret-token' },
      }),
    });
    expect(copy.title).toBe('调整亮度');
    expect(copy.description).toContain('动作：调整亮度（set_brightness）');
    expect(copy.description).toContain('亮度');
    expect(JSON.stringify(copy)).not.toContain('secret-token');
  });

  it('turns call_device JSON into a Chinese device action', () => {
    const copy = approvalCopy({
      tool: 'call_device',
      summary: JSON.stringify({
        action: 'turn_off',
        thingId: 'device-light-workshop',
        params: { confirmationToken: 'secret-token' },
      }),
    });
    expect(copy.title).toBe('关闭设备');
    expect(copy.description).toContain('设备：device-light-workshop');
    expect(copy.description).toContain('动作：关闭');
    expect(JSON.stringify(copy)).not.toContain('secret-token');
  });

  it('keeps the real description and adds the parameters from the summary', () => {
    const copy = approvalCopy({
      tool: 'set_device',
      title: '冷却塔 A · 调整设备属性',
      description: '设备：dev-cooling-tower-a\n内容：调整属性值',
      summary: JSON.stringify({
        thingId: 'dev-cooling-tower-a',
        properties: { targetTemperature: 26, mode: 'cooling' },
        confirmationToken: 'secret-token',
      }),
    });
    expect(copy.title).toBe('冷却塔 A · 调整设备属性');
    expect(copy.description).toContain('设备：dev-cooling-tower-a');
    expect(copy.description).toContain('属性：targetTemperature → 26');
    expect(copy.description).toContain('属性：mode → cooling');
    expect(JSON.stringify(copy)).not.toContain('secret-token');
  });

  it('adds call_device params from the real summary shape', () => {
    const copy = approvalCopy({
      tool: 'call_device',
      title: '3号楼空调 · 执行设备操作',
      description: '设备：dev-1\n动作：restart（restart）',
      summary: JSON.stringify({ thingId: 'dev-1', action: 'restart', params: { force: true } }),
    });
    expect(copy.description).toContain('动作：restart');
    expect(copy.description).toContain('参数：force=true');
  });
});

describe('isDangerousApproval', () => {
  it('treats the canonical write/stop/action tools as danger without any viewKey', () => {
    for (const tool of [
      'set_device',
      'write_properties',
      'call_device',
      'invoke_action',
      'send_command',
      'stop',
      'run_composite',
    ]) {
      expect(isDangerousApproval({ tool, summary: '{}' })).toBe(true);
    }
  });

  it('does not require a second click for approvals outside the danger catalog', () => {
    expect(isDangerousApproval({ tool: 'watch', summary: '{}' })).toBe(false);
    expect(isDangerousApproval({ tool: 'todo_write', summary: '{}' })).toBe(false);
  });

  it('still honours an explicit viewKey or danger flag', () => {
    expect(isDangerousApproval({ tool: 'legacy_alias', summary: '{}', viewKey: 'device.write' })).toBe(
      true,
    );
    expect(isDangerousApproval({ tool: 'legacy_alias', summary: '{"danger":true}' })).toBe(true);
  });
});
