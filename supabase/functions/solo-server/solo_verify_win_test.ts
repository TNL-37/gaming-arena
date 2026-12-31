import { assertEquals } from 'jsr:@std/assert';
import { createSeededRng, encodeDirectionRle } from '../_shared/seededRng.js';
import {
  MINE_DIFFS,
  verify2048Replay,
  verifyDotsReplay,
  verifyLudoReplay,
  verifyMinesweeperReplay,
  verifySnakeReplay,
  verifySolitaireReplay,
} from '../_shared/soloVerify.ts';
import { getMovableTokens, shouldAutoSelectToken, applyTokenMove } from '../_shared/ludoRules.js';
import { createSoloHandler, type SoloAdminClient } from './handler.ts';

function spawnTestFood(snake: { x: number; y: number }[], rng: () => number) {
  const occupied = new Set(snake.map((s) => `${s.x},${s.y}`));
  const empty: { x: number; y: number }[] = [];
  for (let x = 0; x < 20; x++) {
    for (let y = 0; y < 20; y++) {
      if (!occupied.has(`${x},${y}`)) empty.push({ x, y });
    }
  }
  return empty.length ? empty[Math.floor(rng() * empty.length)] : null;
}

Deno.test('Snake winning replay reaches >= 100 points and passes server verification', () => {
  const seed = 'snake-win-seed-2026';
  const rng = createSeededRng(seed);
  let snake = [{ x: 10, y: 10 }, { x: 9, y: 10 }, { x: 8, y: 10 }];
  let food = spawnTestFood(snake, rng);
  let score = 0;
  const dirs: string[] = [];
  const deltas: Record<string, { x: number; y: number }> = {
    U: { x: 0, y: -1 },
    D: { x: 0, y: 1 },
    L: { x: -1, y: 0 },
    R: { x: 1, y: 0 },
  };

  let ended = false;
  let lastDir = 'R';
  const step = (ch: string) => {
    if (ended) return;
    dirs.push(ch);
    lastDir = ch;
    const d = deltas[ch];
    const head = { x: snake[0].x + d.x, y: snake[0].y + d.y };
    if (head.x < 0 || head.x >= 20 || head.y < 0 || head.y >= 20) {
      ended = true;
      return;
    }
    const ate = food !== null && head.x === food.x && head.y === food.y;
    const bodyToCheck = ate ? snake : snake.slice(0, -1);
    if (bodyToCheck.some((seg) => seg.x === head.x && seg.y === head.y)) {
      ended = true;
      return;
    }
    snake = [head, ...snake];
    if (!ate) {
      snake.pop();
    } else {
      score += 10;
      food = spawnTestFood(snake, rng);
      if (food === null) ended = true;
    }
  };

  // Lead-in from (10,10) to (0,0) along the top edge
  for (let i = 0; i < 9 && score < 100 && !ended; i++) step('R');
  for (let i = 0; i < 10 && score < 100 && !ended; i++) step('U');
  for (let i = 0; i < 19 && score < 100 && !ended; i++) step('L');

  // Repeating 400-cell Hamiltonian cycle starting and ending at (0,0)
  const cycle: string[] = [];
  for (let i = 0; i < 19; i++) cycle.push('D');
  cycle.push('R');
  for (let x = 1; x <= 17; x += 2) {
    for (let i = 0; i < 18; i++) cycle.push('U');
    cycle.push('R');
    for (let i = 0; i < 18; i++) cycle.push('D');
    cycle.push('R');
  }
  for (let i = 0; i < 19; i++) cycle.push('U');
  for (let i = 0; i < 19; i++) cycle.push('L');

  for (let lap = 0; lap < 12 && score < 100 && !ended; lap++) {
    for (const ch of cycle) {
      if (score >= 100 || ended) break;
      step(ch);
    }
  }
  while (!ended) step(lastDir);

  const res = verifySnakeReplay(seed, { rle: encodeDirectionRle(dirs) });
  assertEquals(res.verified, true);
  assertEquals(res.won, true);
  assertEquals((res.score ?? 0) >= 100, true);
});

