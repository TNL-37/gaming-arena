import { assertEquals } from 'jsr:@std/assert';
import { buildCorsHeaders, handleOptions, jsonResponse, mapRpcError } from './http.ts';

Deno.test('buildCorsHeaders allows known origins and falls back for unknown ones', () => {
  Deno.env.delete('ALLOWED_ORIGINS');

  const localReq = new Request('http://localhost/fn', {
    headers: { origin: 'http://localhost:5173/' },
  });
  assertEquals(buildCorsHeaders(localReq)['Access-Control-Allow-Origin'], 'http://localhost:5173');
  assertEquals(buildCorsHeaders(localReq)['Vary'], 'Origin');

  const prodReq = new Request('http://localhost/fn', {
    headers: { origin: 'https://gaming-arena-pro.vercel.app' },
  });
  assertEquals(
    buildCorsHeaders(prodReq)['Access-Control-Allow-Origin'],
    'https://gaming-arena-pro.vercel.app'
  );

  const evilReq = new Request('http://localhost/fn', {
    headers: { origin: 'https://untrusted.example' },
  });
  assertEquals(
    buildCorsHeaders(evilReq)['Access-Control-Allow-Origin'],
    'https://gaming-arena-pro.vercel.app'
  );
});

Deno.test('buildCorsHeaders respects ALLOWED_ORIGINS env override', () => {
  Deno.env.set('ALLOWED_ORIGINS', 'https://custom.example/, http://localhost:3000');
  try {
    const req = new Request('http://localhost/fn', {
      headers: { origin: 'http://localhost:3000' },
    });
    assertEquals(buildCorsHeaders(req)['Access-Control-Allow-Origin'], 'http://localhost:3000');

    const fallbackReq = new Request('http://localhost/fn', {
      headers: { origin: 'https://other.example' },
    });
    assertEquals(
      buildCorsHeaders(fallbackReq)['Access-Control-Allow-Origin'],
      'https://custom.example'
    );
  } finally {
    Deno.env.delete('ALLOWED_ORIGINS');
  }
});

Deno.test('handleOptions and jsonResponse return expected status, body, and headers', async () => {
  const req = new Request('http://localhost/fn', {
    method: 'OPTIONS',
    headers: { origin: 'http://localhost:5173' },
  });
  const optRes = handleOptions(req);
  assertEquals(optRes.status, 200);
  assertEquals(await optRes.text(), 'ok');
  assertEquals(optRes.headers.get('Access-Control-Allow-Origin'), 'http://localhost:5173');

  const jsonRes = jsonResponse(req, { ok: false, error: 'rate_limited' }, 429);
  assertEquals(jsonRes.status, 429);
  assertEquals(jsonRes.headers.get('Content-Type'), 'application/json');
  assertEquals(await jsonRes.json(), { ok: false, error: 'rate_limited' });
});

Deno.test('mapRpcError maps known codes, message fragments, and SQLSTATE codes safely', () => {
  assertEquals(mapRpcError('chess-server', 'move', { message: 'not_your_turn' }), 'not_your_turn');
  assertEquals(mapRpcError('chess-server', 'create', { message: 'User is banned' }), 'account_banned');
  assertEquals(mapRpcError('dots-server', 'join', { code: '42501', message: 'denied' }), 'unauthorized');
  assertEquals(mapRpcError('ludo-server', 'create', { message: 'Insufficient balance' }), 'insufficient_coins');
  assertEquals(mapRpcError('chess-server', 'move', { message: 'Room not found' }), 'room_not_found');
  assertEquals(mapRpcError('ludo-server', 'join', { message: 'Room is full' }), 'room_full');
  assertEquals(mapRpcError('dots-server', 'move', { message: 'Not your turn yet' }), 'not_your_turn');
  assertEquals(mapRpcError('chess-server', 'create', { message: 'Rate limit exceeded' }), 'rate_limited');
  assertEquals(mapRpcError('chess-server', 'create', { code: '23505', message: 'dup' }), 'conflict');
  assertEquals(mapRpcError('chess-server', 'create', { code: '22P02', message: 'bad uuid' }), 'invalid_input');
  assertEquals(mapRpcError('chess-server', 'create', { message: 'internal boom' }), 'request_failed');
});