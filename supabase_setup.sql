-- CEE Mock Test Portal – Idempotent Schema, RLS & RPC Migration
-- Project: CEE SETUP (ujileucyzwrpwmjxunkr)
-- Ownership & RLS anchored strictly to auth.uid(); email is admin lookup only.

-- ============================================================
-- 1. TABLES (idempotent)
-- ============================================================

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null unique,
  name text not null default '',
  phone text default '',
  district text default '',
  target text default 'Not decided',
  year text default '',
  plan text,
  free_attempts_used integer not null default 0 check (free_attempts_used >= 0 and free_attempts_used <= 5),
  sets_remaining integer not null default 0 check (sets_remaining >= 0),
  sets_total integer not null default 0 check (sets_total >= 0),
  marks text[] not null default '{}',
  streak_last text default '',
  streak_count integer not null default 0,
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.profiles add column if not exists is_admin boolean not null default false;

create table if not exists public.subscriptions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan text not null default 'trial' check (plan in ('trial', 'pkg1', 'pkg2', 'pkg3')),
  status text not null default 'trial' check (status in ('trial', 'active', 'expired', 'revoked')),
  trial_attempts_used integer not null default 0 check (trial_attempts_used >= 0 and trial_attempts_used <= 5),
  starts_at timestamptz,
  expires_at timestamptz,
  payment_ref text,
  sets_remaining integer not null default 0 check (sets_remaining >= 0),
  sets_total integer not null default 0 check (sets_total >= 0),
  updated_at timestamptz not null default now()
);

alter table public.subscriptions add column if not exists sets_remaining integer not null default 0;
alter table public.subscriptions add column if not exists sets_total integer not null default 0;
alter table public.subscriptions add column if not exists last_free_at timestamptz;

-- 5 free tests, then 1 every 24 hours.
alter table public.subscriptions drop constraint if exists subscriptions_trial_attempts_used_check;
alter table public.subscriptions add constraint subscriptions_trial_attempts_used_check
  check (trial_attempts_used >= 0 and trial_attempts_used <= 5);
alter table public.profiles drop constraint if exists profiles_free_attempts_used_check;
alter table public.profiles add constraint profiles_free_attempts_used_check
  check (free_attempts_used >= 0 and free_attempts_used <= 5);

create table if not exists public.payment_ledger (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users (id) on delete set null,
  claimed_email text not null,
  package_code text not null check (package_code in ('pkg1', 'pkg2', 'pkg3')),
  sets_granted integer not null default 0 check (sets_granted >= 0),
  amount numeric(10,2) not null check (amount >= 0),
  ref_note text default '',
  status text not null default 'verified' check (status in ('pending', 'verified', 'rejected', 'revoked')),
  created_at timestamptz not null default now()
);

alter table public.payment_ledger add column if not exists sets_granted integer not null default 0;

create index if not exists payment_ledger_user_id_idx on public.payment_ledger (user_id);

create table if not exists public.test_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  test_id text not null,
  score numeric(6,2) not null,
  max_score numeric(6,2) not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  client_submission_id text
);

alter table public.test_attempts add column if not exists client_submission_id text;
create unique index if not exists test_attempts_user_client_sub_uidx
  on public.test_attempts (user_id, client_submission_id)
  where client_submission_id is not null;
create index if not exists test_attempts_user_id_idx on public.test_attempts (user_id);

create table if not exists public.question_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  attempt_id bigint references public.test_attempts (id) on delete cascade,
  question_id text not null,
  selected_option integer,
  is_correct boolean not null,
  created_at timestamptz not null default now()
);

alter table public.question_attempts add column if not exists attempt_id bigint references public.test_attempts (id) on delete cascade;
create index if not exists question_attempts_user_id_idx on public.question_attempts (user_id);

create table if not exists public.saved_questions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  question_id text not null,
  note text default '',
  created_at timestamptz not null default now(),
  unique (user_id, question_id)
);

create index if not exists saved_questions_user_id_idx on public.saved_questions (user_id);

create table if not exists public.mcq_questions (
  id text primary key,
  set_code text not null,
  prompt text not null,
  options jsonb not null,
  subject text not null,
  sort_order integer not null default 0
);

create index if not exists mcq_questions_set_code_idx on public.mcq_questions (set_code, sort_order);

create table if not exists public.mcq_answers (
  question_id text primary key references public.mcq_questions (id) on delete cascade,
  correct_option integer not null,
  explanation text not null default ''
);

