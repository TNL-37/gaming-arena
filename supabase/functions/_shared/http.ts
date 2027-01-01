const DEFAULT_ALLOWED_ORIGINS = [
  'https://gaming-arena-pro.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

function getAllowedOrigins(): string[] {
  const envRaw = Deno.env.get('ALLOWED_ORIGINS');
  if (!envRaw) return DEFAULT_ALLOWED_ORIGINS;
  return envRaw
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export function buildCorsHeaders(req: Request): Record<string, string> {
  const allowed = getAllowedOrigins();
  const origin = (req.headers.get('origin') || '').replace(/\/+$/, '');
  const allowOrigin = allowed.includes(origin) ? origin : allowed[0];

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

export function handleOptions(req: Request): Response {
  return new Response('ok', { headers: buildCorsHeaders(req) });
}

export function jsonResponse(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...buildCorsHeaders(req), 'Content-Type': 'application/json' },
  });
}

export function logEvent(
  level: 'info' | 'warn' | 'error',
  fnName: string,
  event: string,
  meta: Record<string, unknown> = {}
) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    fn: fnName,
    event,
    ...meta,
  };
  if (level === 'error') console.error(JSON.stringify(entry));
  else if (level === 'warn') console.warn(JSON.stringify(entry));
  else console.log(JSON.stringify(entry));
}

const KNOWN_ERROR_CODES = new Set([
  'account_banned',
  'cannot_abandon_daily',
  'chat_muted',
  'state_too_large',
  'already_rolled',
  'already_left',
  'daily_already_completed',
  'daily_date_mismatch',
  'game_already_over',
  'stale_state',
  'daily_limit_reached',
  'daily_secret_missing',
  'invalid_word',
  'not_bot_turn',
  'illegal_move',
  'insufficient_coins',
  'invalid_action',
  'invalid_coords',
  'invalid_move',
  'invalid_or_used_ticket',
  'invalid_ticket',
  'match_not_active',
  'missing_auth',
  'not_a_player',
  'not_your_turn',
  'profile_not_found',
  'rate_limited',
  'roll_first',
  'room_full',
  'room_not_found',
  'too_many_open_rooms',
  'game_over',
  'guest_not_allowed',
  'guest_private_only',
  'invalid_cell',
  'invalid_game',
  'invalid_mode',
  'invalid_replay',
  'no_hints_left',
  'too_fast',
  'unauthorized',
  'unverified_win',
]);

export function mapRpcError(
  fnName: string,
  action: string,
  error: { code?: string; message?: string } | null | undefined
): string {
  const raw = String(error?.message || '').toLowerCase();
  const pgCode = String(error?.code || '');

  logEvent('error', fnName, 'rpc_error', {
    action,
    pg_code: pgCode || undefined,
    message: error?.message || 'unknown_error',
  });

  if (KNOWN_ERROR_CODES.has(raw)) return raw;
  if (raw.includes('banned')) return 'account_banned';
  if (raw.includes('not authenticated') || pgCode === '42501') return 'unauthorized';
  if (raw.includes('insufficient')) return 'insufficient_coins';
  if (raw.includes('not found')) return 'room_not_found';
  if (raw.includes('full')) return 'room_full';
  if (raw.includes('not your turn')) return 'not_your_turn';
  if (raw.includes('too fast') || raw.includes('rate')) return 'rate_limited';
  if (pgCode === '23505') return 'conflict';
  if (pgCode === '22P02') return 'invalid_input';

  return 'request_failed';
}

export async function readJsonWithLimit(
  req: Request,
  maxBytes = 16384
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; error: 'payload_too_large' }> {
  const raw = await req.text().catch(() => '');
  if (raw.length > maxBytes) {
    return { ok: false, error: 'payload_too_large' };
  }
  if (!raw) return { ok: true, body: {} };
  try {
    const parsed = JSON.parse(raw);
    return {
      ok: true,
      body: parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {},
    };
  } catch {
    return { ok: true, body: {} };
  }
}
