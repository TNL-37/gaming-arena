import { assert, assertEquals } from 'jsr:@std/assert';
import {
  PLAYER_SLOTS,
  SAFE_GLOBAL_INDICES,
  getMovableTokens,
  applyTokenMove,
  chooseBestBotToken,
  shouldAutoSelectToken,
} from './ludoRules.js';

Deno.test('PLAYER_SLOTS and SAFE_GLOBAL_INDICES have expected layout', () => {
  assertEquals(PLAYER_SLOTS.length, 4);
  assertEquals(PLAYER_SLOTS.map((s) => s.startIdx), [0, 13, 26, 39]);
  assert(SAFE_GLOBAL_INDICES.has(0));
  assert(SAFE_GLOBAL_INDICES.has(8));
  assert(SAFE_GLOBAL_INDICES.has(13));
  assert(!SAFE_GLOBAL_INDICES.has(1));
});

Deno.test('getMovableTokens enforces yard exit on 6 and no overshoot past 56', () => {
  assertEquals(getMovableTokens([-1, -1, -1, -1], 4), []);
  assertEquals(getMovableTokens([-1, -1, -1, -1], 6), [0, 1, 2, 3]);
  assertEquals(getMovableTokens([-1, 52, 54, 56], 4), [1]);
  assertEquals(getMovableTokens([-1, 52, 54, 56], 2), [1, 2]);
  assertEquals(getMovableTokens(null, 6), []);
});

Deno.test('applyTokenMove exits yard on 6 and grants extra turn without mutating input', () => {
  const players = [
    { slotId: 0, username: 'alice', tokens: [-1, -1, -1, -1] },
    { slotId: 2, username: 'bob', tokens: [-1, -1, -1, -1] },
  ];
  const res = applyTokenMove(players, 0, 0, 6);

  assertEquals(players[0].tokens[0], -1);
  assertEquals(res.nextPlayers[0].tokens[0], 0);
  assertEquals(res.extraTurn, true);
  assertEquals(res.captured, false);
  assertEquals(res.reachedHome, false);
  assertEquals(res.won, false);
});

Deno.test('applyTokenMove captures opponent on non-safe square and grants extra turn', () => {
  // Slot 0 step 1 => global 1 (not safe); Slot 1 step 40 => (13 + 40) % 52 = 1
  const players = [
    { slotId: 0, username: 'alice', tokens: [0, -1, -1, -1] },
    { slotId: 1, username: 'bob', tokens: [40, -1, -1, -1] },
  ];
  const res = applyTokenMove(players, 0, 0, 1);

  assertEquals(res.captured, true);
  assertEquals(res.capturedNames, ['bob']);
  assertEquals(res.nextPlayers[1].tokens[0], -1);
  assertEquals(res.extraTurn, true);
});

Deno.test('applyTokenMove does not capture on safe squares', () => {
  // Slot 0 step 8 => global 8 (safe); Slot 1 step 47 => (13 + 47) % 52 = 8
  const players = [
    { slotId: 0, username: 'alice', tokens: [5, -1, -1, -1] },
    { slotId: 1, username: 'bob', tokens: [47, -1, -1, -1] },
  ];
  const res = applyTokenMove(players, 0, 0, 3);

  assertEquals(res.captured, false);
  assertEquals(res.capturedNames, []);
  assertEquals(res.nextPlayers[1].tokens[0], 47);
  assertEquals(res.extraTurn, false);
});

Deno.test('applyTokenMove marks reachedHome and won when all tokens finish at 56', () => {
  const players = [
    { slotId: 0, username: 'alice', tokens: [56, 56, 56, 54] },
    { slotId: 2, username: 'bob', tokens: [0, -1, -1, -1] },
  ];
  const res = applyTokenMove(players, 0, 3, 2);

  assertEquals(res.nextPlayers[0].tokens, [56, 56, 56, 56]);
  assertEquals(res.reachedHome, true);
  assertEquals(res.won, true);
  assertEquals(res.extraTurn, true);
});

Deno.test('chooseBestBotToken prioritizes reaching home and capturing opponents', () => {
  const homePlayers = [
    { slotId: 0, username: 'bot', tokens: [54, 10, -1, -1] },
    { slotId: 2, username: 'opp', tokens: [0, -1, -1, -1] },
  ];
  assertEquals(chooseBestBotToken(homePlayers, 0, [0, 1], 2), 0);

  // Slot 0 step 0 + 1 => global 1 (captures Slot 1 at step 40 => (13 + 40) % 52 = 1)
  const capPlayers = [
    { slotId: 0, username: 'bot', tokens: [0, 10, -1, -1] },
    { slotId: 1, username: 'opp', tokens: [40, -1, -1, -1] },
  ];
  assertEquals(chooseBestBotToken(capPlayers, 0, [0, 1], 1), 0);
});

Deno.test('chooseBestBotToken prefers leaving yard on 6 over routine outer-track move', () => {
  const players = [
    { slotId: 0, username: 'bot', tokens: [-1, 2, -1, -1] },
    { slotId: 2, username: 'opp', tokens: [30, -1, -1, -1] },
  ];
  assertEquals(chooseBestBotToken(players, 0, [0, 1], 6), 0);
});

Deno.test('same-color group cannot be cut until equal or larger opposing group lands', () => {
  // Slot 0 step 0 + 1 => global 1 (not safe); Slot 1 pair at step 40 => (13 + 40) % 52 = 1
  const singleAttack = [
    { slotId: 0, username: 'alice', tokens: [0, -1, -1, -1] },
    { slotId: 1, username: 'bob', tokens: [40, 40, -1, -1] },
  ];
  const res1 = applyTokenMove(singleAttack, 0, 0, 1);
  assertEquals(res1.captured, false);
  assertEquals(res1.capturedCount, 0);
  assertEquals(res1.nextPlayers[1].tokens, [40, 40, -1, -1]);

  // Now Alice brings a 2nd pawn onto global 1 -> 2 vs 2 captures both Bob pawns
  const pairAttack = [
    { slotId: 0, username: 'alice', tokens: [1, 0, -1, -1] },
    { slotId: 1, username: 'bob', tokens: [40, 40, -1, -1] },
  ];
  const res2 = applyTokenMove(pairAttack, 0, 1, 1);
  assertEquals(res2.captured, true);
  assertEquals(res2.capturedCount, 2);
  assertEquals(res2.capturedNames, ['bob']);
  assertEquals(res2.nextPlayers[1].tokens, [-1, -1, -1, -1]);
  assertEquals(res2.extraTurn, true);
});

Deno.test('shouldAutoSelectToken matches single-move and identical-step cases', () => {
  assertEquals(shouldAutoSelectToken([0, -1, -1, -1], [0]), true);
  assertEquals(shouldAutoSelectToken([-1, -1, -1, -1], [0, 1, 2, 3]), true);
  assertEquals(shouldAutoSelectToken([10, 10, -1, -1], [0, 1]), true);
  assertEquals(shouldAutoSelectToken([0, -1, -1, -1], [0, 1, 2, 3]), false);
  assertEquals(shouldAutoSelectToken([5, 10, -1, -1], [0, 1]), false);
  assertEquals(shouldAutoSelectToken([5, 10, -1, -1], []), false);
});