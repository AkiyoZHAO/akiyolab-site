import { isOwner, onAuthChange } from '../../core/auth.js';
import { appendAkiLogEvent, eventColumns, queryAkiLogEvents, queryAkiLogRegistry } from '../../core/aki-log.js';

const $ = id => document.getElementById(id);
const form = $('entry');
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const pageLength = 20;
let events = [];
let definitions = [];
let visibleCount = pageLength;
let ownerId;
let sessionVersion = 0;
let pending;

const loginUrl = new URL('../../auth/', location.href);
loginUrl.searchParams.set('next', location.href);
$('login').href = loginUrl.href;

function setStatus(message, error = false) {
  $('status').textContent = message;
  $('status').toggleAttribute('data-error', error);
}

function syncFields() {
  const type = definitions.find(item => item.event_type === $('type').value);
  const subjectMode = type?.subject_mode ?? 'hidden';
  $('subjectField').hidden = subjectMode === 'hidden';
  $('subject').disabled = subjectMode === 'hidden';
  $('subject').required = subjectMode === 'required';
  $('budgetField').hidden = $('budget').disabled = !type?.accepts_budget;
  $('budgetLabel').textContent = type?.event_type === 'focus.extend'
    ? '计划追加（分钟）' : '计划预算（分钟）';
  $('eventTimeField').hidden = $('timeMode').value !== 'earlier';
  $('eventTime').disabled = $('eventTimeField').hidden;
  $('eventTime').required = !$('eventTimeField').hidden;
  $('loopField').hidden = type?.event_type === 'loop.start';
}

function renderLoops() {
  const loops = events.filter(event => event.event_type === 'loop.start');
  const reviewed = new Set(events.filter(event => event.event_type === 'loop.review').map(event => event.loop_id));
  const now = new Date();
  const active = loops.filter(loop => {
    if (!loop.event_at || reviewed.has(loop.loop_id)) return false;
    const start = new Date(loop.event_at);
    return start <= now && start.toDateString() === now.toDateString();
  });
  const options = loops.map(loop => {
    const label = [loop.subject, loop.event_at ? dateTime.format(new Date(loop.event_at)) : '时间未知']
      .filter(Boolean).join(' · ');
    return new Option(label, loop.loop_id);
  });
  $('loop').replaceChildren(new Option('不关联', ''), ...options);
  if ($('timeMode').value === 'now' && active.length === 1) $('loop').value = active[0].loop_id;
}

function resetForm() {
  form.reset();
  renderLoops();
  syncFields();
}

function renderRecords() {
  const rows = events.slice(0, visibleCount).map(event => {
    const type = definitions.find(item => item.registry_version === event.registry_version && item.event_type === event.event_type);
    const title = document.createElement('p');
    title.textContent = [type?.label ?? event.event_type, event.subject, event.budget_min === null ? '' : `${event.budget_min} 分钟`]
      .filter(Boolean).join(' · ');
    const details = document.createElement('p');
    details.className = 'muted';
    const occurred = event.event_at ? dateTime.format(new Date(event.event_at)) : '未知';
    const recorded = dateTime.format(new Date(event.recorded_at));
    details.textContent = `发生 ${occurred} · 记录 ${recorded}${event.source === 'backfill' ? ' · 补录' : ''}`;
    const row = document.createElement('li');
    row.append(title, details);
    if (event.note) {
      const note = document.createElement('p');
      note.className = 'note';
      note.textContent = event.note;
      row.append(note);
    }
    return row;
  });
  $('records').replaceChildren(...rows);
  $('records').hidden = rows.length === 0;
  $('more').hidden = events.length <= visibleCount;
  $('historyStatus').textContent = events.length ? `${events.length} 条记录` : '暂无记录';
  $('csv').disabled = $('jsonl').disabled = !events.length;
}

async function load(version) {
  $('fields').disabled = true;
  $('reload').hidden = true;
  setStatus('正在加载…');
  try {
    const [registry, records] = await Promise.all([queryAkiLogRegistry(), queryAkiLogEvents()]);
    if (version !== sessionVersion) return;
    definitions = registry;
    events = records;
    const current = registry[0].registry_version;
    const options = registry.filter(item => item.registry_version === current && item.active)
      .map(item => new Option(item.label, item.event_type));
    $('type').replaceChildren(new Option('选择类型', ''), ...options);
    resetForm();
    renderRecords();
    $('fields').disabled = false;
    setStatus('');
  } catch {
    if (version !== sessionVersion) return;
    setStatus('加载失败，请重试。', true);
    $('reload').hidden = false;
  }
}

