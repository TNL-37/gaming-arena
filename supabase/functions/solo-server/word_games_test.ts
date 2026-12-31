import {
  isValidSoloGameMode,
  pickPathToDoomPuzzle,
  verifyPathToDoomReplay,
  verifyWordleState,
} from '../_shared/soloVerify.ts';
import { getShortestPathToDoom } from '../_shared/pathToDoomRules.js';
import { createSoloHandler, type SoloAdminClient, type SoloUserClient } from './handler.ts';

function assertEq(actual: unknown, expected: unknown, label: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}

function assertOk(cond: unknown, label: string) {
  if (!cond) throw new Error(`Assertion failed: ${label}`);
}

function makeMockHandler() {
  const tickets = new Map<
    string,
    { id: string; user_id: string; game_id: string; mode: string; status: string; verification_data: Record<string, unknown> }
  >();
  let nextId = 1;
  let lastFinishArgs: Record<string, unknown> | null = null;

  const userClient: SoloUserClient = {
    auth: {
      getUser: () => Promise.resolve({ data: { user: { id: 'user-1' } }, error: null }),
    },
  };

  const adminClient: SoloAdminClient = {
    rpc: (fn, args) => {
      if (fn === 'solo_start_game_session') {
        const id = `ticket-${nextId++}`;
        tickets.set(id, {
          id,
          user_id: String(args.p_user_id),
          game_id: String(args.p_game_id),
          mode: String(args.p_mode),
          status: 'active',
          verification_data: (args.p_verification_data || {}) as Record<string, unknown>,
        });
        return Promise.resolve({
          data: { ok: true, ticket_id: id, mode: args.p_mode, entry_cost: 100, coins: 900 },
          error: null,
        });
      }
      if (fn === 'solo_wordle_guess') {
        const t = tickets.get(String(args.p_ticket_id));
        if (!t || t.user_id !== String(args.p_user_id) || t.status !== 'active' || t.game_id !== 'wordle') {
          return Promise.resolve({ data: { ok: false, error: 'invalid_or_used_ticket' }, error: null });
        }
        const vd = t.verification_data;
        const guesses = Array.isArray(vd.guesses) ? [...vd.guesses] : [];
        const maxAttempts = Number(vd.maxAttempts) || 6;
        if (Boolean(vd.finished) || guesses.length >= maxAttempts) {
          return Promise.resolve({ data: { ok: false, error: 'game_over', lost: !vd.won }, error: null });
        }
        const g = String(args.p_guess || '').toLowerCase();
        const target = String(vd.target || '').toLowerCase();
        const states = Array(5).fill('absent');
        const counts: Record<string, number> = {};
        for (let i = 0; i < 5; i++) {
          if (g[i] === target[i]) states[i] = 'correct';
          else counts[target[i]] = (counts[target[i]] || 0) + 1;
        }
        for (let i = 0; i < 5; i++) {
          if (states[i] !== 'correct' && counts[g[i]] > 0) {
            states[i] = 'present';
            counts[g[i]] -= 1;
          }
        }
        guesses.push({ guess: g, states });
        const won = states.every((st) => st === 'correct');
        const lost = !won && guesses.length >= maxAttempts;
        t.verification_data = { ...vd, guesses, won, finished: won || lost };
        return Promise.resolve({
          data: {
            ok: true,
            guess: g,
            states,
            guessesCount: guesses.length,
            won,
            lost,
            ...(lost ? { answer: target } : {}),
          },
          error: null,
        });
      }
      if (fn === 'solo_finish_game_session') {
        lastFinishArgs = { ...args };
        const t = tickets.get(String(args.p_ticket_id));
        if (t) t.status = args.p_won ? 'won' : 'lost';
        return Promise.resolve({
          data: { ok: true, mode: t?.mode || 'simple', trophies: args.p_won ? 10 : 0 },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: { message: `unexpected rpc ${fn}` } });
    },
    from: (_table) => ({
      select: (_cols) => ({
        eq: (_c1, idVal) => ({
          eq: (_c2, uidVal) => ({
            maybeSingle: () => {
              const t = tickets.get(String(idVal));
              if (!t || t.user_id !== String(uidVal)) {
                return Promise.resolve({ data: null, error: null });
              }
              return Promise.resolve({ data: { ...t }, error: null });
            },
          }),
        }),
      }),
      update: (values) => ({
        eq: (_c1, idVal) => ({
          eq: (_c2, uidVal) => ({
            eq: (_c3, statusVal) => {
              const t = tickets.get(String(idVal));
              if (t && t.user_id === String(uidVal) && t.status === String(statusVal)) {
                if (values.verification_data && typeof values.verification_data === 'object') {
                  t.verification_data = values.verification_data as Record<string, unknown>;
                }
              }
              return Promise.resolve({ error: null });
            },
          }),
        }),
      }),
    }),
  };

  const handler = createSoloHandler({
    getEnv: (k) =>
      k === 'SUPABASE_URL'
        ? 'https://example.supabase.co'
        : k === 'SUPABASE_ANON_KEY'
          ? 'anon-key'
          : k === 'DAILY_SEED_SECRET'
            ? 'test-daily-seed-secret-word-games'
            : 'service-key',
    createUserClient: () => userClient,
    createAdminClient: () => adminClient,
    randomSeed: () => 'fixed-seed-word-games-01',
    now: () => new Date('2026-12-31T00:00:00Z'),
  });

  const post = async (payload: Record<string, unknown>) => {
    const req = new Request('https://example.supabase.co/functions/v1/solo-server', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-token',
        'Content-Type': 'application/json',
        Origin: 'https://gaming-arena-pro.vercel.app',
      },
      body: JSON.stringify(payload),
    });
    const res = await handler(req);
    const json = (await res.json()) as Record<string, unknown>;
    return { status: res.status, json };
  };

  return { tickets, post, getLastFinishArgs: () => lastFinishArgs };
}

