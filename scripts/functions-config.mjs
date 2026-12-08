// What `npm run check` and `npm run backend:test` both run of the Edge Functions, in one place.
export const DENO_CONFIG = 'supabase/functions/deno.json';
export const UNIT_TESTS = ['supabase/functions/tests/handlers.test.ts', 'supabase/functions/tests/http.test.ts'];
// Type-checked by `check`, run only by `backend:test` (it needs the stack).
export const E2E_TESTS = ['supabase/functions/tests/e2e.test.ts'];
export const ENTRY_POINTS = [
  'supabase/functions/start-attempt/index.ts',
  'supabase/functions/submit-run/index.ts',
  'supabase/functions/_shared/store.ts',
];
