import { createSoloHandler, type SoloAdminClient } from './handler.ts';
import { mapRpcError } from '../_shared/http.ts';

function assertEq(actual: unknown, expected: unknown, label: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}

Deno.test('Phase 2: http.ts preserves Phase 1 & Ludo error codes', () => {
  for (const code of [
    'daily_already_completed',
    'daily_date_mismatch',
    'daily_secret_missing',
    'invalid_word',
    'not_bot_turn',
    'already_left',
  ]) {
    assertEq(mapRpcError('test', 'act', { message: code }), code, `maps ${code}`);
  }
});

Deno.test('Phase 2: solo-server rejects oversized payloads with 413', async () => {
  const admin: SoloAdminClient = {
    rpc: async () => ({ data: null, error: { message: 'should_not_call' } }),
    from: () => ({
      select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
      update: () => ({ eq: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }) }),
    }),
  };

  const handler = createSoloHandler({
    getEnv: (k) => (k === 'SUPABASE_URL' ? 'https://x.test' : 'key'),
    createUserClient: () => ({
      auth: { getUser: async () => ({ data: { user: { id: 'u-1' } }, error: null }) },
    }),
    createAdminClient: () => admin,
  });

  const huge = JSON.stringify({ action: 'finish', pad: 'x'.repeat(140000) });
  const res = await handler(
    new Request('https://x.test/solo', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: huge,
    })
  );
  assertEq(res.status, 413, 'oversized payload status');
  assertEq((await res.json()).error, 'payload_too_large', 'oversized payload error');
});