Deno.test('wordle & path-to-doom modes and pure verifiers', () => {
  assertEq(isValidSoloGameMode('wordle', 'simple'), true, 'wordle simple');
  assertEq(isValidSoloGameMode('wordle', 'daily'), true, 'wordle daily');
  assertEq(isValidSoloGameMode('wordle', 'hard'), false, 'wordle hard invalid');
  assertEq(isValidSoloGameMode('path-to-doom', 'simple'), true, 'doom simple');
  assertEq(isValidSoloGameMode('path-to-doom', 'daily'), true, 'doom daily');
  assertEq(isValidSoloGameMode('path-to-doom', 'hard'), false, 'doom hard invalid');

  assertEq(
    verifyWordleState({
      target: 'apple',
      guesses: [{ guess: 'crane' }, { guess: 'apple' }],
      maxAttempts: 6,
    }),
    { verified: true, won: true, score: 2 },
    'wordle win verify'
  );
  assertEq(
    verifyWordleState({
      target: 'apple',
      guesses: ['crane', 'slate', 'adieu', 'house', 'mouse', 'world'],
      maxAttempts: 6,
    }),
    { verified: true, won: false, score: 6 },
    'wordle loss verify'
  );

  const p = pickPathToDoomPuzzle('daily', '', '2026-12-31');
  const shortest = getShortestPathToDoom(p.startWord);
  assertOk(Array.isArray(shortest) && shortest.length >= 4, 'shortest path exists');
  assertEq(
    verifyPathToDoomReplay(p, { steps: shortest }),
    { verified: true, won: true, score: shortest!.length - 1 },
    'doom win verify'
  );
  assertEq(
    verifyPathToDoomReplay(p, { steps: [p.startWord, p.startWord] }).verified,
    false,
    'doom rejects repeat'
  );
  assertEq(
    verifyPathToDoomReplay(p, { steps: [p.startWord, 'doom'] }).verified,
    false,
    'doom rejects jump'
  );
});

