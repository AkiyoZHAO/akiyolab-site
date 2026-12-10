import { requireOwner } from './auth.js';
import { db } from './supabase.js';

const table = 'aki_log_events';
const registry = 'aki_log_event_types';
const pageSize = 500;
export const eventColumns = [
  'id', 'request_id', 'schema_version', 'registry_version', 'event_type',
  'event_at', 'recorded_at', 'source', 'loop_id', 'subject', 'budget_min', 'note',
];

export async function queryAkiLogRegistry() {
  await requireOwner();
  const { data, error } = await db.from(registry)
    .select('registry_version, event_type, label, definition, position, subject_mode, accepts_budget, active')
    .order('registry_version', { ascending: false }).order('position');
  if (error) throw error;
  if (!data.length) throw new Error('事件类型尚未配置');
  return data;
}

export async function queryAkiLogEvents() {
  await requireOwner();
  const events = [];
  let before;
  while (true) {
    let query = db.from(table).select(eventColumns.join(',')).order('id', { ascending: false }).limit(pageSize);
    if (before !== undefined) query = query.lt('id', before);
    const { data, error } = await query;
    if (error) throw error;
    events.push(...data);
    if (data.length < pageSize) return events;
    before = data.at(-1).id;
  }
}

export async function appendAkiLogEvent(event) {
  await requireOwner();
  const columns = eventColumns.join(',');
  const { data, error } = await db.from(table).insert(event).select(columns).single();
  if (!error) return data;

  // 如果已写入但响应丢失，即使随后更新了 registry，也能确认原请求。
  if (error.code !== '23505' && error.code !== '23514') throw error;
  const existing = await db.from(table).select(columns).eq('request_id', event.request_id).maybeSingle();
  if (existing.error) throw existing.error;
  if (!existing.data) throw error;
  return existing.data;
}