create table if not exists public.user_tracked_items (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  client_event_id text not null,
  form_id text not null,
  source_type text not null check (source_type in ('test_attempt','practice','form_submission','error_tag','bookmark','streak','item','function_output')),
  status text not null check (status in ('draft','pending','completed','answered','saved','verified','archived','deleted')),
  metric_value numeric(12,2) not null default 0 check (
    (source_type = 'test_attempt' and metric_value between 0 and 500) or
    (source_type = 'practice' and metric_value between 0 and 20) or
    (source_type in ('bookmark','error_tag','streak') and metric_value between 0 and 1) or
    (source_type in ('form_submission','item','function_output') and metric_value between 0 and 10)
  ),
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, client_event_id)
);

create index if not exists user_tracked_items_user_id_idx on public.user_tracked_items (user_id);
create index if not exists user_tracked_items_user_source_idx on public.user_tracked_items (user_id, source_type, status);

-- ============================================================
-- 2. AUTH TRIGGER (creates profile + trial subscription)
-- ============================================================

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, name, plan)
  values (
    new.id,
    coalesce(lower(new.email), new.id::text || '@unknown.local'),
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', split_part(coalesce(new.email, 'student'), '@', 1)),
    'trial'
  )
  on conflict (id) do nothing;

  insert into public.subscriptions (user_id, plan, status, trial_attempts_used)
  values (new.id, 'trial', 'trial', 0)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill missing profiles first, then missing trial entitlements.
insert into public.profiles (id, email, name, plan)
select u.id,
       coalesce(lower(u.email), u.id::text || '@unknown.local'),
       coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', split_part(coalesce(u.email, 'student'), '@', 1)),
       'trial'
from auth.users u
left join public.profiles p on p.id = u.id
where p.id is null
on conflict do nothing;

insert into public.subscriptions (user_id, plan, status, trial_attempts_used)
select u.id, 'trial', 'trial', least(5, greatest(0, coalesce(p.free_attempts_used, 0)))
from auth.users u
left join public.profiles p on p.id = u.id
left join public.subscriptions s on s.user_id = u.id
where s.user_id is null
on conflict (user_id) do nothing;

-- Initialize finite package balances once for legacy active subscriptions.
update public.subscriptions s
set sets_remaining = p.sets_remaining,
    sets_total = p.sets_total
from public.profiles p
where p.id = s.user_id
  and s.sets_total = 0
  and p.sets_total > 0;

with legacy_paid as (
  select s.user_id,
         case s.plan when 'pkg1' then 90 when 'pkg2' then 180 when 'pkg3' then 360 end as package_sets,
         count(ta.id) filter (
           where ta.payload->>'source' = 'paid'
             and ta.created_at >= coalesce(s.starts_at, '-infinity'::timestamptz)
         )::integer as paid_attempts
  from public.subscriptions s
  join public.profiles p on p.id = s.user_id
  left join public.test_attempts ta on ta.user_id = s.user_id
  where s.status = 'active'
    and (s.expires_at is null or s.expires_at > now())
    and s.plan in ('pkg1', 'pkg2', 'pkg3')
    and s.sets_total = 0
    and p.sets_total = 0
  group by s.user_id, s.plan
)
update public.subscriptions s
set sets_total = legacy_paid.package_sets,
    sets_remaining = greatest(0, legacy_paid.package_sets - legacy_paid.paid_attempts)
from legacy_paid
where s.user_id = legacy_paid.user_id;

update public.profiles p
set plan = s.plan,
    sets_remaining = s.sets_remaining,
    sets_total = s.sets_total
from public.subscriptions s
where p.id = s.user_id
  and s.sets_total > 0;

-- Surface existing active entitlements in the ledger without inventing a historical amount.
insert into public.payment_ledger
  (user_id, claimed_email, package_code, sets_granted, amount, ref_note, status)
select s.user_id, p.email, s.plan,
       case s.plan when 'pkg1' then 90 when 'pkg2' then 180 when 'pkg3' then 360 end,
       0, 'Existing active package; historical payment amount unknown', 'verified'
from public.subscriptions s
join public.profiles p on p.id = s.user_id
where s.status = 'active'
  and (s.expires_at is null or s.expires_at > now())
  and s.plan in ('pkg1', 'pkg2', 'pkg3')
  and not exists (
    select 1 from public.payment_ledger l
    where l.user_id = s.user_id and l.package_code = s.plan and l.status = 'verified'
  );

-- ============================================================
-- 3. ENTITLEMENT HELPERS (anchored to auth.uid())
-- ============================================================

