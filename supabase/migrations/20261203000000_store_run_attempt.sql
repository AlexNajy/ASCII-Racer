-- store_run makes the try's attempt when there is none, in the same transaction as the run: a run whose start-attempt
-- never reached the server (offline at the countdown) and is sent within its window is stored like any other. Made
-- only together with a stored run, so a refused run (a log that doesn't finish, a log failing its check) opens no
-- day's results. started_at is then the time the run was stored.

create or replace function public.store_run(
  player uuid,
  run_day integer,
  run_ticks integer,
  run_nickname text,
  run_version integer,
  run_log text
)
returns table (stored boolean, ticks integer)
language plpgsql
security invoker
set search_path = ''
as $$
begin
  insert into public.attempts (user_id, day)
  values (player, run_day)
  on conflict on constraint attempts_pkey do nothing;
  insert into public.runs (user_id, day, ticks, nickname, simulation_version)
  values (player, run_day, run_ticks, run_nickname, run_version)
  on conflict on constraint runs_pkey do nothing;
  if not found then
    -- A run was there already (or committed by a racing submit while this one waited): left as it is.
    return query select false, r.ticks from public.runs r where r.user_id = player and r.day = run_day;
    return;
  end if;
  insert into public.run_logs (user_id, day, log) values (player, run_day, run_log);
  return query select true, run_ticks;
end;
$$;

revoke all on function public.store_run(uuid, integer, integer, text, integer, text) from public, anon, authenticated;
grant execute on function public.store_run(uuid, integer, integer, text, integer, text) to service_role;
