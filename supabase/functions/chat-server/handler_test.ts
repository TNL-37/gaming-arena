import { assertEquals, assertStringIncludes } from 'jsr:@std/assert';
import { QUICK_CHAT_PRESETS } from '../_shared/profanity.ts';
import {
  createChatHandler,
  escapeHtml,
  type ChatAdminClient,
  type ChatQueryResult,
  type ChatUser,
  type ChatUserClient,
} from './handler.ts';

interface RpcCall {
  fn: string;
  args: Record<string, unknown>;
}

interface UpdateCall {
  table: string;
  values: Record<string, unknown>;
  col: string;
  val: unknown;
}

interface MockSetup {
  env?: Record<string, string>;
  user?: ChatUser | null;
  authError?: { code?: string; message?: string } | null;
  bannedRow?: Record<string, unknown> | null;
  chatWarningRow?: Record<string, unknown> | null;
  adminRow?: Record<string, unknown> | null;
  rpcHandler?: (
    fn: string,
    args: Record<string, unknown>
  ) => ChatQueryResult<Record<string, unknown>> | Promise<ChatQueryResult<Record<string, unknown>>>;
  fetchFn?: typeof fetch;
  throwInUserClient?: boolean;
}

function makeHarness(setup: MockSetup = {}) {
  const rpcCalls: RpcCall[] = [];
  const updateCalls: UpdateCall[] = [];
  const envMap: Record<string, string> = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
    ...(setup.env || {}),
  };

  const user =
    setup.user === undefined
      ? { id: '11111111-1111-1111-1111-111111111111', email: 'player@example.com' }
      : setup.user;

  const handler = createChatHandler({
    getEnv: (k) => envMap[k],
    createUserClient: () => {
      if (setup.throwInUserClient) throw new Error('boom');
      return {
        auth: {
          getUser: async () => ({
            data: { user },
            error: setup.authError ?? null,
          }),
        },
      } as ChatUserClient;
    },
    createAdminClient: () =>
      ({
        rpc: async (fn, args) => {
          rpcCalls.push({ fn, args });
          if (setup.rpcHandler) return await setup.rpcHandler(fn, args);
          return { data: { ok: true }, error: null };
        },
        from: (table) => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: table === 'banned_users' ? (setup.bannedRow ?? null) : table === 'chat_warnings' ? (setup.chatWarningRow ?? null) : table === 'admin_users' ? (setup.adminRow ?? null) : null,
                error: null,
              }),
            }),
          }),
          update: (values) => ({
            eq: async (col, val) => {
              updateCalls.push({ table, values, col, val });
              return { error: null };
            },
          }),
        }),
      }) as ChatAdminClient,
    fetchFn:
      setup.fetchFn ??
      (async () => {
        throw new Error('unexpected fetch call');
      }),
  });

  return { handler, rpcCalls, updateCalls };
}