Deno.test('2048 real loss replay is verified with positive or zero score', () => {
  const seed = 'seed-2048-loss';
  const rng = createSeededRng(seed);
  const size = 4;
  const addTile = (b: number[][]): number[][] => {
    const empty: [number, number][] = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) if (b[r][c] === 0) empty.push([r, c]);
    }
    if (!empty.length) return b;
    const [r, c] = empty[Math.floor(rng() * empty.length)];
    const next = b.map((row) => [...row]);
    next[r][c] = rng() < 0.9 ? 2 : 4;
    return next;
  };
  const rot = (b: number[][]): number[][] => b[0].map((_, c) => b.map((row) => row[c]).reverse());
  const tryMove = (b: number[][], dir: 'L' | 'D' | 'R' | 'U') => {
    let cur = b.map((r) => [...r]);
    const rots = { L: 0, D: 1, R: 2, U: 3 }[dir];
    for (let i = 0; i < rots; i++) cur = rot(cur);
    let moved = false;
    const next = cur.map((row) => {
      const nz = row.filter((v) => v !== 0);
      const out: number[] = [];
      for (let i = 0; i < nz.length; i++) {
        if (i + 1 < nz.length && nz[i] === nz[i + 1]) {
          out.push(nz[i] * 2);
          i++;
        } else out.push(nz[i]);
      }
      while (out.length < size) out.push(0);
      if (out.some((v, idx) => v !== row[idx])) moved = true;
      return out;
    });
    let restored = next;
    for (let i = 0; i < (4 - rots) % 4; i++) restored = rot(restored);
    return { board: restored, moved };
  };

  let board = addTile(addTile(Array.from({ length: size }, () => Array(size).fill(0))));
  const moves: string[] = [];
  for (let i = 0; i < 2000; i++) {
    let chosen = false;
    for (const dir of ['L', 'D', 'R', 'U'] as const) {
      const r = tryMove(board, dir);
      if (r.moved) {
        moves.push(dir);
        board = addTile(r.board);
        chosen = true;
        break;
      }
    }
    if (!chosen) break;
  }

  const verified = verify2048Replay(seed, { moves: moves.join('') });
  assertEquals(verified.verified, true);
  assertEquals(verified.won, false);
});

Deno.test('Minesweeper full board clear winning replay passes verification', () => {
  const seed = 'mine-win-seed-1';
  const cfg = MINE_DIFFS.easy;
  const safeR = 4;
  const safeC = 4;
  const rng = createSeededRng(seed);
  const mines = Array.from({ length: cfg.rows }, () => Array(cfg.cols).fill(false));
  const safeSet = new Set<string>([`${safeR},${safeC}`]);
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      const nr = safeR + dr;
      const nc = safeC + dc;
      if (nr >= 0 && nr < cfg.rows && nc >= 0 && nc < cfg.cols) safeSet.add(`${nr},${nc}`);
    }
  }
  let placed = 0;
  let firstMine: [number, number] = [0, 0];
  while (placed < cfg.mines) {
    const r = Math.floor(rng() * cfg.rows);
    const c = Math.floor(rng() * cfg.cols);
    if (!mines[r][c] && !safeSet.has(`${r},${c}`)) {
      mines[r][c] = true;
      if (placed === 0) firstMine = [r, c];
      placed++;
    }
  }

  const actions: [string, number, number][] = [['f', firstMine[0], firstMine[1]]];
  for (let r = 0; r < cfg.rows; r++) {
    for (let c = 0; c < cfg.cols; c++) {
      if (!mines[r][c]) actions.push(['r', r, c]);
    }
  }
  const res = verifyMinesweeperReplay({ seed, difficulty: 'easy', safeR, safeC }, { actions });
  assertEquals(res.verified, true);
  assertEquals(res.won, true);
});

Deno.test('Solitaire validates draws/recycles and rejects self-column and invalid actions', () => {
  const twentyFiveDraws = Array.from({ length: 25 }, () => ['d']);
  assertEquals(verifySolitaireReplay('sol-2', { moves: twentyFiveDraws }).verified, false);
  assertEquals(verifySolitaireReplay('sol-2', { moves: [['tt', 0, 0, 0]] }).verified, false);
  assertEquals(verifySolitaireReplay('sol-2', { moves: [['zz']] }).verified, false);
});

Deno.test('Dots & Boxes 5x5 local_pvp complete replay passes verification', () => {
  const moves: [string, number, number][] = [];
  for (let r = 0; r <= 5; r++) {
    for (let c = 0; c < 5; c++) moves.push(['h', r, c]);
  }
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c <= 5; c++) moves.push(['v', r, c]);
  }
  const res = verifyDotsReplay(
    { seed: 'dots-pvp-1', gridSize: 5, playerCount: 2, botMask: [false, false], mode: 'local_pvp' },
    { moves }
  );
  assertEquals(res.verified, true);
  assertEquals(res.won, true);
});

Deno.test('Ludo 2p local_pvp full seeded replay passes verification', () => {
  const seed = 'ludo-win-seed-1';
  const rng = createSeededRng(seed);
  let players = [
    { slotId: 0, isBot: false, name: 'P1', tokens: [-1, -1, -1, -1] },
    { slotId: 2, isBot: false, name: 'P2', tokens: [-1, -1, -1, -1] },
  ];
  const humanChoices: number[] = [];
  let turnIdx = 0;
  let sixes = 0;
  for (let i = 0; i < 5000; i++) {
    const rolled = Math.floor(rng() * 6) + 1;
    if (rolled === 6 && sixes >= 2) {
      sixes = 0;
      turnIdx = (turnIdx + 1) % 2;
      continue;
    }
    const actor = players[turnIdx];
    const movable = getMovableTokens(actor.tokens, rolled) as number[];
    if (movable.length === 0) {
      sixes = 0;
      turnIdx = (turnIdx + 1) % 2;
      continue;
    }
    sixes = rolled === 6 ? sixes + 1 : 0;
    let tok: number;
    if (shouldAutoSelectToken(actor.tokens, movable)) {
      tok = movable[0];
    } else {
      tok = movable[0];
      humanChoices.push(tok);
    }
    const moved = applyTokenMove(players, turnIdx, tok, rolled);
    players = moved.nextPlayers;
    if (moved.won) break;
    if (!moved.extraTurn) {
      sixes = 0;
      turnIdx = (turnIdx + 1) % 2;
    }
  }
  const res = verifyLudoReplay(
    { seed, playerCount: 2, botMask: [false, false], mode: 'local_pvp' },
    { humanChoices }
  );
  assertEquals(res.verified, true);
  assertEquals(res.won, true);
});

