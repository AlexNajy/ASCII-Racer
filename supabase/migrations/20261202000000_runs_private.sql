-- No browser role reads runs: a select of a day's runs showed every player's user id and created_at, and the same
-- user id day after day. The results leave the database only through daily_results, which now runs as its owner
-- (the tables' owner, so row level security does not apply to it) and keeps its own check: null without a caller
-- (auth.uid()) or without the caller's attempt for the day. Its body and answers are unchanged.

drop policy "runs: days with own attempt" on public.runs;
revoke all on table public.runs from public, anon, authenticated;

alter function public.daily_results(integer) security definer;

revoke all on function public.daily_results(integer) from public, anon, authenticated, service_role;
grant execute on function public.daily_results(integer) to authenticated;
