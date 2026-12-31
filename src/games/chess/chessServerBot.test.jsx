// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../supabaseClient', () => ({
  supabase: null,
  isSupabaseConfigured: false,
}));

vi.mock('../../soundEngine', () => ({
  playSound: vi.fn(),
}));

import ChessGame from './ChessGame';

describe('Phase 1.1: ChessGame server-authoritative bot mode', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    localStorage.clear();
  });

  it('routes bot moves through solo-server and syncs on stale_state', async () => {
    const onStartSession = vi.fn().mockResolvedValue({
      ok: true,
      ticketId: 't-srv-1',
      mode: 'bot_medium',
      playerColor: 'w',
      difficulty: 'medium',
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      history: [],
      ply: 0,
      lastMove: null,
      botMove: null,
    });
    const onSoloServerAction = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
        history: ['e4', 'e5'],
        ply: 2,
        lastMove: { from: 'e7', to: 'e5' },
        playerMove: { from: 'e2', to: 'e4', san: 'e4' },
        botMove: { from: 'e7', to: 'e5', san: 'e5' },
        result: null,
        playerColor: 'w',
      })
      .mockResolvedValueOnce({
        ok: false,
        error: 'stale_state',
        fen: 'rnbqkbnr/pppp1ppp/8/4p3/3PP3/8/PPP2PPP/RNBQKBNR b KQkq - 0 2',
        history: ['e4', 'e5', 'd4'],
        ply: 3,
        lastMove: { from: 'd2', to: 'd4' },
        result: null,
        playerColor: 'w',
      });

    render(
      <MemoryRouter>
        <ChessGame
          currentUserId="u-srv-1"
          onStartSession={onStartSession}
          onSoloServerAction={onSoloServerAction}
          onMatchEnd={vi.fn()}
        />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /START CHESS MATCH/i }));
    await waitFor(() => {
      expect(onStartSession).toHaveBeenCalledWith('bot_medium', { colorChoice: 'w' });
    });

    fireEvent.click(screen.getByRole('button', { name: 'e2' }));
    fireEvent.click(screen.getByRole('button', { name: 'e4' }));

    await waitFor(() => {
      expect(onSoloServerAction).toHaveBeenCalledWith({
        action: 'chess_move',
        ticketId: 't-srv-1',
        expectedPly: 0,
        from: 'e2',
        to: 'e4',
        promotion: 'q',
      });
      expect(screen.getByText('e5')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'd2' }));
    fireEvent.click(screen.getByRole('button', { name: 'd4' }));

    await waitFor(() => {
      expect(screen.getByText(/Board resynced with server/i)).toBeInTheDocument();
      expect(screen.getByText(/2\.\s*d4/)).toBeInTheDocument();
    });
  });

  it('settles server-verified win when solo-server returns checkmate result', async () => {
    const onMatchEnd = vi.fn();
    const onStartSession = vi.fn().mockResolvedValue({
      ok: true,
      ticketId: 't-srv-2',
      mode: 'bot_easy',
      playerColor: 'w',
      difficulty: 'easy',
      fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4',
      history: ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6'],
      ply: 6,
      lastMove: { from: 'g8', to: 'f6' },
      botMove: null,
    });
    const onSoloServerAction = vi.fn().mockResolvedValue({
      ok: true,
      fen: 'r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4',
      history: ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#'],
      ply: 7,
      lastMove: { from: 'h5', to: 'f7' },
      playerMove: { from: 'h5', to: 'f7', san: 'Qxf7#' },
      botMove: null,
      result: { isOver: true, winner: 'w', reason: 'CHECKMATE! WHITE WINS!' },
      playerColor: 'w',
    });

    render(
      <MemoryRouter>
        <ChessGame
          currentUserId="u-srv-2"
          onStartSession={onStartSession}
          onSoloServerAction={onSoloServerAction}
          onMatchEnd={onMatchEnd}
        />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /START CHESS MATCH/i }));
    await waitFor(() => {
      expect(screen.getByText('Nf6')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'h5' }));
    fireEvent.click(screen.getByRole('button', { name: 'f7' }));

    await waitFor(() => {
      expect(onMatchEnd).toHaveBeenCalledWith(true, null, {
        history: ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#'],
      });
    });
  });
});
