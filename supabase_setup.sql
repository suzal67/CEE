-- CEE Mock Test Portal – Supabase Auth & Anti-Spam Schema
-- Applied to project: CEE SETUP (ujileucyzwrpwmjxunkr)

-- 1. User profiles (auto-created on every new verified Google sign-in)
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null unique,
  name text not null default '',
  phone text default '',
  district text default '',
  target text default 'Not decided',
  year text default '',
  plan text,
  free_attempts_used integer not null default 0 check (free_attempts_used >= 0 and free_attempts_used <= 3),
  sets_remaining integer not null default 0 check (sets_remaining >= 0),
  sets_total integer not null default 0 check (sets_total >= 0),
  marks text[] not null default '{}',
  streak_last text default '',
  streak_count integer not null default 0,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

revoke all on public.profiles from anon;
revoke insert, delete, truncate, update on public.profiles from authenticated;
grant select on public.profiles to authenticated;
grant update (name, phone, district, target, year, marks, streak_last, streak_count)
  on public.profiles to authenticated;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles
  for select
  to authenticated
  using ((select auth.uid()) = id);

drop policy if exists "profiles_update_safe" on public.profiles;
create policy "profiles_update_safe" on public.profiles
  for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- Auto-create profile row when a student signs in with Google
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, name)
  values (
    new.id,
    lower(new.email),
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', split_part(new.email, '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 2. Test attempts history (read-only from client; written only by server RPC)
create table if not exists public.attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  test_id text not null,
  test_name text not null,
  score numeric(6,2) not null,
  max_score integer not null,
  right_count integer not null,
  wrong_count integer not null,
  skipped_count integer not null,
  answers integer[] not null,
  source text not null check (source in ('free', 'set')),
  free_left integer not null,
  sets_left integer not null,
  auto_submitted boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists attempts_user_id_idx on public.attempts (user_id);

alter table public.attempts enable row level security;

revoke all on public.attempts from anon;
revoke insert, update, delete, truncate on public.attempts from authenticated;
grant select on public.attempts to authenticated;

drop policy if exists "attempts_select_own" on public.attempts;
create policy "attempts_select_own" on public.attempts
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- 3. Server-side atomic test submission (prevents localStorage / DevTools spoofing)
create or replace function public.submit_test_attempt(
  p_test_id text,
  p_test_name text,
  p_score numeric,
  p_max integer,
  p_right integer,
  p_wrong integer,
  p_skipped integer,
  p_answers integer[],
  p_auto boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_prof public.profiles%rowtype;
  v_source text;
  v_free_left integer;
  v_sets_left integer;
  v_attempt_id bigint;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select * into v_prof from public.profiles where id = v_uid for update;
  if not found then
    raise exception 'Profile not found';
  end if;

  if v_prof.free_attempts_used < 3 then
    update public.profiles
      set free_attempts_used = free_attempts_used + 1
      where id = v_uid
      returning 3 - free_attempts_used, sets_remaining
      into v_free_left, v_sets_left;
    v_source := 'free';
  elsif v_prof.sets_remaining > 0 then
    update public.profiles
      set sets_remaining = sets_remaining - 1
      where id = v_uid
      returning 3 - free_attempts_used, sets_remaining
      into v_free_left, v_sets_left;
    v_source := 'set';
  else
    raise exception 'No free attempts or paid sets remaining';
  end if;

  insert into public.attempts (
    user_id, test_id, test_name, score, max_score,
    right_count, wrong_count, skipped_count, answers,
    source, free_left, sets_left, auto_submitted
  ) values (
    v_uid, p_test_id, p_test_name, p_score, p_max,
    p_right, p_wrong, p_skipped, p_answers,
    v_source, v_free_left, v_sets_left, p_auto
  ) returning id into v_attempt_id;

  return jsonb_build_object(
    'id', v_attempt_id,
    'source', v_source,
    'free_left', v_free_left,
    'sets_left', v_sets_left
  );
end;
$$;

revoke execute on function public.submit_test_attempt(text, text, numeric, integer, integer, integer, integer, integer[], boolean) from public, anon;
grant execute on function public.submit_test_attempt(text, text, numeric, integer, integer, integer, integer, integer[], boolean) to authenticated;
