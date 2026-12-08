-- Replays submit-run ran that did not finish, per identity and day. A run that doesn't finish stores nothing and may be
-- sent again, so without a count one identity could make the server replay without end; after REFUSED_REPLAYS_MAX
-- (supabase/functions/_shared/handlers.ts) the function refuses before replaying. Only the service role reads and
-- writes it.

create table public.refused_replays (
  user_id uuid not null references auth.users (id) on delete cascade,
  day integer not null,
  refusals integer not null default 1 check (refusals >= 1),
  primary key (user_id, day)
);

alter table public.refused_replays enable row level security;

revoke all on table public.refused_replays from public, anon, authenticated;
grant select, insert, update, delete on table public.refused_replays to service_role;

-- One more refused replay for the try, atomically (two racing calls both count); the new count.
create function public.count_refused_replay(player uuid, run_day integer)
returns integer
language sql
security invoker
set search_path = ''
as $$
  insert into public.refused_replays as r (user_id, day)
  values (player, run_day)
  on conflict on constraint refused_replays_pkey do update set refusals = r.refusals + 1
  returning r.refusals;
$$;

revoke all on function public.count_refused_replay(uuid, integer) from public, anon, authenticated;
grant execute on function public.count_refused_replay(uuid, integer) to service_role;
