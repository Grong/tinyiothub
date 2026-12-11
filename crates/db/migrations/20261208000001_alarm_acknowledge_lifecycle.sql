-- 告警确认后的生命周期：认领人、处理时限、超时升级标记，
-- 以及非用户 actor（AI / API Key）的确认人身份。
-- 与工单认领语义对齐（tickets.assignee_id / claimed_at）：人工确认即认领。
ALTER TABLE thing_alarms ADD COLUMN assignee_id TEXT;
ALTER TABLE thing_alarms ADD COLUMN ack_deadline_at TEXT;
ALTER TABLE thing_alarms ADD COLUMN escalated_at TEXT;
-- acknowledged_by 仍只存 users(id)（外键约束不变）；非用户 actor 记在这里。
ALTER TABLE thing_alarms ADD COLUMN acknowledged_actor TEXT;
