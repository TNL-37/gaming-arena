import { describe, it, expect, vi, afterEach } from 'vitest';
import { Chess } from 'chess.js';
import {
  DIFFICULTY_LEVELS,
  evaluateBoard,
  chooseBestChessMove,
  getChessStatus,
} from './chessEngine';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('chessEngine', () => {
  it('evaluates the starting position as balanced (0)', () => {
    const chess = new Chess();
    expect(evaluateBoard(chess)).toBe(0);
    expect(getChessStatus(chess)).toEqual({ isOver: false, winner: null, reason: '' });
  });

  it('detects checkmate and scores it decisively for the winner', () => {
    const whiteMated = new Chess('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3');
    expect(evaluateBoard(whiteMated)).toBe(-99999);
    const status = getChessStatus(whiteMated);
    expect(status.isOver).toBe(true);
    expect(status.winner).toBe('b');
    expect(status.reason).toContain('BLACK WINS');

    const blackMated = new Chess('rnbqkbnr/ppppp2p/5p2/6p1/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 3');
    blackMated.move('Qh5');
    expect(evaluateBoard(blackMated)).toBe(99999);
    const bStatus = getChessStatus(blackMated);
    expect(bStatus.isOver).toBe(true);
    expect(bStatus.winner).toBe('w');
    expect(bStatus.reason).toContain('WHITE WINS');
  });

  it('detects stalemate and evaluates it as 0', () => {
    const stalemate = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
    expect(evaluateBoard(stalemate)).toBe(0);
    const status = getChessStatus(stalemate);
    expect(status.isOver).toBe(true);
    expect(status.winner).toBe('draw');
    expect(status.reason).toBe('STALEMATE \u2014 DRAW!');
  });

  it('detects insufficient material draw', () => {
    const kvk = new Chess('8/8/8/4k3/8/8/4K3/8 w - - 0 1');
    expect(evaluateBoard(kvk)).toBe(0);
    const status = getChessStatus(kvk);
    expect(status.isOver).toBe(true);
    expect(status.winner).toBe('draw');
    expect(status.reason).toBe('INSUFFICIENT MATERIAL \u2014 DRAW!');
  });

  it('detects threefold repetition draw', () => {
    const chess = new Chess();
    ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8'].forEach((m) => chess.move(m));
    expect(chess.isThreefoldRepetition()).toBe(true);
    expect(evaluateBoard(chess)).toBe(0);
    const status = getChessStatus(chess);
    expect(status.isOver).toBe(true);
    expect(status.winner).toBe('draw');
    expect(status.reason).toBe('THREEFOLD REPETITION \u2014 DRAW!');
  });

  it('detects 50-move rule draw', () => {
    const fifty = new Chess('8/8/8/8/3k4/8/4R3/4K3 w - - 100 60');
    expect(fifty.isDraw()).toBe(true);
    expect(evaluateBoard(fifty)).toBe(0);
    const status = getChessStatus(fifty);
    expect(status.isOver).toBe(true);
    expect(status.winner).toBe('draw');
    expect(status.reason).toBe('50-MOVE DRAW!');
  });

  it('handles castling legality and evaluates a castled position cleanly', () => {
    const chess = new Chess('r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1');
    const move = chess.move('O-O');
    expect(move).not.toBeNull();
    expect(move.flags).toContain('k');
    expect(evaluateBoard(chess)).toBeGreaterThan(0);
  });

  it('chooses pawn promotion when available', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    const move = chooseBestChessMove('7k/4P3/8/8/8/8/8/4K3 w - - 0 1', 'medium');
    expect(move).not.toBeNull();
    expect(move.promotion).toBe('q');
  });

  it('finds mate in 1 on hard difficulty', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    const move = chooseBestChessMove('6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1', 'hard');
    expect(move).not.toBeNull();
    expect(move.san).toBe('Re8#');
  });

  it('returns null when no legal moves exist and respects difficulty configs', () => {
    expect(Object.keys(DIFFICULTY_LEVELS)).toEqual(['easy', 'medium', 'hard']);
    const checkmatedFen = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
    expect(chooseBestChessMove(checkmatedFen, 'easy')).toBeNull();
  });
});