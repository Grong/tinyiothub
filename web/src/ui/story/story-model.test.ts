import { describe, expect, it } from 'vitest';
import { TimelineModel } from '../chat/timeline-model.js';
import type { SessionEvent } from '../../api/assistant.js';
import { buildStory, deviceHealthLabel, deviceTypeLabel, failureCopy } from './story-model.js';
import { buildMonthBuckets, buildWeekBuckets, computeAchievements } from './story-achievements.js';
import type { BrainEvent } from '../../api/brain-events.js';

const TEST_VIEW_KEYS: Record<string, string> = {
  read_device: 'device.read',
  get_thing: 'device.read',
  get_thing_profile: 'device.read',
  list_devices: 'device.list',
  list_things: 'device.list',
  search_things: 'device.list',
  read_property: 'property.read',
  read_properties: 'property.read',
  set_device: 'device.write',
  write_properties: 'device.write',
  call_device: 'device.action',
  invoke_action: 'device.action',
  send_command: 'device.action',
  query_events: 'event.history',
  get_device_history: 'event.history',
  alarm_list: 'alarm.list',
  list_alarms: 'alarm.list',
  todo_write: 'todo.write',
  update_todo: 'todo.write',
  ask_user: 'interaction.ask',
  spawn_subagent: 'subagent.spawn',
  get_skill: 'skill.load',
};

function event(seq: number, eventType: string, payloadJson: Record<string, unknown>): SessionEvent {
  if ((eventType === 'tool/call' || eventType === 'tool/result') && typeof payloadJson.tool === 'string' && !payloadJson.viewKey) {
    payloadJson = { ...payloadJson, viewKey: TEST_VIEW_KEYS[payloadJson.tool] ?? 'generic' };
  }
  return {
    seq,
    eventId: `e${seq}`,
    sessionId: 'agent:ws:a/s1',
    executionMode: 'production',
    runId: 'run1',
    taskId: null,
    eventType,
    occurredAt: '2026-11-19T00:00:00Z',
    causeId: null,
    schemaV: 1,
    payloadDigest: 'd',
    payloadJson,
  };
}

function timelineOf(...events: SessionEvent[]): TimelineModel {
  const model = new TimelineModel();
  for (const item of events) model.ingestEvent(item);
  return model;
}

const deviceResult = {
  thing: {
    id: 'dev-1',
    name: 'cooling_tower_a',
    displayName: '冷却塔 A',
    thingType: 'device',
    health: 'bad',
    online: false,
  },
  properties: [
    { name: 'outlet_temperature', displayName: '出水温度', currentValue: '32.5', unit: '°C' },
    { name: 'fan_speed', displayName: '风机转速', currentValue: '0', unit: 'rpm' },
  ],
  commands: [],
  zone: '3 号楼屋面',
};

const evidence = [
  { evidenceId: 'ev-1', mime: 'image/jpeg', sourceSeq: 8, mediaTime: '2026-11-19T00:02:00Z' },
];

