-- 私有事件流水。事件类型按版本发布，旧定义保留供导出和解释历史。
begin;

create table if not exists public.aki_log_event_types (
  registry_version integer not null check (registry_version > 0),
  event_type text not null check (event_type ~ '^[a-z]+([._][a-z]+)*$'),
  label text not null,
  definition text not null,
  position integer not null,
  subject_mode text not null check (subject_mode in ('hidden', 'optional', 'required')),
  accepts_budget boolean not null default false,
  active boolean not null default true,
  primary key (registry_version, event_type)
);

insert into public.aki_log_event_types
  (registry_version, event_type, label, definition, position, subject_mode, accepts_budget)
values
  (1, 'loop.start', '开始一轮', '开始 Dispatch，建立新的 Work Loop。', 10, 'optional', false),
  (1, 'focus.start', '开始专注', '开始执行选定的前台目标。预算是计划分钟数。', 20, 'optional', true),
  (1, 'focus.extend', '延长专注', '决定延长当前 Focus。预算是计划追加的分钟数。', 30, 'hidden', true),
  (1, 'focus.end', '结束专注', '结束当前 Focus，起止跨度可包含中断。', 40, 'hidden', false),
  (1, 'interrupt', '发生中断', '记录当前活动被打断。', 50, 'optional', false),
  (1, 'loop.review', '完成复盘', '完成当前 Work Loop 的体验与发现回顾。', 60, 'hidden', false),
  (1, 'observation', '观察', '记录值得回看的现象。可独立于 Work Loop。', 70, 'required', false),
  (1, 'idea', '想法', '记录一个想法。可独立于 Work Loop。', 80, 'required', false)
on conflict (registry_version, event_type) do nothing;

create table if not exists public.aki_log_events (
  id bigint generated always as identity primary key,
  request_id uuid not null unique,
  schema_version integer not null default 1,
  registry_version integer not null,
  event_type text not null,
  event_at timestamptz check (event_at is null or isfinite(event_at)),
  recorded_at timestamptz not null default now(),
  source text not null check (source in ('manual', 'backfill')),
  loop_id uuid references public.aki_log_events (request_id),
  subject text check (subject is null or (char_length(subject) between 1 and 160 and btrim(subject) <> '')),
  budget_min integer check (budget_min > 0),
  note text check (note is null or char_length(note) between 1 and 2000),
  foreign key (registry_version, event_type)
    references public.aki_log_event_types (registry_version, event_type),
  check (source = 'backfill' or event_at is not null),
  check (
    (event_type = 'loop.start' and loop_id is not distinct from request_id)
    or (event_type <> 'loop.start' and loop_id is distinct from request_id)
  )
);

alter table public.aki_log_event_types enable row level security;
alter table public.aki_log_events enable row level security;
revoke all on public.aki_log_event_types, public.aki_log_events from public, anon, authenticated;
grant select on public.aki_log_event_types, public.aki_log_events to authenticated;
grant insert (request_id, registry_version, event_type, event_at, source, loop_id, subject, budget_min, note)
  on public.aki_log_events to authenticated;

drop policy if exists aki_log_types_owner_read on public.aki_log_event_types;
create policy aki_log_types_owner_read on public.aki_log_event_types
  for select to authenticated
  using ((select auth.jwt() -> 'app_metadata' ->> 'role') = 'owner');

drop policy if exists aki_log_events_owner_read on public.aki_log_events;
create policy aki_log_events_owner_read on public.aki_log_events
  for select to authenticated
  using ((select auth.jwt() -> 'app_metadata' ->> 'role') = 'owner');

drop policy if exists aki_log_events_owner_append on public.aki_log_events;
create policy aki_log_events_owner_append on public.aki_log_events
  for insert to authenticated
  with check ((select auth.jwt() -> 'app_metadata' ->> 'role') = 'owner');

create or replace function public.check_aki_log_event()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  definition public.aki_log_event_types%rowtype;
begin
  if current_user = 'authenticated'
    and (auth.jwt() -> 'app_metadata' ->> 'role') is distinct from 'owner' then
    raise exception 'owner required' using errcode = '42501';
  end if;

  select * into definition from public.aki_log_event_types
    where registry_version = new.registry_version and event_type = new.event_type;
  if not found or (current_user = 'authenticated' and (
    not definition.active
    or new.registry_version <> (select max(registry_version) from public.aki_log_event_types)
  )) then
    raise exception 'invalid aki-log event type or registry version' using errcode = '23514';
  end if;

  if (definition.subject_mode = 'required' and new.subject is null)
    or (definition.subject_mode = 'hidden' and new.subject is not null)
    or (not definition.accepts_budget and new.budget_min is not null) then
    raise exception 'fields do not match aki-log event type' using errcode = '23514';
  end if;

  if new.event_type <> 'loop.start' and new.loop_id is not null and not exists (
    select 1 from public.aki_log_events where request_id = new.loop_id and event_type = 'loop.start'
  ) then
    raise exception 'loop_id must point to a Work Loop start' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.check_aki_log_event() from public, anon, authenticated;
drop trigger if exists check_aki_log_event on public.aki_log_events;
create trigger check_aki_log_event before insert on public.aki_log_events
  for each row execute function public.check_aki_log_event();

commit;