function makeReq(body?: unknown, headers: Record<string, string> = {}) {
  const baseHeaders: Record<string, string> = {
    Authorization: 'Bearer valid-token',
    'Content-Type': 'application/json',
    ...headers,
  };
  return new Request('http://localhost/chat-server', {
    method: 'POST',
    headers: baseHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

Deno.test('escapeHtml escapes HTML special characters', () => {
  assertEquals(
    escapeHtml(`<script>"a" & 'b'</script>`),
    '&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;'
  );
});

Deno.test('OPTIONS returns CORS preflight ok', async () => {
  const { handler } = makeHarness();
  const res = await handler(
    new Request('http://localhost/chat-server', {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:5173' },
    })
  );
  assertEquals(res.status, 200);
  assertEquals(res.headers.get('Access-Control-Allow-Origin'), 'http://localhost:5173');
  assertEquals(await res.text(), 'ok');
});

Deno.test('auth and action guards return 401/400 as expected', async () => {
  const { handler } = makeHarness();

  const missingAuth = await handler(
    new Request('http://localhost/chat-server', {
      method: 'POST',
      body: JSON.stringify({ action: 'send' }),
    })
  );
  assertEquals(missingAuth.status, 401);
  assertEquals((await missingAuth.json()).error, 'missing_auth');

  const unauth = makeHarness({ user: null, authError: { message: 'bad jwt' } });
  const unauthRes = await unauth.handler(makeReq({ action: 'send' }));
  assertEquals(unauthRes.status, 401);
  assertEquals((await unauthRes.json()).error, 'unauthorized');

  const badActionRes = await handler(makeReq({ action: 'unknown' }));
  assertEquals(badActionRes.status, 400);
  assertEquals((await badActionRes.json()).error, 'invalid_action');
});

Deno.test('quick-chat validates room/preset (including prototype keys) and sends message', async () => {
  const { handler, rpcCalls } = makeHarness({
    rpcHandler: (_fn, args) => ({
      data: { ok: true, message: { id: 'm1', body: args.p_body } },
      error: null,
    }),
  });

  const badRoom = await handler(makeReq({ action: 'send', code: 'ab', kind: 'quick', preset: 'gg' }));
  assertEquals((await badRoom.json()).error, 'invalid_room');

  const badPreset = await handler(
    makeReq({ action: 'send', code: 'ROOM12', kind: 'quick', preset: 'nope' })
  );
  assertEquals((await badPreset.json()).error, 'invalid_preset');

  const protoPreset = await handler(
    makeReq({ action: 'send', code: 'ROOM12', kind: 'quick', preset: 'toString' })
  );
  assertEquals((await protoPreset.json()).error, 'invalid_preset');

  const okRes = await handler(
    makeReq({ action: 'send', code: ' room42 ', kind: 'quick', preset: 'gg' })
  );
  const okBody = await okRes.json();
  assertEquals(okBody.ok, true);
  assertEquals(rpcCalls.length, 1);
  assertEquals(rpcCalls[0], {
    fn: 'online_send_chat_message',
    args: {
      p_code: 'ROOM42',
      p_user_id: '11111111-1111-1111-1111-111111111111',
      p_kind: 'quick',
      p_body: QUICK_CHAT_PRESETS.gg,
    },
  });
});

Deno.test('text send enforces length, ban status, clean sends, and RPC error mapping', async () => {
  const clean = makeHarness({
    rpcHandler: () => ({ data: { ok: true, message: { id: 'm2' } }, error: null }),
  });

  const emptyRes = await clean.handler(makeReq({ action: 'send', code: 'ABCD12', text: '   ' }));
  assertEquals((await emptyRes.json()).error, 'invalid_message');

  const tooLongRes = await clean.handler(
    makeReq({ action: 'send', code: 'ABCD12', text: 'a'.repeat(161) })
  );
  assertEquals((await tooLongRes.json()).error, 'invalid_message');

  const okRes = await clean.handler(
    makeReq({ action: 'send', code: 'abcd12', text: '  Nice move!  ' })
  );
  assertEquals((await okRes.json()).ok, true);
  assertEquals(clean.rpcCalls[0].args.p_body, 'Nice move!');

  const banned = makeHarness({ bannedRow: { user_id: '11111111-1111-1111-1111-111111111111' } });
  const bannedRes = await banned.handler(
    makeReq({ action: 'send', code: 'ABCD12', text: 'hello' })
  );
  assertEquals((await bannedRes.json()).error, 'account_banned');
  assertEquals(banned.rpcCalls.length, 0);

  const rateErr = makeHarness({
    rpcHandler: () => ({ data: null, error: { message: 'too fast rate limit' } }),
  });
  const rateRes = await rateErr.handler(
    makeReq({ action: 'send', code: 'ABCD12', text: 'hello' })
  );
  assertEquals((await rateRes.json()).error, 'rate_limited');
});

Deno.test('profanity triggers warn (1/5), 24h mute (3/5), blocks muted sends, bans (5/5), and exempts admin', async () => {
  const warn1 = makeHarness({
    rpcHandler: () => ({
      data: { ok: true, strikes: 1, max_strikes: 5, muted: false, muted_until: null, banned: false, admin_exempt: false },
      error: null,
    }),
  });
  const warn1Body = await (
    await warn1.handler(makeReq({ action: 'send', code: 'room99', text: 'f u c k' }))
  ).json();
  assertEquals(warn1Body, {
    ok: false,
    error: 'profanity_warning',
    strikes: 1,
    maxStrikes: 5,
    muted: false,
    mutedUntil: null,
    banned: false,
    adminExempt: false,
  });
  assertEquals(warn1.rpcCalls[0].fn, 'online_record_chat_strike');

  const futureMute = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  const strike3 = makeHarness({
    rpcHandler: () => ({
      data: { ok: true, strikes: 3, max_strikes: 5, muted: true, muted_until: futureMute, banned: false, admin_exempt: false },
      error: null,
    }),
  });
  const strike3Body = await (
    await strike3.handler(makeReq({ action: 'send', code: 'room99', text: 'b1tch' }))
  ).json();
  assertEquals(strike3Body, {
    ok: false,
    error: 'profanity_warning',
    strikes: 3,
    maxStrikes: 5,
    muted: true,
    mutedUntil: futureMute,
    banned: false,
    adminExempt: false,
  });

  const mutedUser = makeHarness({
    chatWarningRow: { strike_count: 3, muted_until: futureMute },
  });
  const mutedRes = await (
    await mutedUser.handler(makeReq({ action: 'send', code: 'room99', text: 'f u c k' }))
  ).json();
  assertEquals(mutedRes.error, 'chat_muted');
  assertEquals(mutedRes.mutedUntil, futureMute);
  assertEquals(mutedUser.rpcCalls.length, 0);

  const strike5 = makeHarness({
    rpcHandler: () => ({
      data: { ok: true, strikes: 5, max_strikes: 5, muted: false, muted_until: null, banned: true, admin_exempt: false },
      error: null,
    }),
  });
  const strike5Body = await (
    await strike5.handler(makeReq({ action: 'send', code: 'room99', text: 'b1tch' }))
  ).json();
  assertEquals(strike5Body, {
    ok: false,
    error: 'profanity_banned',
    strikes: 5,
    maxStrikes: 5,
    muted: false,
    mutedUntil: null,
    banned: true,
    adminExempt: false,
  });

  const adminExempt = makeHarness({
    adminRow: { user_id: '11111111-1111-1111-1111-111111111111' },
    rpcHandler: () => ({
      data: { ok: true, strikes: 5, max_strikes: 5, muted: false, muted_until: null, banned: false, admin_exempt: true },
      error: null,
    }),
  });
  const adminBody = await (
    await adminExempt.handler(makeReq({ action: 'send', code: 'room99', text: 'sh*t' }))
  ).json();
  assertEquals(adminBody.error, 'profanity_warning');
  assertEquals(adminBody.banned, false);
  assertEquals(adminBody.muted, false);
  assertEquals(adminBody.adminExempt, true);
});

Deno.test('submit_appeal validates length and handles rate limits or missing Resend secrets', async () => {
  const shortRes = await makeHarness().handler(
    makeReq({ action: 'submit_appeal', message: 'too short' })
  );
  assertEquals((await shortRes.json()).error, 'invalid_appeal_length');

  const limited = makeHarness({
    rpcHandler: () => ({ data: { ok: false, error: 'appeal_rate_limited' }, error: null }),
  });
  assertEquals(
    (await (await limited.handler(makeReq({ action: 'submit_appeal', message: 'Please unban my account.' }))).json()).error,
    'appeal_rate_limited'
  );

  const noEmailCfg = makeHarness({
    rpcHandler: () => ({
      data: {
        ok: true,
        appeal: {
          id: 'app-1',
          user_id: 'u1',
          username: 'reed',
          user_email: 'reed@example.com',
          banned_reason: '3 strikes',
          message: 'Sorry about that, please restore.',
          created_at: '2026-12-22T00:00:00Z',
        },
      },
      error: null,
    }),
  });
  const noEmailBody = await (
    await noEmailCfg.handler(
      makeReq({ action: 'submit_appeal', message: 'Sorry about that, please restore.' })
    )
  ).json();
  assertEquals(noEmailBody.ok, true);
  assertEquals(noEmailBody.emailSent, false);
  assertEquals(noEmailBody.appeal.email_sent, false);
  assertEquals(noEmailCfg.updateCalls.length, 0);
});

Deno.test('submit_appeal sends HTML-escaped Resend email and marks email_sent only on success', async () => {
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;

  const baseAppeal = {
    id: 'app-2',
    user_id: 'u2',
    username: 'doom<x>',
    user_email: 'doom@example.com',
    banned_reason: 'Auto-banned',
    message: 'I will keep chat clean <please> & thank you.',
    created_at: '2026-12-22T00:00:00Z',
  };

  const okEmail = makeHarness({
    env: {
      RESEND_API_KEY: 're_test_key',
      ADMIN_APPEAL_EMAIL: 'admin@example.com',
      APPEAL_FROM_EMAIL: 'Arcade <noreply@example.com>',
    },
    rpcHandler: () => ({ data: { ok: true, appeal: baseAppeal }, error: null }),
    fetchFn: async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(JSON.stringify({ id: 'email_123' }), { status: 200 });
    },
  });

  const okBody = await (
    await okEmail.handler(
      makeReq({ action: 'submit_appeal', message: 'I will keep chat clean <please> & thank you.' })
    )
  ).json();

  assertEquals(okBody.ok, true);
  assertEquals(okBody.emailSent, true);
  assertEquals(okBody.appeal.email_sent, true);
  assertEquals(capturedUrl, 'https://api.resend.com/emails');
  const sentPayload = JSON.parse(String(capturedInit?.body || '{}'));
  assertEquals(sentPayload.from, 'Arcade <noreply@example.com>');
  assertEquals(sentPayload.to, ['admin@example.com']);
  assertEquals(sentPayload.reply_to, 'doom@example.com');
  assertStringIncludes(sentPayload.html, '&lt;please&gt; &amp; thank you.');
  assertStringIncludes(sentPayload.html, '@doom&lt;x&gt;');
  assertEquals(okEmail.updateCalls, [
    { table: 'ban_appeals', values: { email_sent: true }, col: 'id', val: 'app-2' },
  ]);

  const failEmail = makeHarness({
    env: {
      RESEND_API_KEY: 're_test_key',
      ADMIN_APPEAL_EMAIL: 'admin@example.com',
    },
    rpcHandler: () => ({ data: { ok: true, appeal: baseAppeal }, error: null }),
    fetchFn: async () => new Response('rate limit', { status: 429 }),
  });
  const failBody = await (
    await failEmail.handler(
      makeReq({ action: 'submit_appeal', message: 'Please review my account appeal.' })
    )
  ).json();
  assertEquals(failBody.ok, true);
  assertEquals(failBody.emailSent, false);
  assertEquals(failEmail.updateCalls.length, 0);

  const throwEmail = makeHarness({
    env: {
      RESEND_API_KEY: 're_test_key',
      ADMIN_APPEAL_EMAIL: 'admin@example.com',
    },
    rpcHandler: () => ({ data: { ok: true, appeal: baseAppeal }, error: null }),
    fetchFn: async () => {
      throw new Error('network down');
    },
  });
  const throwBody = await (
    await throwEmail.handler(
      makeReq({ action: 'submit_appeal', message: 'Please review my account appeal.' })
    )
  ).json();
  assertEquals(throwBody.ok, true);
  assertEquals(throwBody.emailSent, false);
  assertEquals(throwEmail.updateCalls.length, 0);
});

Deno.test('unhandled exception returns 500 server_error', async () => {
  const { handler } = makeHarness({ throwInUserClient: true });
  const res = await handler(makeReq({ action: 'send', code: 'ROOM12', text: 'hi' }));
  assertEquals(res.status, 500);
  assertEquals((await res.json()).error, 'server_error');
});