describe('buildStory', () => {
  it('translates a device read into a business step, device card and vision card', () => {
    const model = timelineOf(
      event(1, 'trigger/received', { trigger: 'schedule', sourceId: 'wake-1' }),
      event(2, 'turn/start', { turnId: 't1' }),
      event(3, 'tool/call', {
        toolCallId: 'c1',
        tool: 'read_device',
        args: { thingId: 'dev-1' },
      }),
      event(4, 'tool/result', {
        toolCallId: 'c1',
        tool: 'read_device',
        result: JSON.stringify(deviceResult),
        evidence,
      }),
      event(5, 'assistant/message', {
        messageId: 'm1',
        text: '冷却塔 A 离线，已通知值班人员。',
      }),
      event(6, 'turn/end', { turnId: 't1', outcome: 'completed', toolCalls: 1 }),
    );

    const story = buildStory(model.blocks, []);

    expect(story.sections).toHaveLength(1);
    expect(story.origin).toBe('schedule');
    expect(story.sections[0].conclusion).toContain('冷却塔 A 离线');
    expect(story.sections[0].steps).toHaveLength(1);
    expect(story.sections[0].steps[0].metrics).toEqual(
      expect.arrayContaining([
        { name: '出水温度', value: '32.5 °C' },
        { name: '风机转速', value: '0 rpm' },
      ]),
    );
    expect(story.sections[0].steps[0].rawResult).toContain('"id":"dev-1"');

    expect(story.devices).toHaveLength(1);
    expect(story.devices[0]).toMatchObject({
      id: 'dev-1',
      name: '冷却塔 A',
      online: false,
      health: 'bad',
      zone: '3 号楼屋面',
    });
    expect(story.devices[0].metrics).toHaveLength(2);

    expect(story.sections[0].steps[0]).toMatchObject({
      title: '读取「冷却塔 A」的实时状态',
      status: 'done',
      tone: 'read',
      deviceId: 'dev-1',
      finding: '设备离线',
    });
    expect(story.sections[0].steps[0].detail).toContain('离线');
    expect(story.sections[0].steps[0].detail).toContain('2 项属性');

    expect(story.vision).toHaveLength(1);
    expect(story.vision[0]).toMatchObject({
      evidenceId: 'ev-1',
      deviceId: 'dev-1',
      deviceName: '冷却塔 A',
      caption: '现场画面',
    });
    expect(story.findings).toEqual([
      {
        deviceId: 'dev-1',
        deviceName: '冷却塔 A',
        label: '设备离线',
        at: '2026-11-19T00:00:00Z',
      },
    ]);
    expect(story.stats).toEqual({
      devices: 1,
      inspected: 1,
      vision: 1,
      findings: 1,
      actions: 0,
      steps: 1,
    });
  });

  it('summarizes a device inventory without pretending every item was inspected', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't1' }),
      event(2, 'tool/call', {
        toolCallId: 'c1',
        tool: 'list_things',
        args: { thingType: 'device' },
      }),
      event(3, 'tool/result', {
        toolCallId: 'c1',
        tool: 'list_things',
        result: JSON.stringify({
          items: [
            { id: 'd1', name: '送风机 1' },
            { id: 'd2', name: '送风机 2' },
          ],
          total: 2,
        }),
      }),
    );

    const story = buildStory(model.blocks, []);

    expect(story.sections[0].steps[0].title).toBe('梳理需要关注的设备');
    expect(story.sections[0].steps[0].detail).toBe('共 2 台');
    expect(story.devices.map((device) => device.name)).toEqual(['送风机 1', '送风机 2']);
    expect(story.stats.vision).toBe(0);
    expect(story.stats.inspected).toBe(0);
    expect(story.stats.actions).toBe(0);
  });

  it('marks failed operations without inventing a business finding', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't1' }),
      event(2, 'tool/call', {
        toolCallId: 'c1',
        tool: 'invoke_action',
        args: { thingId: 'dev-2', actionName: 'start' },
      }),
      event(3, 'tool/result', {
        toolCallId: 'c1',
        tool: 'invoke_action',
        result: JSON.stringify({ success: false, error: '设备正被占用' }),
      }),
    );

    const story = buildStory(model.blocks, []);
    const step = story.sections[0].steps[0];

    expect(step.status).toBe('failed');
    expect(step.finding).toBeUndefined();
    expect(step.detail).toContain('设备正被占用');
    expect(step.tone).toBe('write');
    expect(story.stats.findings).toBe(0);
  });

  it('uses real alarm data for findings and ignores failed tool attempts', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't-alarm' }),
      event(2, 'tool/call', { toolCallId: 'c1', tool: 'alarm_list', args: {} }),
      event(3, 'tool/result', {
        toolCallId: 'c1',
        tool: 'alarm_list',
        result: JSON.stringify({
          data: [
            { id: 'alarm-005', alarmLevel: 'critical', message: 'A栋车间烟雾浓度异常' },
            { id: 'alarm-003', alarmLevel: 'warning', message: '冷链温度异常' },
          ],
          pagination: { total_count: 2 },
        }),
      }),
      event(4, 'tool/call', { toolCallId: 'c2', tool: 'alarm_acknowledge', args: { id: 'alarm-005' } }),
      event(5, 'tool/result', {
        toolCallId: 'c2',
        tool: 'alarm_acknowledge',
        result: JSON.stringify({ success: false, error: '报警未找到: alarm-005' }),
      }),
    );
    const story = buildStory(model.blocks, []);
    expect(story.findings.map((finding) => finding.label)).toEqual(['发现 2 条告警']);
    expect(story.devices.map((device) => device.id)).not.toContain('alarm-005');
  });

  it('surfaces per-frame detection findings as business issues', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't1' }),
      event(2, 'tool/call', {
        toolCallId: 'c1',
        tool: 'read_device',
        args: { thingId: 'cam-1', sources: ['cam-1'] },
      }),
      event(3, 'tool/result', {
        toolCallId: 'c1',
        tool: 'read_device',
        result: JSON.stringify({
          thingId: 'cam-1',
          name: '屋面摄像头 02',
          thingType: 'device',
          health: 'ok',
          online: true,
          sources: [
            {
              source: 'cam-1',
              dataKind: 'detections',
              text: '画面右侧发现明火与烟雾',
              data: [{ label: 'fire' }],
            },
          ],
        }),
      }),
    );

    const story = buildStory(model.blocks, []);
    expect(story.sections[0].steps[0].finding).toBe('画面：画面右侧发现明火与烟雾');
    expect(story.stats.findings).toBe(1);
  });

  it('deduplicates repeated findings for the same device', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't1' }),
      event(2, 'tool/call', {
        toolCallId: 'c1',
        tool: 'read_device',
        args: { thingId: 'dev-1' },
      }),
      event(3, 'tool/result', {
        toolCallId: 'c1',
        tool: 'read_device',
        result: JSON.stringify(deviceResult),
      }),
      event(4, 'tool/call', {
        toolCallId: 'c2',
        tool: 'read_device',
        args: { thingId: 'dev-1' },
      }),
      event(5, 'tool/result', {
        toolCallId: 'c2',
        tool: 'read_device',
        result: JSON.stringify(deviceResult),
      }),
    );

    const story = buildStory(model.blocks, []);
    expect(story.sections[0].findingCount).toBe(1);
    expect(story.stats.findings).toBe(1);
  });

  it('keeps the right rail scoped to the latest round', () => {
    const firstRound = [
      event(1, 'turn/start', { turnId: 't1' }),
      event(2, 'tool/call', {
        toolCallId: 'c1',
        tool: 'read_device',
        args: { thingId: 'dev-1' },
      }),
      event(3, 'tool/result', {
        toolCallId: 'c1',
        tool: 'read_device',
        result: JSON.stringify(deviceResult),
        evidence,
      }),
      event(4, 'turn/end', { turnId: 't1', outcome: 'completed' }),
    ];
    const secondRound = [
      event(5, 'turn/start', { turnId: 't2' }),
      event(6, 'tool/call', {
        toolCallId: 'c2',
        tool: 'read_device',
        args: { thingId: 'dev-2' },
      }),
      event(7, 'tool/result', {
        toolCallId: 'c2',
        tool: 'read_device',
        result: JSON.stringify({
          thingId: 'dev-2',
          name: '循环泵 1#',
          thingType: 'device',
          health: 'ok',
          zone: 'B1 泵房',
          online: true,
          state: { 出口压力: '0.62' },
        }),
        evidence: [
          {
            evidenceId: 'ev-2',
            mime: 'image/jpeg',
            sourceSeq: 9,
            mediaTime: '2026-11-19T00:03:00Z',
          },
        ],
      }),
      event(8, 'turn/end', { turnId: 't2', outcome: 'completed' }),
    ];

    const story = buildStory(timelineOf(...firstRound, ...secondRound).blocks, []);
    expect(story.devices).toHaveLength(2);
    expect(story.vision).toHaveLength(2);
    expect(story.latestSectionId).toBe('t2');
    expect(story.latestDevices.map((device) => device.name)).toEqual(['循环泵 1#']);
    expect(story.latestVision.map((item) => item.evidenceId)).toEqual(['ev-2']);
    expect(story.latestStats).toEqual({
      devices: 1,
      inspected: 1,
      vision: 1,
      findings: 0,
      actions: 0,
    });
  });

  it('does not invent zero counts when a tool result is truncated', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't1' }),
      event(2, 'tool/call', { toolCallId: 'c1', tool: 'list_things', args: {} }),
      event(3, 'tool/result', {
        toolCallId: 'c1',
        tool: 'list_things',
        result: '{"items":[{"id":"d1","name":"送风机',
      }),
    );

    const story = buildStory(model.blocks, []);
    expect(story.sections[0].steps[0].detail).toBe('已完成');
  });

  it('keeps the latest plan and the reasoning used to reach it', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't1' }),
      event(2, 'assistant/message', {
        turnId: 't1',
        stepId: 't1:s1',
        messageId: 'm1',
        text: '',
        reasoning: '先看离线设备，再看告警。',
        stream: [{ kind: 'reasoning', atMs: 1, text: '先看离线设备，再看告警。' }],
      }),
      event(3, 'todo/write', {
        todos: [
          { content: '检查离线设备', status: 'completed', activeForm: '检查离线设备' },
          { content: '确认告警', status: 'in_progress', activeForm: '确认告警' },
        ],
      }),
    );

    const story = buildStory(model.blocks, [
      { content: '检查离线设备', status: 'completed', activeForm: '检查离线设备' },
      { content: '确认告警', status: 'in_progress', activeForm: '确认告警' },
    ]);

    expect(story.plans).toHaveLength(2);
    expect(story.sections[0].reasoning).toContain('先看离线设备');
    expect(story.sections[0].steps).toContainEqual(
      expect.objectContaining({ title: 'AI 在思考', tone: 'think', status: 'done' }),
    );
  });

  it('keeps an unanswered question visible after the turn ends', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't-q' }),
      event(2, 'question/asked', {
        questionId: 'q-closed',
        questions: [
          {
            header: '重连授权',
            question: '是否继续重连？',
            multiSelect: false,
            options: [],
          },
        ],
      }),
      event(3, 'turn/end', { turnId: 't-q', outcome: 'cancelled' }),
    );
    const story = buildStory(model.blocks, []);
    const latest = story.sections[story.sections.length - 1];
    const waiting = latest?.steps.find((step) => step.title.includes('重连授权'));
    expect(waiting?.title).toContain('确认未完成');
    expect(waiting?.status).toBe('failed');
  });

  it('surfaces a pending question as a waiting step', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't-wait' }),
      event(2, 'assistant/message', { turnId: 't-wait', messageId: 'm-wait', text: '诊断完成，需要确认操作范围。' }),
      event(3, 'question/asked', {
        questionId: 'q-1',
        questions: [
          {
            header: '重连授权',
            question: '是否执行离线传感器重连？',
            multiSelect: false,
            options: [
              { label: '仅网关 restart', description: '只重启网关并复查' },
              { label: '全部执行', description: '21 次写操作' },
            ],
          },
        ],
      }),
    );
    const story = buildStory(model.blocks, [], {
      questionId: 'q-1',
      at: '2026-11-20T09:09:37.000Z',
      questions: [
        {
          header: '重连授权',
          question: '是否执行离线传感器重连？',
          multiSelect: false,
          options: [
            { label: '仅网关 restart', description: '只重启网关并复查' },
            { label: '全部执行', description: '21 次写操作' },
          ],
        },
      ],
    });
    const latest = story.sections[story.sections.length - 1];
    const waiting = latest?.steps.find((step) => step.title.includes('重连授权'));
    expect(waiting?.status).toBe('running');
    expect(waiting?.detail).toContain('离线传感器重连');
  });

  it('uses only the latest assistant settlement as the turn conclusion', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't-final' }),
      event(2, 'assistant/message', {
        turnId: 't-final',
        stepId: 't-final:s1',
        messageId: 'm-step-1',
        text: '中间过程：我先继续读取下一台设备。',
      }),
      event(3, 'tool/call', { toolCallId: 'c1', tool: 'read_device', args: { thingId: 'dev-1' } }),
      event(4, 'tool/result', { toolCallId: 'c1', tool: 'read_device', result: JSON.stringify(deviceResult) }),
      event(5, 'assistant/message', {
        turnId: 't-final',
        stepId: 't-final:s2',
        messageId: 'm-step-2',
        text: '最终结论：本轮巡检完成。',
      }),
      event(6, 'turn/end', { turnId: 't-final', outcome: 'completed' }),
    );
    const story = buildStory(model.blocks, []);
    expect(story.sections[0].conclusion).toBe('最终结论：本轮巡检完成。');
    expect(story.sections[0].conclusion).not.toContain('中间过程');
  });

  it('attaches the skill conclusion to its skill step', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't-skill' }),
      event(2, 'skill/loaded', {
        name: 'inspection',
        skillId: 'inspection',
        title: '设备巡检',
        description: '检查设备',
      }),
      event(3, 'skill/completed', {
        name: 'inspection',
        skillId: 'inspection',
        title: '设备巡检',
        status: 'completed',
        summary: '巡检完成：全部在线。',
      }),
      event(4, 'turn/end', { turnId: 't-skill', outcome: 'completed' }),
    );
    const story = buildStory(model.blocks, []);
    const skillStep = story.sections[0].steps.find((item) => item.viewKey === 'skill.load');
    expect(skillStep?.skillConclusion).toBe('巡检完成：全部在线。');
    expect(skillStep?.skillOutcome).toBe('completed');
  });

  it('turns the first assistant narration into an opening plan step', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't-open' }),
      event(2, 'assistant/message', {
        turnId: 't-open',
        stepId: 't-open:s1',
        messageId: 'm-open',
        text: '先检查离线设备，再扫描高优先级告警。',
      }),
      event(3, 'assistant/message', {
        turnId: 't-open',
        stepId: 't-open:s2',
        messageId: 'm-final',
        text: '本轮结论：全部正常。',
      }),
      event(4, 'turn/end', { turnId: 't-open', outcome: 'completed' }),
    );
    const story = buildStory(model.blocks, []);
    const opening = story.sections[0].steps.find((step) => step.id === 'opening:t-open');
    expect(opening?.title).toBe('本轮开场');
    expect(opening?.detail).toContain('先检查离线设备');
    expect(story.sections[0].conclusion).toBe('本轮结论：全部正常。');
  });

  it('does not duplicate the only assistant message as an opening plan', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't-single' }),
      event(2, 'assistant/message', {
        turnId: 't-single',
        stepId: 't-single:s1',
        messageId: 'm-only',
        text: '本轮结论：全部正常。',
      }),
      event(3, 'turn/end', { turnId: 't-single', outcome: 'completed' }),
    );
    const story = buildStory(model.blocks, []);
    expect(story.sections[0].steps.some((step) => step.id === 'opening:t-single')).toBe(false);
  });

  it('drops the pre-skill gate answer instead of turning it into a list_devices card', () => {
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't-gate' }),
      event(2, 'tool/result', {
        toolCallId: 'c-list',
        tool: 'list_devices',
        viewKey: 'device.list',
        result:
          '未执行 list_devices：本轮 Agenda 有 5 个技能待执行，先加载技能「设备巡检」（inspection）。加载后按正文执行步骤，完成后再调用 complete_skill。',
      }),
      event(3, 'tool/call', { toolCallId: 'c-skill', tool: 'get_skill', args: { skill_name: 'inspection' } }),
      event(4, 'skill/loaded', {
        name: 'inspection',
        skillId: 'inspection',
        title: '设备巡检',
        description: '检查设备',
      }),
      event(5, 'turn/end', { turnId: 't-gate', outcome: 'completed' }),
    );
    expect(
      model.blocks.some((block) => block.kind === 'tool' && block.name === 'list_devices'),
    ).toBe(false);
    const story = buildStory(model.blocks, []);
    expect(story.sections[0].steps.some((step) => step.tool === 'list_devices')).toBe(false);
  });

  it('turns a failed turn into business copy and one retry summary', () => {
    const quota =
      'CompletionError: ProviderError: LLM streaming request failed: HTTP 429: rate_limit_error: 已达到 Token Plan 用量上限';
    const model = timelineOf(
      event(1, 'turn/start', { turnId: 't-fail' }),
      event(2, 'assistant/attempt', {
        turnId: 't-fail',
        stepId: 't-fail:s1',
        attemptId: 'a1',
        attempt: 1,
        maxAttempts: 4,
        retryDelayMs: 1000,
        error: quota,
      }),
      event(3, 'assistant/attempt', {
        turnId: 't-fail',
        stepId: 't-fail:s1',
        attemptId: 'a2',
        attempt: 2,
        maxAttempts: 4,
        retryDelayMs: 2000,
        error: quota,
      }),
      event(4, 'turn/end', {
        turnId: 't-fail',
        outcome: 'failed',
        error: quota,
        modelCalls: 0,
        toolCalls: 0,
      }),
      event(5, 'session/end', { outcome: 'failed' }),
      event(6, 'turn/start', { turnId: 't-next' }),
      event(7, 'turn/end', { turnId: 't-next', outcome: 'completed' }),
    );

    const story = buildStory(model.blocks, []);
    const failed = story.sections[0];
    expect(failed.status).toBe('failed');
    expect(failed.retries).toBe(2);
    expect(failureCopy(quota).category).toBe('quota');
    expect(failed.steps.map((step) => step.title)).toContain('模型调用重试');
    const failure = failed.steps.find((step) => step.title === '本轮未完成');
    expect(failure?.detail).toContain('模型额度不足');
    expect(failure?.detail).toContain('已重试 2 次');
    expect(failed.steps.some((step) => step.title.includes('会话结束：failed'))).toBe(false);
  });

  it('exports shared labels for device cards', () => {
    expect(deviceTypeLabel('device')).toBe('设备');
    expect(deviceTypeLabel('space')).toBe('空间');
    expect(deviceHealthLabel('attention')).toBe('需要关注');
    expect(deviceHealthLabel(undefined)).toBe('');
  });
});