create or replace function public.has_active_subscription(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_uid = (select auth.uid())
    and exists (
      select 1 from public.subscriptions s
      where s.user_id = p_uid
        and s.status = 'active'
        and (s.expires_at is null or s.expires_at > now())
    );
$$;

create or replace function public.can_use_trial(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_uid = (select auth.uid())
    and exists (
      select 1 from public.subscriptions s
      where s.user_id = p_uid
        and s.status = 'trial'
        and (s.trial_attempts_used < 5 or s.last_free_at is null or s.last_free_at <= now() - interval '24 hours')
    );
$$;

revoke execute on function public.has_active_subscription(uuid) from public, anon;
grant execute on function public.has_active_subscription(uuid) to authenticated;

revoke execute on function public.can_use_trial(uuid) from public, anon;
grant execute on function public.can_use_trial(uuid) to authenticated;

-- ============================================================
-- 4. ROW LEVEL SECURITY & LEAST-PRIVILEGE GRANTS
-- ============================================================

-- profiles
alter table public.profiles enable row level security;
revoke all on public.profiles from anon;
revoke insert, delete, truncate, update on public.profiles from authenticated;
grant select on public.profiles to authenticated;
grant insert (id, email, name, phone, district, target, year, streak_last, streak_count)
  on public.profiles to authenticated;
grant update (name, phone, district, target, year, marks, streak_last, streak_count)
  on public.profiles to authenticated;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert to authenticated
  with check ((select auth.uid()) = id);

drop policy if exists "profiles_update_safe" on public.profiles;
create policy "profiles_update_safe" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- subscriptions: users can ONLY SELECT their own row
alter table public.subscriptions enable row level security;
revoke all on public.subscriptions from anon;
revoke insert, update, delete, truncate on public.subscriptions from authenticated;
grant select on public.subscriptions to authenticated;

drop policy if exists "subscriptions_select_own" on public.subscriptions;
create policy "subscriptions_select_own" on public.subscriptions
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- user_tracked_items: each user's paid tracking data is isolated by auth.uid().
alter table public.user_tracked_items enable row level security;
revoke all on public.user_tracked_items from anon;
revoke delete, truncate on public.user_tracked_items from authenticated;
grant select, insert, update on public.user_tracked_items to authenticated;
grant usage, select on sequence public.user_tracked_items_id_seq to authenticated;

drop policy if exists "user_tracked_items_select_own" on public.user_tracked_items;
create policy "user_tracked_items_select_own" on public.user_tracked_items
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "user_tracked_items_insert_paid" on public.user_tracked_items;
create policy "user_tracked_items_insert_paid" on public.user_tracked_items
  for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and public.has_active_subscription((select auth.uid()))
  );

drop policy if exists "user_tracked_items_update_paid" on public.user_tracked_items;
create policy "user_tracked_items_update_paid" on public.user_tracked_items
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and public.has_active_subscription((select auth.uid()))
  );

drop policy if exists "user_tracked_items_delete_own" on public.user_tracked_items;

-- payment_ledger: NO client INSERT/UPDATE/DELETE
alter table public.payment_ledger enable row level security;
revoke all on public.payment_ledger from anon;
revoke insert, update, delete, truncate on public.payment_ledger from authenticated;
grant select on public.payment_ledger to authenticated;

drop policy if exists "payment_ledger_select_own_or_admin" on public.payment_ledger;
create policy "payment_ledger_select_own_or_admin" on public.payment_ledger
  for select to authenticated
  using (
    (select auth.uid()) = user_id
    or exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.is_admin = true)
  );

-- test_attempts: own rows; INSERT/UPDATE require active sub or remaining trial
alter table public.test_attempts enable row level security;
revoke all on public.test_attempts from anon;
grant select, insert, update, delete on public.test_attempts to authenticated;

drop policy if exists "test_attempts_select_own" on public.test_attempts;
create policy "test_attempts_select_own" on public.test_attempts
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "test_attempts_insert_gated" on public.test_attempts;
create policy "test_attempts_insert_gated" on public.test_attempts
  for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and (
      public.has_active_subscription((select auth.uid()))
      or public.can_use_trial((select auth.uid()))
    )
  );

drop policy if exists "test_attempts_update_gated" on public.test_attempts;
create policy "test_attempts_update_gated" on public.test_attempts
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and (
      public.has_active_subscription((select auth.uid()))
      or public.can_use_trial((select auth.uid()))
    )
  );

drop policy if exists "test_attempts_delete_own" on public.test_attempts;
create policy "test_attempts_delete_own" on public.test_attempts
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- question_attempts: own rows; INSERT/UPDATE require active sub or remaining trial
alter table public.question_attempts enable row level security;
revoke all on public.question_attempts from anon;
grant select, insert, update, delete on public.question_attempts to authenticated;

drop policy if exists "question_attempts_select_own" on public.question_attempts;
create policy "question_attempts_select_own" on public.question_attempts
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "question_attempts_insert_gated" on public.question_attempts;
create policy "question_attempts_insert_gated" on public.question_attempts
  for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and (
      public.has_active_subscription((select auth.uid()))
      or public.can_use_trial((select auth.uid()))
    )
  );

