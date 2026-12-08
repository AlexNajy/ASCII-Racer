-- count_refused_replay: one more refused replay per identity and day, the new count back; only the service role reads
-- or writes the counts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(27);

insert into auth.users (id, is_anonymous) values
  ('00000000-0000-0000-0000-00000000000a', true),
  ('00000000-0000-0000-0000-00000000000b', true);

select has_function('public', 'count_refused_replay', array['uuid', 'integer']);
select is(
  (select prosecdef from pg_proc where oid = 'public.count_refused_replay(uuid, integer)'::regprocedure),
  false, 'count_refused_replay runs as its caller'
);
select is(
  (select proconfig from pg_proc where oid = 'public.count_refused_replay(uuid, integer)'::regprocedure),
  array['search_path=""'], 'count_refused_replay has an empty search_path'
);

set local role service_role;

select is(public.count_refused_replay('00000000-0000-0000-0000-00000000000a', 10), 1, 'the first refusal counts 1');
select is(public.count_refused_replay('00000000-0000-0000-0000-00000000000a', 10), 2, 'the second 2');
select is(public.count_refused_replay('00000000-0000-0000-0000-00000000000a', 10), 3, 'the third 3');
select is(public.count_refused_replay('00000000-0000-0000-0000-00000000000a', 11), 1, 'another day counts apart');
select is(public.count_refused_replay('00000000-0000-0000-0000-00000000000b', 10), 1, 'another player counts apart');
select is(public.count_refused_replay('00000000-0000-0000-0000-00000000000b', 10), 2, 'and on');
select results_eq(
  'select user_id, day, refusals from public.refused_replays order by user_id, day',
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid, 10, 3),
           ('00000000-0000-0000-0000-00000000000a'::uuid, 11, 1),
           ('00000000-0000-0000-0000-00000000000b'::uuid, 10, 2)$$,
  'one row per identity and day, as the service role reads it'
);
select throws_ok(
  $$select public.count_refused_replay('00000000-0000-0000-0000-0000000000ff', 10)$$,
  '23503', null, 'no count for no user'
);
select throws_ok(
  $$insert into public.refused_replays (user_id, day, refusals) values ('00000000-0000-0000-0000-00000000000b', 12, 0)$$,
  '23514', null, 'a count is at least 1'
);

reset role;
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}';
select throws_ok(
  $$select public.count_refused_replay('00000000-0000-0000-0000-00000000000a', 10)$$,
  '42501', null, 'authenticated can not execute count_refused_replay'
);
select throws_ok('select * from public.refused_replays', '42501', null, 'authenticated: counts unreadable');
select throws_ok(
  $$select refusals from public.refused_replays where user_id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null, 'authenticated: its own counts unreadable'
);
select throws_ok(
  $$insert into public.refused_replays (user_id, day) values ('00000000-0000-0000-0000-00000000000a', 12)$$,
  '42501', null, 'authenticated: no insert'
);
select throws_ok(
  $$update public.refused_replays set refusals = 1 where user_id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null, 'authenticated: no update of its own counts'
);
select throws_ok(
  $$delete from public.refused_replays where user_id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null, 'authenticated: no delete of its own counts'
);
select throws_ok('truncate public.refused_replays', '42501', null, 'authenticated: no truncate');

reset role;
set local role anon;
set local request.jwt.claims to '{"role":"anon"}';
select throws_ok(
  $$select public.count_refused_replay('00000000-0000-0000-0000-00000000000a', 10)$$,
  '42501', null, 'anon can not execute count_refused_replay'
);
select throws_ok('select * from public.refused_replays', '42501', null, 'anon: counts unreadable');
select throws_ok(
  $$insert into public.refused_replays (user_id, day) values ('00000000-0000-0000-0000-00000000000a', 12)$$,
  '42501', null, 'anon: no insert'
);
select throws_ok('update public.refused_replays set refusals = 1', '42501', null, 'anon: no update');
select throws_ok('delete from public.refused_replays', '42501', null, 'anon: no delete');

-- With every table privilege granted back, row level security alone still shows and changes nothing.
reset role;
grant all on table public.refused_replays to anon, authenticated;
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}';
select is((select count(*) from public.refused_replays), 0::bigint, 'rls: authenticated reads no count, not its own');
select throws_ok(
  $$insert into public.refused_replays (user_id, day) values ('00000000-0000-0000-0000-00000000000a', 12)$$,
  '42501', 'new row violates row-level security policy for table "refused_replays"', 'rls: no insert'
);

reset role;
select results_eq(
  'select refusals from public.refused_replays order by user_id, day',
  $$values (3), (1), (2)$$,
  'every count is still there, unchanged'
);

select * from finish();
rollback;
