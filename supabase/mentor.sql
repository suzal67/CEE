-- Run once in the Supabase SQL editor (the project your live site uses).
-- Daily usage counter for the AI mentor. Only the server function can change it.
create table if not exists public.mentor_usage(
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  day date not null default (now() at time zone 'Asia/Kathmandu')::date,
  n int not null default 0,
  primary key (user_id, day));
alter table public.mentor_usage enable row level security;
revoke all on public.mentor_usage from anon, authenticated;

-- Counts one mentor message for the signed-in user and says whether it is still within the daily limit.
create or replace function public.mentor_use(p_limit int) returns boolean
language plpgsql security definer set search_path = public as $$
declare c int;
begin
  if auth.uid() is null then return false; end if;
  insert into public.mentor_usage(user_id, day, n)
  values (auth.uid(), (now() at time zone 'Asia/Kathmandu')::date, 1)
  on conflict (user_id, day) do update set n = public.mentor_usage.n + 1
  returning n into c;
  return c <= least(greatest(p_limit, 0), 100);
end $$;
revoke execute on function public.mentor_use(int) from public, anon;
grant execute on function public.mentor_use(int) to authenticated;