Deno.test('solo-server handler covers sudoku_check mistakes, invalid inputs, and unverified loss', async () => {
  let ticket: Record<string, unknown> | null = null;
  const finishArgs: Record<string, unknown>[] = [];
  const admin: SoloAdminClient = {
    rpc: async (fn, args) => {
      if (fn === 'solo_start_game_session') {
        ticket = {
          id: 't-2',
          user_id: args.p_user_id,
          game_id: args.p_game_id,
          mode: args.p_mode,
          status: 'active',
          verification_data: args.p_verification_data,
        };
        return { data: { ok: true, ticket_id: 't-2', mode: args.p_mode, coins: 900 }, error: null };
      }
      if (fn === 'solo_sudoku_check') {
        const vd = (ticket?.verification_data || {}) as Record<string, unknown>;
        const puzzle = vd.puzzle as number[][];
        const solution = vd.solution as number[][];
        const r = Number(args.p_r);
        const c = Number(args.p_c);
        const num = Number(args.p_num);
        const mistakes = Number(vd.mistakes) || 0;
        const maxMistakes = Number(vd.maxMistakes) || 3;
        if (!ticket || ticket.status !== 'active' || puzzle[r]?.[c] !== 0) {
          return { data: { ok: false, error: 'invalid_cell' }, error: null };
        }
        if (mistakes >= maxMistakes) {
          return { data: { ok: false, error: 'game_over', mistakes, lost: true }, error: null };
        }
        if (num === solution[r][c]) {
          return { data: { ok: true, correct: true, mistakes, lost: false }, error: null };
        }
        const nextMistakes = mistakes + 1;
        ticket.verification_data = { ...vd, mistakes: nextMistakes };
        return { data: { ok: true, correct: false, mistakes: nextMistakes, lost: nextMistakes >= maxMistakes }, error: null };
      }
      if (fn === 'solo_finish_game_session') {
        finishArgs.push(args);
        return { data: { ok: true, payout: 0, coins: 900 }, error: null };
      }
      return { data: null, error: { message: 'unknown' } };
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: ticket, error: null }),
          }),
        }),
      }),
      update: (values) => ({
        eq: () => ({
          eq: () => ({
            eq: async () => {
              if (ticket && values.verification_data) ticket.verification_data = values.verification_data;
              return { error: null };
            },
          }),
        }),
      }),
    }),
  };

  const handler = createSoloHandler({
    getEnv: (k) => (k === 'SUPABASE_URL' ? 'https://x.test' : 'key'),
    createUserClient: () => ({
      auth: { getUser: async () => ({ data: { user: { id: 'u-1' } }, error: null }) },
    }),
    createAdminClient: () => admin,
    randomSeed: () => 'fixed-seed-0002',
  });

  const post = (body: unknown) =>
    handler(
      new Request('https://x.test/solo', {
        method: 'POST',
        headers: { Authorization: 'Bearer tok' },
        body: JSON.stringify(body),
      })
    );

  assertEquals((await post({ action: 'nope' })).status, 400);
  assertEquals((await post({ action: 'start', gameId: 'snake', mode: 'bad' })).status, 400);
  assertEquals(
    (await (await post({ action: 'start', gameId: 'minesweeper', mode: 'easy', meta: { safeR: 99, safeC: 0 } })).json()).error,
    'invalid_cell'
  );

  // Start Sudoku and test check correct + 3 wrong checks -> lost + 4th returns game_over
  await post({ action: 'start', gameId: 'sudoku', mode: 'easy' });
  const vData = ticket!.verification_data as { puzzle: number[][]; solution: number[][] };
  const r = vData.puzzle.findIndex((row) => row.includes(0));
  const c = vData.puzzle[r].indexOf(0);
  const ans = vData.solution[r][c];
  const wrong = (ans % 9) + 1;

  const okCheck = await (await post({ action: 'sudoku_check', ticketId: 't-2', r, c, num: ans })).json();
  assertEquals(okCheck.correct, true);
  for (let i = 1; i <= 3; i++) {
    const bad = await (await post({ action: 'sudoku_check', ticketId: 't-2', r, c, num: wrong })).json();
    assertEquals(bad.correct, false);
    assertEquals(bad.mistakes, i);
    assertEquals(bad.lost, i === 3);
  }
  const over = await (await post({ action: 'sudoku_check', ticketId: 't-2', r, c, num: wrong })).json();
  assertEquals(over.error, 'game_over');

  // Unverified loss allowed with p_verified = false
  const loss = await (await post({ action: 'finish', ticketId: 't-2', won: false })).json();
  assertEquals(loss.ok, true);
  assertEquals(finishArgs[0].p_verified, false);
  assertEquals(finishArgs[0].p_won, false);
});