Deno.test('solo-server hides Wordle target, validates guesses, and reveals answer on loss', async () => {
  const { tickets, post, getLastFinishArgs } = makeMockHandler();

  const started = await post({
    action: 'start',
    gameId: 'wordle',
    mode: 'daily',
    meta: { dateKey: '2026-12-31' },
  });
  assertEq(started.status, 200, 'wordle start status');
  assertEq(started.json.ok, true, 'wordle start ok');
  assertEq(started.json.target, undefined, 'wordle target must never leak on start');
  assertEq(started.json.wordLength, 5, 'wordle wordLength');
  assertEq(started.json.maxAttempts, 6, 'wordle maxAttempts');

  const ticketId = String(started.json.ticket_id);
  const target = String(tickets.get(ticketId)?.verification_data.target || '');
  assertOk(/^[a-z]{5}$/.test(target), 'server stored 5-letter target');

  const bad = await post({ action: 'wordle_guess', ticketId, guess: 'zzzzz' });
  assertEq(bad.status, 400, 'invalid guess status');
  assertEq(bad.json.error, 'invalid_word', 'invalid guess error');

  const winGuess = await post({ action: 'wordle_guess', ticketId, guess: target });
  assertEq(winGuess.status, 200, 'win guess status');
  assertEq(winGuess.json.won, true, 'win guess won');
  assertEq(winGuess.json.states, ['correct', 'correct', 'correct', 'correct', 'correct'], 'win states');

  const winFinish = await post({ action: 'finish', ticketId, won: true, replay: { guesses: [target] } });
  assertEq(winFinish.status, 200, 'win finish status');
  assertEq(getLastFinishArgs()?.p_won, true, 'finish p_won true');
  assertEq(getLastFinishArgs()?.p_verified, true, 'finish p_verified true');

  const started2 = await post({ action: 'start', gameId: 'wordle', mode: 'simple' });
  const t2 = String(started2.json.ticket_id);
  const target2 = String(tickets.get(t2)?.verification_data.target || '');
  const misses = ['crane', 'slate', 'adieu', 'audio', 'house', 'mouse', 'world']
    .filter((w) => w !== target2)
    .slice(0, 6);
  let lastGuess: { status: number; json: Record<string, unknown> } | null = null;
  for (const m of misses) {
    lastGuess = await post({ action: 'wordle_guess', ticketId: t2, guess: m });
  }
  assertEq(lastGuess?.status, 200, '6th miss status');
  assertEq(lastGuess?.json.lost, true, '6th miss lost');
  assertEq(lastGuess?.json.answer, target2, '6th miss reveals answer');
});

Deno.test('solo-server verifies Path to Doom ladder replay and rejects invalid steps', async () => {
  const { post, getLastFinishArgs } = makeMockHandler();

  const started = await post({ action: 'start', gameId: 'path-to-doom', mode: 'simple' });
  assertEq(started.status, 200, 'doom start status');
  assertEq(started.json.ok, true, 'doom start ok');
  const ticketId = String(started.json.ticket_id);
  const startWord = String(started.json.startWord || '');
  const shortest = getShortestPathToDoom(startWord);
  assertOk(Array.isArray(shortest) && shortest.length >= 4, 'doom shortest exists');

  const spoofed = await post({
    action: 'finish',
    ticketId,
    won: true,
    replay: { steps: [startWord, 'zzzz'] },
  });
  assertEq(spoofed.status, 400, 'spoofed doom status');
  assertEq(spoofed.json.error, 'invalid_replay', 'spoofed doom error');

  const finished = await post({
    action: 'finish',
    ticketId,
    won: true,
    replay: { steps: shortest },
  });
  assertEq(finished.status, 200, 'valid doom finish status');
  assertEq(getLastFinishArgs()?.p_won, true, 'doom p_won true');
  assertEq(getLastFinishArgs()?.p_verified, true, 'doom p_verified true');
  assertEq(getLastFinishArgs()?.p_score, shortest!.length - 1, 'doom p_score');
});