function renderSession(session) {
  const nextOwner = isOwner(session) ? session.user.id : null;
  if (nextOwner === ownerId) return;
  ownerId = nextOwner;
  const version = ++sessionVersion;
  events = [];
  definitions = [];
  pending = undefined;
  visibleCount = pageLength;
  $('type').replaceChildren();
  resetForm();
  renderRecords();
  setStatus('');
  $('gate').hidden = Boolean(ownerId);
  $('gateStatus').textContent = session ? '此页面需要 Owner 权限。' : '登录后即可记录和查看事件。';
  $('login').hidden = false;
  $('capture').hidden = !ownerId;
  if (ownerId) void load(version);
}

function readDraft() {
  const type = definitions.find(item => item.event_type === $('type').value);
  const mode = $('timeMode').value;
  let time = null;
  if (mode === 'earlier') {
    const date = new Date($('eventTime').value);
    if (!Number.isFinite(date.getTime()) || date.getTime() > Date.now()) {
      throw new Error('请选择已经发生的日期和时间。');
    }
    time = date.toISOString();
  }
  const subject = $('subjectField').hidden ? null : $('subject').value.trim() || null;
  if (type.subject_mode === 'required' && !subject) throw new Error('请填写主题。');
  return {
    event_type: type.event_type,
    registry_version: type.registry_version,
    event_at: time,
    source: mode === 'now' ? 'manual' : 'backfill',
    loop_id: $('loopField').hidden ? null : $('loop').value || null,
    subject,
    budget_min: $('budgetField').hidden || !$('budget').value ? null : $('budget').valueAsNumber,
    note: $('note').value.trim() || null,
  };
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!ownerId || $('fields').disabled) return;

  let draft;
  try {
    draft = readDraft();
  } catch (error) {
    setStatus(error.message, true);
    return;
  }
  const version = sessionVersion;
  const key = JSON.stringify(draft);
  if (pending?.key !== key) {
    const requestId = crypto.randomUUID();
    pending = {
      key,
      event: {
        ...draft,
        request_id: requestId,
        event_at: draft.source === 'manual' ? new Date().toISOString() : draft.event_at,
        loop_id: draft.event_type === 'loop.start' ? requestId : draft.loop_id,
      },
    };
  }

  $('fields').disabled = true;
  setStatus('正在保存…');
  try {
    const saved = await appendAkiLogEvent(pending.event);
    if (version !== sessionVersion) return;
    events = [saved, ...events.filter(item => item.id !== saved.id)];
    pending = undefined;
    resetForm();
    renderRecords();
    setStatus('已保存。');
  } catch (error) {
    if (version !== sessionVersion) return;
    if (error.code === '23514') $('reload').hidden = false;
    setStatus('保存未确认。保留原输入重试可避免重复。', true);
  } finally {
    if (version === sessionVersion) $('fields').disabled = false;
  }
});

// CSV 供电子表格打开。JSONL 保留原始文本（含以公式字符开头的字段）。
function csvCell(value) {
  let text = String(value ?? '');
  if (typeof value === 'string' && /^[\s\p{Cf}]*[=+@-]/u.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

async function exportEvents(format) {
  const version = sessionVersion;
  $('csv').disabled = $('jsonl').disabled = true;
  try {
    const rows = await queryAkiLogEvents();
    if (version !== sessionVersion) return;
    const text = format === 'csv'
      ? [eventColumns.join(','), ...rows.map(row => eventColumns.map(column => csvCell(row[column])).join(','))].join('\r\n') + '\r\n'
      : rows.map(row => JSON.stringify(row)).join('\n') + '\n';
    const blob = new Blob(format === 'csv' ? ['\uFEFF', text] : [text], {
      type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/x-ndjson',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `aki-log-${new Date().toISOString().slice(0, 10)}.${format}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    if (version === sessionVersion) $('historyStatus').textContent = '导出失败，请重试。';
  } finally {
    if (version === sessionVersion) $('csv').disabled = $('jsonl').disabled = !events.length;
  }
}

$('type').addEventListener('change', syncFields);
$('timeMode').addEventListener('change', () => {
  renderLoops();
  syncFields();
});
$('reload').addEventListener('click', () => void load(sessionVersion));
$('more').addEventListener('click', () => {
  visibleCount += pageLength;
  renderRecords();
});
$('csv').addEventListener('click', () => void exportEvents('csv'));
$('jsonl').addEventListener('click', () => void exportEvents('jsonl'));
onAuthChange(session => setTimeout(() => renderSession(session), 0));