drop policy if exists "question_attempts_update_gated" on public.question_attempts;
create policy "question_attempts_update_gated" on public.question_attempts
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and (
      public.has_active_subscription((select auth.uid()))
      or public.can_use_trial((select auth.uid()))
    )
  );

drop policy if exists "question_attempts_delete_own" on public.question_attempts;
create policy "question_attempts_delete_own" on public.question_attempts
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- saved_questions: own rows; INSERT/UPDATE require active paid subscription
alter table public.saved_questions enable row level security;
revoke all on public.saved_questions from anon;
grant select, insert, update, delete on public.saved_questions to authenticated;

drop policy if exists "saved_questions_select_own" on public.saved_questions;
create policy "saved_questions_select_own" on public.saved_questions
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "saved_questions_insert_paid" on public.saved_questions;
create policy "saved_questions_insert_paid" on public.saved_questions
  for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and public.has_active_subscription((select auth.uid()))
  );

drop policy if exists "saved_questions_update_paid" on public.saved_questions;
create policy "saved_questions_update_paid" on public.saved_questions
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and public.has_active_subscription((select auth.uid()))
  );

drop policy if exists "saved_questions_delete_own" on public.saved_questions;
create policy "saved_questions_delete_own" on public.saved_questions
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- mcq_questions: authenticated SELECT only (no answer keys)
alter table public.mcq_questions enable row level security;
revoke all on public.mcq_questions from anon;
revoke insert, update, delete, truncate on public.mcq_questions from authenticated;
grant select on public.mcq_questions to authenticated;

drop policy if exists "mcq_questions_select_auth" on public.mcq_questions;
create policy "mcq_questions_select_auth" on public.mcq_questions
  for select to authenticated
  using (true);

-- mcq_answers: completely hidden from clients (only read by security definer RPC)
alter table public.mcq_answers enable row level security;
revoke all on public.mcq_answers from public, anon, authenticated;

-- ============================================================
-- 5. SEED MCQ SET t1 (questions separated from answers)
-- ============================================================

insert into public.mcq_questions (id, set_code, prompt, options, subject, sort_order) values
  ('t1:0',  't1', 'The dimensional formula of angular momentum is', '["ML²T⁻¹","MLT⁻¹","ML²T⁻²","MLT⁻²"]'::jsonb, 'Physics', 0),
  ('t1:1',  't1', 'A ball is thrown straight up at 20 m/s (g = 10 m/s²). Its maximum height is', '["10 m","20 m","40 m","5 m"]'::jsonb, 'Physics', 1),
  ('t1:2',  't1', 'Which mirror is used as a rear-view mirror in vehicles?', '["Plane","Concave","Convex","Cylindrical"]'::jsonb, 'Physics', 2),
  ('t1:3',  't1', 'The atomic number of sodium is', '["9","10","12","11"]'::jsonb, 'Chemistry', 3),
  ('t1:4',  't1', 'The pH of 0.01 M HCl solution is', '["1","2","12","7"]'::jsonb, 'Chemistry', 4),
  ('t1:5',  't1', 'The hybridization of carbon in ethene (C₂H₄) is', '["sp","sp³","sp²","sp³d"]'::jsonb, 'Chemistry', 5),
  ('t1:6',  't1', 'Which organelle is called the powerhouse of the cell?', '["Mitochondria","Ribosome","Golgi body","Lysosome"]'::jsonb, 'Biology', 6),
  ('t1:7',  't1', 'Which blood group is the universal donor?', '["AB+","O−","A+","B−"]'::jsonb, 'Biology', 7),
  ('t1:8',  't1', 'Which enzyme unwinds the DNA double helix during replication?', '["Ligase","Polymerase","Helicase","Primase"]'::jsonb, 'Biology', 8),
  ('t1:9',  't1', 'Find the next number: 2, 6, 12, 20, ?', '["28","30","32","26"]'::jsonb, 'MAT', 9),
  ('t1:10', 't1', 'Odd one out: Apple, Mango, Potato, Banana', '["Apple","Mango","Banana","Potato"]'::jsonb, 'MAT', 10),
  ('t1:11', 't1', 'If CAT = 24 using A=1, B=2 … then DOG = ?', '["26","24","28","22"]'::jsonb, 'MAT', 11)
on conflict (id) do update set
  set_code = excluded.set_code,
  prompt = excluded.prompt,
  options = excluded.options,
  subject = excluded.subject,
  sort_order = excluded.sort_order;

