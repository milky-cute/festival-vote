-- =====================================================================
-- 축제 투표 앱 — Supabase 스키마 (테이블 · RLS · RPC 전부)
--
-- 사용법: Supabase 대시보드 → SQL Editor → 이 파일 전체를 붙여넣고 Run.
--         여러 번 실행해도 안전합니다(이미 있는 것은 그대로 두거나 갱신).
--
-- 실행 후 관리자 PIN 정하기 (SQL Editor에서 따로 한 줄 실행):
--     select set_admin_pin('여기에-8자-이상-PIN');
--   · 영문+숫자 섞어 8자 이상. 누구나 RPC를 호출할 수 있어 짧은 PIN은 추측당합니다.
--   · 이 줄은 저장하거나 이 파일에 적어 두지 마세요. 같은 명령으로 언제든 바꿀 수 있습니다.
--
-- 보안 구조:
--   · 브라우저(anon)는 polls/options를 읽기만 할 수 있습니다.
--   · votes/admin_settings는 anon이 읽지도 쓰지도 못합니다.
--   · 모든 쓰기는 아래 security definer 함수(RPC)로만 합니다.
--     학생 투표는 기기 ID를, 운영진 작업은 PIN을 받습니다.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- 테이블
-- ---------------------------------------------------------------------
create table if not exists public.polls (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (char_length(btrim(title)) between 1 and 60),
  is_open    boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.options (
  id         uuid primary key default gen_random_uuid(),
  poll_id    uuid not null references public.polls(id) on delete cascade,
  label      text not null check (char_length(btrim(label)) between 1 and 40),
  sort_order int,
  created_at timestamptz not null default now()
);
create index if not exists options_poll_id_idx on public.options(poll_id);

-- 이전 버전에서 만든 DB에 "순서" 칸을 추가합니다. 기존 투표·선택지·표는 그대로 둡니다.
alter table public.options add column if not exists sort_order int;
-- 순서가 비어 있는 선택지에만 추가한 순서대로 번호를 채웁니다(이미 있는 번호는 건드리지 않음).
with m as (
  select poll_id, coalesce(max(sort_order), 0) as mx from public.options group by poll_id
), n as (
  select id, poll_id, row_number() over (partition by poll_id order by created_at, id) as rn
  from public.options where sort_order is null
)
update public.options o set sort_order = m.mx + n.rn
from n join m using (poll_id)
where o.id = n.id;

create table if not exists public.votes (
  id         bigint generated always as identity primary key,
  poll_id    uuid not null references public.polls(id) on delete cascade,
  option_id  uuid not null references public.options(id) on delete cascade,
  device_id  uuid not null,
  created_at timestamptz not null default now(),
  unique (poll_id, device_id)
);
create index if not exists votes_option_id_idx on public.votes(option_id);

create table if not exists public.admin_settings (
  id       int primary key check (id = 1),
  pin_hash text not null
);

-- ---------------------------------------------------------------------
-- 권한 · RLS
-- ---------------------------------------------------------------------
alter table public.polls          enable row level security;
alter table public.options        enable row level security;
alter table public.votes          enable row level security;
alter table public.admin_settings enable row level security;

drop policy if exists "polls are readable" on public.polls;
create policy "polls are readable" on public.polls
  for select to anon, authenticated using (true);

drop policy if exists "options are readable" on public.options;
create policy "options are readable" on public.options
  for select to anon, authenticated using (true);

-- "Grant API access to new tables automatically"를 끈 프로젝트에서도 동작하도록 필요한 권한을 직접 줍니다.
grant usage on schema public to anon, authenticated;

-- 쓰기 권한을 아예 회수해서, 직접 쓰기를 시도하면 조용히 무시되지 않고 오류가 나게 합니다.
revoke insert, update, delete, truncate, references, trigger on public.polls, public.options
  from anon, authenticated;
grant select on public.polls, public.options to anon, authenticated;
revoke all on public.votes, public.admin_settings from anon, authenticated;

-- ---------------------------------------------------------------------
-- 내부 함수 (브라우저에서 호출 불가)
-- ---------------------------------------------------------------------
create or replace function public.set_admin_pin(p_pin text)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if p_pin is null or char_length(p_pin) < 8 then
    raise exception 'pin_too_short';
  end if;
  insert into admin_settings (id, pin_hash)
  values (1, crypt(p_pin, gen_salt('bf')))
  on conflict (id) do update set pin_hash = excluded.pin_hash;
end $$;

create or replace function public._require_pin(p_pin text)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
begin
  select pin_hash into v_hash from admin_settings where id = 1;
  if v_hash is null or p_pin is null or v_hash <> crypt(p_pin, v_hash) then
    raise exception 'invalid_pin';
  end if;
end $$;

revoke all on function public.set_admin_pin(text) from public, anon, authenticated;
revoke all on function public._require_pin(text)  from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 학생용 RPC
-- ---------------------------------------------------------------------
create or replace function public.submit_vote(p_poll_id uuid, p_option_id uuid, p_device_id uuid)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if p_device_id is null then
    raise exception 'invalid_device';
  end if;
  if not exists (select 1 from polls where id = p_poll_id and is_open) then
    raise exception 'poll_closed';
  end if;
  if not exists (select 1 from options where id = p_option_id and poll_id = p_poll_id) then
    raise exception 'invalid_option';
  end if;
  begin
    insert into votes (poll_id, option_id, device_id)
    values (p_poll_id, p_option_id, p_device_id);
  exception when unique_violation then
    raise exception 'already_voted';
  end;
end $$;

create or replace function public.my_voted_polls(p_device_id uuid)
returns setof uuid
language sql security definer stable
set search_path = public, extensions
as $$
  select poll_id from votes where device_id = p_device_id;
$$;

create or replace function public.get_results(p_poll_id uuid, p_device_id uuid)
returns table (option_id uuid, label text, votes bigint)
language plpgsql security definer stable
set search_path = public, extensions
as $$
begin
  if not exists (select 1 from public.votes v where v.poll_id = p_poll_id and v.device_id = p_device_id) then
    raise exception 'not_voted';
  end if;
  return query
    select o.id, o.label, count(v.id)
    from public.options o
    left join public.votes v on v.option_id = o.id
    where o.poll_id = p_poll_id
    group by o.id, o.label, o.sort_order, o.created_at
    order by o.sort_order nulls last, o.created_at;
end $$;

-- ---------------------------------------------------------------------
-- 운영진용 RPC (모두 PIN 필요)
-- ---------------------------------------------------------------------
create or replace function public.verify_admin_pin(p_pin text)
returns boolean
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  perform _require_pin(p_pin);
  return true;
exception when others then
  return false;
end $$;

create or replace function public.admin_create_poll(p_pin text, p_title text)
returns uuid
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_id uuid;
begin
  perform _require_pin(p_pin);
  insert into polls (title) values (btrim(p_title)) returning id into v_id;
  return v_id;
end $$;

create or replace function public.admin_update_poll_title(p_pin text, p_poll_id uuid, p_title text)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  perform _require_pin(p_pin);
  update polls set title = btrim(p_title) where id = p_poll_id;
end $$;

create or replace function public.admin_set_poll_open(p_pin text, p_poll_id uuid, p_is_open boolean)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  perform _require_pin(p_pin);
  update polls set is_open = coalesce(p_is_open, false) where id = p_poll_id;
end $$;

create or replace function public.admin_delete_poll(p_pin text, p_poll_id uuid)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  perform _require_pin(p_pin);
  delete from polls where id = p_poll_id;
end $$;

create or replace function public.admin_add_option(p_pin text, p_poll_id uuid, p_label text)
returns uuid
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_id uuid;
begin
  perform _require_pin(p_pin);
  insert into options (poll_id, label, sort_order)
  values (p_poll_id, btrim(p_label),
          (select coalesce(max(sort_order), 0) + 1 from options where poll_id = p_poll_id))
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.admin_update_option_label(p_pin text, p_option_id uuid, p_label text)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  perform _require_pin(p_pin);
  update options set label = btrim(p_label) where id = p_option_id;
end $$;

-- 선택지를 한 칸 위(-1) 또는 아래(+1)로 옮깁니다. 맨 끝이면 아무 일도 하지 않습니다.
create or replace function public.admin_move_option(p_pin text, p_option_id uuid, p_direction int)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_poll  uuid;
  v_pos   int;
  v_other uuid;
begin
  perform _require_pin(p_pin);
  if p_direction is null or p_direction not in (-1, 1) then return; end if;
  select poll_id into v_poll from options where id = p_option_id;
  if v_poll is null then return; end if;
  perform 1 from polls where id = v_poll for update; -- 동시에 옮길 때 번호가 꼬이지 않게
  -- 번호를 1..n으로 정리한 뒤 이웃과 맞바꿉니다.
  update options o set sort_order = r.rn
  from (select id, row_number() over (order by sort_order nulls last, created_at, id) as rn
        from options where poll_id = v_poll) r
  where o.id = r.id;
  select sort_order into v_pos from options where id = p_option_id;
  select id into v_other from options where poll_id = v_poll and sort_order = v_pos + p_direction;
  if v_other is null then return; end if;
  update options set sort_order = v_pos where id = v_other;
  update options set sort_order = v_pos + p_direction where id = p_option_id;
end $$;

create or replace function public.admin_delete_option(p_pin text, p_option_id uuid)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  perform _require_pin(p_pin);
  delete from options where id = p_option_id;
end $$;

create or replace function public.admin_reset_votes(p_pin text, p_poll_id uuid)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  perform _require_pin(p_pin);
  delete from votes where poll_id = p_poll_id;
end $$;

create or replace function public.admin_poll_totals(p_pin text)
returns table (poll_id uuid, total bigint)
language plpgsql security definer stable
set search_path = public, extensions
as $$
begin
  perform _require_pin(p_pin);
  return query
    select p.id, count(v.id)
    from public.polls p
    left join public.votes v on v.poll_id = p.id
    group by p.id;
end $$;

-- ---------------------------------------------------------------------
-- 실행 권한: 공개 RPC만 브라우저(anon)에 허용
-- ---------------------------------------------------------------------
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.submit_vote(uuid, uuid, uuid)',
    'public.my_voted_polls(uuid)',
    'public.get_results(uuid, uuid)',
    'public.verify_admin_pin(text)',
    'public.admin_create_poll(text, text)',
    'public.admin_update_poll_title(text, uuid, text)',
    'public.admin_set_poll_open(text, uuid, boolean)',
    'public.admin_delete_poll(text, uuid)',
    'public.admin_add_option(text, uuid, text)',
    'public.admin_delete_option(text, uuid)',
    'public.admin_update_option_label(text, uuid, text)',
    'public.admin_move_option(text, uuid, int)',
    'public.admin_reset_votes(text, uuid)',
    'public.admin_poll_totals(text)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end $$;