function brainEvent(overrides: Partial<BrainEvent>): BrainEvent {
  return {
    id: 'alarm:a1',
    source: 'alarm',
    alarmId: null,
    thingId: null,
    title: '告警',
    verdict: null,
    reason: '',
    suggestedAction: null,
    actionCategory: null,
    risk: null,
    runId: null,
    tickId: null,
    ticketId: null,
    status: 'resolved',
    triageMode: 'auto',
    createdAt: '2026-11-19T00:00:00Z',
    judgedAt: null,
    stateEnteredAt: null,
    resolvedAt: null,
    ...overrides,
  };
}

describe('achievements', () => {
  const now = new Date(2026, 10, 19, 12, 0, 0);

  it('buckets the last seven local days and counts outcomes', () => {
    const events = [
      brainEvent({ id: 'a', status: 'resolved', resolvedAt: '2026-11-19T02:00:00Z' }),
      brainEvent({ id: 'b', status: 'self_closed', resolvedAt: '2026-11-18T02:00:00Z' }),
      brainEvent({ id: 'c', status: 'patrol_ok', judgedAt: '2026-11-19T01:00:00Z' }),
      brainEvent({ id: 'd', status: 'escalated', stateEnteredAt: '2026-11-17T01:00:00Z' }),
      brainEvent({ id: 'e', status: 'dismissed', createdAt: '2026-10-01T00:00:00Z' }),
    ];

    const days = buildWeekBuckets(events, now);
    expect(days).toHaveLength(7);
    expect(days[6].key).toBe('2026-11-19');
    expect(days[6].closed).toBe(1);
    expect(days[6].patrol).toBe(1);
    expect(days[6].total).toBe(2);
  });

  it('buckets the current month by week segments', () => {
    const events = [
      brainEvent({ id: 'a', status: 'resolved', resolvedAt: '2026-11-03T02:00:00Z' }),
      brainEvent({ id: 'b', status: 'patrol_ok', judgedAt: '2026-11-12T02:00:00Z' }),
      brainEvent({ id: 'c', status: 'resolved', resolvedAt: '2026-11-19T02:00:00Z' }),
      brainEvent({ id: 'd', status: 'resolved', resolvedAt: '2026-10-31T02:00:00Z' }),
    ];
    const buckets = buildMonthBuckets(events, now);
    expect(buckets).toHaveLength(5);
    expect(buckets[0].label).toBe('1-7');
    expect(buckets[0].closed).toBe(1);
    expect(buckets[1].closed).toBe(0);
    expect(buckets[1].patrol).toBe(1);
    expect(buckets[2].closed).toBe(1);
    expect(buckets.reduce((sum, bucket) => sum + bucket.total, 0)).toBe(3);
  });

  it('separates this shift, today and the week without inventing savings', () => {
    const story = buildStory(
      timelineOf(
        event(1, 'turn/start', { turnId: 't1' }),
        event(2, 'tool/call', {
          toolCallId: 'c1',
          tool: 'read_device',
          args: { thingId: 'dev-1' },
        }),
        event(3, 'tool/result', {
          toolCallId: 'c1',
          tool: 'read_device',
          result: JSON.stringify(deviceResult),
          evidence,
        }),
      ).blocks,
      [],
    );

    const stats = computeAchievements({
      story,
      events: [
        brainEvent({ id: 'a', status: 'resolved', resolvedAt: '2026-11-19T02:00:00Z' }),
        brainEvent({ id: 'b', status: 'self_closed', resolvedAt: '2026-11-18T02:00:00Z' }),
        brainEvent({ id: 'c', status: 'patrol_ok', judgedAt: '2026-11-19T01:00:00Z' }),
        brainEvent({
          id: 'd',
          status: 'awaiting_approval',
          stateEnteredAt: '2026-11-19T03:00:00Z',
        }),
      ],
      summary: {
        digestedToday: 6,
        needsYou: 1,
        latencyP50Secs: null,
        feedbackRight: 0,
        feedbackWrong: 0,
      },
      storyAt: new Date(2026, 10, 19, 9, 0, 0).getTime(),
      now,
    });

    expect(stats.latest).toEqual({ devices: 1, inspected: 1, vision: 1, findings: 1, actions: 0 });
    expect(stats.today).toEqual({ closed: 1, patrol: 1, needsYou: 1, digested: 6, total: 3 });
    expect(stats.week.closed).toBe(2);
    expect(stats.week.patrol).toBe(1);
    expect(stats.week.needsYou).toBe(1);
    expect(stats.week.total).toBe(4);
    expect(stats.month.closed).toBe(2);
    expect(stats.month.patrol).toBe(1);
    expect(stats.month.total).toBe(4);
  });

  it('does not count a past shift as today', () => {
    const story = buildStory([], []);
    const stats = computeAchievements({
      story: {
        ...story,
        latestStats: { devices: 8, inspected: 5, vision: 3, findings: 2, actions: 1 },
      },
      events: [],
      summary: null,
      storyAt: new Date(2026, 10, 18, 9, 0, 0).getTime(),
      now,
    });
    expect(stats.latest.devices).toBe(0);
  });
});