insert into public.mcq_answers (question_id, correct_option, explanation) values
  ('t1:0',  0, 'L = r × p = m·v·r, so [M][LT⁻¹][L] = ML²T⁻¹.'),
  ('t1:1',  1, 'H = u²/2g = 400/20 = 20 m.'),
  ('t1:2',  2, 'A convex mirror gives an erect, diminished image and a wide field of view.'),
  ('t1:3',  3, 'Sodium (Na) has 11 protons, so its atomic number is 11.'),
  ('t1:4',  1, 'HCl is a strong acid: [H⁺] = 10⁻² M, so pH = 2.'),
  ('t1:5',  2, 'Each carbon forms three sigma bonds and one pi bond, which means sp² hybridization.'),
  ('t1:6',  0, 'Mitochondria produce most of the cell’s ATP by aerobic respiration.'),
  ('t1:7',  1, 'O-negative red cells carry no A, B or Rh antigens, so they are safe for almost everyone.'),
  ('t1:8',  2, 'Helicase breaks hydrogen bonds between base pairs and opens the replication fork.'),
  ('t1:9',  1, 'Differences are 4, 6, 8, so the next is +10: 20 + 10 = 30.'),
  ('t1:10', 3, 'Potato is a vegetable (tuber); the others are fruits.'),
  ('t1:11', 0, 'D + O + G = 4 + 15 + 7 = 26.')
on conflict (question_id) do update set
  correct_option = excluded.correct_option,
  explanation = excluded.explanation;

-- ============================================================
-- 6. SERVER RPCs
-- ============================================================

-- 6a. Entitlement lookup (single source of truth for Me/Packages UI)
create or replace function public.get_my_entitlement()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_sub public.subscriptions%rowtype;
  v_is_paid boolean;
  v_trial_left integer;
  v_wait integer := 0;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  insert into public.subscriptions (user_id, plan, status, trial_attempts_used)
  values (v_uid, 'trial', 'trial', 0)
  on conflict (user_id) do nothing;

  select * into v_sub from public.subscriptions where user_id = v_uid;
  v_is_paid := (v_sub.status = 'active' and (v_sub.expires_at is null or v_sub.expires_at > now()));
  v_trial_left := case when v_sub.status = 'trial' then greatest(0, 5 - v_sub.trial_attempts_used) else 0 end;
  if v_sub.status = 'trial' and v_trial_left = 0 and v_sub.last_free_at is not null then
    v_wait := greatest(0, ceil(extract(epoch from (v_sub.last_free_at + interval '24 hours' - now()))))::integer;
  end if;

  return jsonb_build_object(
    'plan', v_sub.plan,
    'status', v_sub.status,
    'trial_attempts_used', v_sub.trial_attempts_used,
    'trial_left', v_trial_left,
    'sets_remaining', v_sub.sets_remaining,
    'sets_total', v_sub.sets_total,
    'is_paid_active', v_is_paid,
    'next_free_in', v_wait,
    'can_take_test', (v_is_paid and v_sub.sets_remaining > 0) or (v_sub.status = 'trial' and v_wait = 0),
    'starts_at', v_sub.starts_at,
    'expires_at', v_sub.expires_at,
    'payment_ref', v_sub.payment_ref,
    'updated_at', v_sub.updated_at
  );
end;
$$;

revoke execute on function public.get_my_entitlement() from public, anon;
grant execute on function public.get_my_entitlement() to authenticated;

-- 6b. Fetch MCQs without answer keys
create or replace function public.get_mcq_set(p_set_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_rows jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', q.id,
      'set_code', q.set_code,
      'prompt', q.prompt,
      'options', q.options,
      'subject', q.subject
    ) order by q.sort_order
  ), '[]'::jsonb)
  into v_rows
  from public.mcq_questions q
  where q.set_code = p_set_code;

  return v_rows;
end;
$$;

revoke execute on function public.get_mcq_set(text) from public, anon;
grant execute on function public.get_mcq_set(text) to authenticated;

-- 6c. Server-side scoring + atomic trial/subscription enforcement
create or replace function public.submit_and_score_test(
  p_test_id text,
  p_answers jsonb,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_sub public.subscriptions%rowtype;
  v_existing public.test_attempts%rowtype;
  v_client_sub_id text := nullif(trim(coalesce(p_payload->>'client_submission_id', '')), '');
  v_is_paid boolean;
  v_subscription_active boolean;
  v_sets_remaining integer;
  v_source text;
  v_trial_left integer;
  v_right integer := 0;
  v_wrong integer := 0;
  v_skipped integer := 0;
  v_max numeric(6,2) := 0;
  v_score numeric(6,2) := 0;
  v_attempt_id bigint;
  v_review jsonb := '[]'::jsonb;
  v_rec record;
  v_pick integer;
  v_correct boolean;
  v_wait integer := 0;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  insert into public.subscriptions (user_id, plan, status, trial_attempts_used)
  values (v_uid, 'trial', 'trial', 0)
  on conflict (user_id) do nothing;

  select * into v_sub from public.subscriptions where user_id = v_uid for update;
  v_subscription_active := (v_sub.status = 'active' and (v_sub.expires_at is null or v_sub.expires_at > now()));
  v_sets_remaining := coalesce(v_sub.sets_remaining, 0);
  v_is_paid := v_subscription_active and v_sets_remaining > 0;
  v_trial_left := case when v_sub.status = 'trial' then greatest(0, 5 - v_sub.trial_attempts_used) else 0 end;
  if v_sub.status = 'trial' and v_trial_left = 0 and v_sub.last_free_at is not null then
    v_wait := greatest(0, ceil(extract(epoch from (v_sub.last_free_at + interval '24 hours' - now()))))::integer;
  end if;

  if v_client_sub_id is not null then
    select * into v_existing
    from public.test_attempts
    where user_id = v_uid and client_submission_id = v_client_sub_id;
    if found then
      return jsonb_build_object(
        'id', v_existing.id,
        'test_id', v_existing.test_id,
        'score', v_existing.score,
        'max_score', v_existing.max_score,
        'right', coalesce((v_existing.payload->>'right')::integer, 0),
        'wrong', coalesce((v_existing.payload->>'wrong')::integer, 0),
        'skipped', coalesce((v_existing.payload->>'skipped')::integer, 0),
        'source', coalesce(v_existing.payload->>'source', case when v_is_paid then 'paid' else 'trial' end),
        'trial_left', v_trial_left,
        'next_free_in', v_wait,
        'can_take_test', (v_subscription_active and v_sets_remaining > 0) or (v_sub.status = 'trial' and v_wait = 0),
        'is_paid_active', v_subscription_active,
        'sets_remaining', v_sets_remaining,
        'sets_total', v_sub.sets_total,
        'deduped', true,
        'review', coalesce(v_existing.payload->'review', '[]'::jsonb)
      );
    end if;
  end if;

  if not exists (
    select 1 from public.mcq_questions q
    join public.mcq_answers a on a.question_id = q.id
    where q.set_code = p_test_id
  ) then
    raise exception 'Unknown test set: %', p_test_id;
  end if;

  if v_is_paid then
    v_source := 'paid';
    update public.subscriptions
      set sets_remaining = sets_remaining - 1,
          updated_at = now()
      where user_id = v_uid
      returning sets_remaining into v_sets_remaining;
    update public.profiles
      set sets_remaining = v_sets_remaining,
          sets_total = v_sub.sets_total
      where id = v_uid;
  elsif v_sub.status = 'trial' and v_wait = 0 then
    update public.subscriptions
      set trial_attempts_used = least(5, trial_attempts_used + 1),
          last_free_at = now(),
          updated_at = now()
      where user_id = v_uid
      returning greatest(0, 5 - trial_attempts_used) into v_trial_left;
    v_wait := case when v_trial_left = 0 then 86400 else 0 end;
    update public.profiles
      set free_attempts_used = least(5, free_attempts_used + 1)
      where id = v_uid;
    v_source := 'trial';
  else
    raise exception 'No test available: wait for your next free test or buy a set pack';
  end if;

  insert into public.test_attempts (user_id, test_id, score, max_score, payload, client_submission_id)
  values (v_uid, p_test_id, 0, 0, coalesce(p_payload, '{}'::jsonb), v_client_sub_id)
  returning id into v_attempt_id;

  for v_rec in
    select q.id, q.sort_order, a.correct_option, a.explanation
    from public.mcq_questions q
    join public.mcq_answers a on a.question_id = q.id
    where q.set_code = p_test_id
    order by q.sort_order
  loop
    v_max := v_max + 1;
    v_pick := null;
    if jsonb_typeof(p_answers) = 'array' then
      v_pick := (p_answers->>v_rec.sort_order)::integer;
    elsif jsonb_typeof(p_answers) = 'object' and (p_answers ? v_rec.id) then
      v_pick := (p_answers->>v_rec.id)::integer;
    end if;

    if v_pick is null or v_pick < 0 then
      v_skipped := v_skipped + 1;
      v_correct := false;
    elsif v_pick = v_rec.correct_option then
      v_right := v_right + 1;
      v_correct := true;
    else
      v_wrong := v_wrong + 1;
      v_correct := false;
    end if;

    insert into public.question_attempts (user_id, attempt_id, question_id, selected_option, is_correct)
    values (v_uid, v_attempt_id, v_rec.id, v_pick, v_correct);

    v_review := v_review || jsonb_build_object(
      'id', v_rec.id,
      'selected_option', coalesce(v_pick, -1),
      'correct_option', v_rec.correct_option,
      'is_correct', v_correct,
      'explanation', v_rec.explanation
    );
  end loop;

  if v_max = 0 then
    raise exception 'Unknown test set: %', p_test_id;
  end if;

  v_score := v_right - (v_wrong * 0.25);

  update public.test_attempts
  set score = v_score,
      max_score = v_max,
      payload = coalesce(p_payload, '{}'::jsonb) || jsonb_build_object(
      'right', v_right, 'wrong', v_wrong, 'skipped', v_skipped,
      'source', v_source, 'answers', p_answers, 'review', v_review
    )
  where id = v_attempt_id;

  if v_is_paid then
    insert into public.user_tracked_items
      (user_id, client_event_id, form_id, source_type, status, metric_value, payload)
    values (
      v_uid,
      'test:' || v_attempt_id::text,
      'test:' || p_test_id,
      'test_attempt',
      'completed',
      greatest(0, v_score),
      jsonb_build_object(
        'attempt_id', v_attempt_id, 'test_id', p_test_id, 'max_score', v_max,
        'right', v_right, 'wrong', v_wrong, 'skipped', v_skipped
      )
    )
    on conflict (user_id, client_event_id) do update set
      metric_value = excluded.metric_value,
      status = excluded.status,
      payload = excluded.payload,
      updated_at = now();
  end if;

  return jsonb_build_object(
    'id', v_attempt_id,
    'test_id', p_test_id,
    'score', v_score,
    'max_score', v_max,
    'right', v_right,
    'wrong', v_wrong,
    'skipped', v_skipped,
    'source', v_source,
    'trial_left', v_trial_left,
    'is_paid_active', v_subscription_active,
    'sets_remaining', v_sets_remaining,
    'sets_total', v_sub.sets_total,
    'next_free_in', v_wait,
    'can_take_test', (v_subscription_active and v_sets_remaining > 0) or (v_sub.status = 'trial' and v_wait = 0),
    'deduped', false,
    'review', v_review
  );
end;
$$;

revoke execute on function public.submit_and_score_test(text, jsonb, jsonb) from public, anon;
grant execute on function public.submit_and_score_test(text, jsonb, jsonb) to authenticated;

-- 6d. Paid leaderboard sums test points and non-test tracking metrics once each.
create or replace view public.v_paid_leaderboard as
with paid_users as (
  select s.user_id
  from public.subscriptions s
  where s.status = 'active' and (s.expires_at is null or s.expires_at > now())
), test_agg as (
  select ta.user_id,
         coalesce(sum(greatest(0::numeric, ta.score)), 0)::numeric(12,2) as test_score_sum,
         coalesce(avg(greatest(0::numeric, ta.score) / nullif(ta.max_score, 0) * 100.0), 0)::numeric(6,2) as avg_pct,
         count(*)::integer as test_count
  from public.test_attempts ta
  join paid_users pu on pu.user_id = ta.user_id
  group by ta.user_id
), tracked_agg as (
  select uti.user_id,
         coalesce(sum(uti.metric_value), 0)::numeric(12,2) as tracked_metric_sum,
         count(*)::integer as tracked_count
  from public.user_tracked_items uti
  join paid_users pu on pu.user_id = uti.user_id
  where uti.source_type <> 'test_attempt'
    and uti.status in ('completed','answered','saved','verified')
  group by uti.user_id
), combined as (
  select pu.user_id,
         coalesce(ta.test_score_sum, 0)::numeric(12,2) as test_score_sum,
         coalesce(tr.tracked_metric_sum, 0)::numeric(12,2) as tracked_metric_sum,
         (coalesce(ta.test_score_sum, 0) + coalesce(tr.tracked_metric_sum, 0))::numeric(12,2) as total_score,
         coalesce(ta.avg_pct, 0)::numeric(6,2) as avg_pct,
         coalesce(ta.test_count, 0) + coalesce(tr.tracked_count, 0) as entry_count
  from paid_users pu
  left join test_agg ta on ta.user_id = pu.user_id
  left join tracked_agg tr on tr.user_id = pu.user_id
  where coalesce(ta.test_count, 0) + coalesce(tr.tracked_count, 0) > 0
)
select user_id, total_score, test_score_sum, tracked_metric_sum, avg_pct, entry_count,
       row_number() over (
         order by total_score desc, test_score_sum desc, avg_pct desc, entry_count desc, user_id asc
       )::integer as rnk,
       count(*) over ()::integer as total_users
from combined;

revoke all on public.v_paid_leaderboard from public, anon, authenticated;

-- Active, unexpired paid users with at least one completed metric are eligible.
-- Ties: total sum, test-score sum, average percentage, entry count, then user_id.
create or replace function public.get_my_leaderboard_rank()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_is_paid boolean;
  v_row public.v_paid_leaderboard%rowtype;
  v_total integer;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;
  v_is_paid := public.has_active_subscription(v_uid);
  select count(*)::integer into v_total from public.v_paid_leaderboard;
  if not v_is_paid then
    return jsonb_build_object(
      'eligible', false,
      'rank', null,
      'total', coalesce(v_total, 0),
      'total_score', 0,
      'test_score_sum', 0,
      'tracked_metric_sum', 0,
      'avg_pct', null,
      'entry_count', 0
    );
  end if;

  select * into v_row from public.v_paid_leaderboard where user_id = v_uid;
  if v_row.user_id is null then
    return jsonb_build_object(
      'eligible', false, 'rank', null, 'total', coalesce(v_total, 0),
      'total_score', 0, 'test_score_sum', 0, 'tracked_metric_sum', 0,
      'avg_pct', null, 'entry_count', 0
    );
  end if;
  return jsonb_build_object(
    'eligible', true,
    'rank', v_row.rnk,
    'total', coalesce(v_row.total_users, v_total, 0),
    'total_score', coalesce(v_row.total_score, 0),
    'test_score_sum', coalesce(v_row.test_score_sum, 0),
    'tracked_metric_sum', coalesce(v_row.tracked_metric_sum, 0),
    'avg_pct', v_row.avg_pct,
    'entry_count', coalesce(v_row.entry_count, 0)
  );
end;
$$;

revoke execute on function public.get_my_leaderboard_rank() from public, anon;
grant execute on function public.get_my_leaderboard_rank() to authenticated;

-- 6e. Strict admin manual unlock by email/user_id + payment_ledger insert
create or replace function public.admin_unlock_subscription(
  p_email text default null,
  p_user_id uuid default null,
  p_package_code text default 'pkg1',
  p_amount numeric default 0,
  p_payment_ref text default '',
  p_days integer default 365
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller uuid := (select auth.uid());
  v_is_admin boolean := false;
  v_target_uid uuid;
  v_target_email text;
  v_expires timestamptz;
  v_sets integer;
begin
  if current_user <> 'postgres' and coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    if v_caller is null then
      raise exception 'Admin authentication required';
    end if;
    select coalesce(p.is_admin, false) into v_is_admin
    from public.profiles p where p.id = v_caller;
    if not v_is_admin then
      raise exception 'Forbidden: admin access required';
    end if;
  end if;

  if p_package_code not in ('pkg1', 'pkg2', 'pkg3') then
    raise exception 'Invalid package_code: %', p_package_code;
  end if;
  v_sets := case p_package_code when 'pkg1' then 90 when 'pkg2' then 180 else 360 end;

  if p_user_id is not null then
    select id, email into v_target_uid, v_target_email
    from public.profiles where id = p_user_id;
  elsif p_email is not null then
    select id, email into v_target_uid, v_target_email
    from public.profiles where lower(email) = lower(trim(p_email));
  else
    raise exception 'Provide p_email or p_user_id';
  end if;

  if v_target_uid is null then
    raise exception 'User not found';
  end if;

  if nullif(trim(coalesce(p_payment_ref, '')), '') is not null
     and exists (
       select 1 from public.payment_ledger l
       where l.user_id = v_target_uid
         and l.ref_note = trim(p_payment_ref)
         and l.status = 'verified'
     ) then
    return jsonb_build_object(
      'user_id', v_target_uid,
      'email', v_target_email,
      'plan', p_package_code,
      'status', 'active',
      'already_granted', true
    );
  end if;

  v_expires := case when p_days is not null and p_days > 0 then now() + make_interval(days => p_days) else null end;

  insert into public.subscriptions
    (user_id, plan, status, starts_at, expires_at, payment_ref, sets_remaining, sets_total, updated_at)
  values (v_target_uid, p_package_code, 'active', now(), v_expires, p_payment_ref, v_sets, v_sets, now())
  on conflict (user_id) do update set
    plan = excluded.plan,
    status = 'active',
    starts_at = now(),
    expires_at = excluded.expires_at,
    payment_ref = excluded.payment_ref,
    sets_remaining = public.subscriptions.sets_remaining + v_sets,
    sets_total = public.subscriptions.sets_total + v_sets,
    updated_at = now();

  update public.profiles
  set plan = p_package_code,
      sets_remaining = sets_remaining + v_sets,
      sets_total = sets_total + v_sets
  where id = v_target_uid;

  insert into public.payment_ledger
    (user_id, claimed_email, package_code, sets_granted, amount, ref_note, status)
  values (v_target_uid, v_target_email, p_package_code, v_sets, p_amount, p_payment_ref, 'verified');

  return jsonb_build_object(
    'user_id', v_target_uid,
    'email', v_target_email,
    'plan', p_package_code,
    'status', 'active',
    'sets_granted', v_sets,
    'expires_at', v_expires
  );
end;
$$;

revoke execute on function public.admin_unlock_subscription(text, uuid, text, numeric, text, integer) from public, anon;
grant execute on function public.admin_unlock_subscription(text, uuid, text, numeric, text, integer) to authenticated;
