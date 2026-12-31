// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter } from 'react-router-dom';
import { saveLocalMatch, setGuestStorageMode } from '../../localMatchStorage';

vi.mock('../../supabaseClient', () => ({
  supabase: null,
  isSupabaseConfigured: false,
}));

vi.mock('../../soundEngine', () => ({
  playSound: vi.fn(),
}));

import ChessGame from './ChessGame';

describe('Bug 1.4: ChessGame threefold repetition', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    localStorage.clear();
    setGuestStorageMode(false);
  });

  it('detects threefold repetition after resuming saved move history', () => {
    saveLocalMatch('chess', 'u-local-1', {
      phase: 'PLAYING',
      mode: 'pvp',
      difficulty: 'medium',
      playerColor: 'w',
      colorChoice: 'w',
      fen: 'rnbqkb1r/pppppppp/5n2/8/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 6 4',
      lastMove: { from: 'g8', to: 'f6' },
      history: ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6'],
    });

    render(
      <MemoryRouter>
        <ChessGame currentUserId="u-local-1" />
      </MemoryRouter>
    );

    // 7th ply: White returns Nf3 -> Ng1
    fireEvent.click(screen.getByRole('button', { name: 'f3' }));
    fireEvent.click(screen.getByRole('button', { name: 'g1' }));

    // 8th ply: Black returns Nf6 -> Ng8 (3rd occurrence of starting position)
    fireEvent.click(screen.getByRole('button', { name: 'f6' }));
    fireEvent.click(screen.getByRole('button', { name: 'g8' }));

    expect(screen.getByText(/THREEFOLD REPETITION/i)).toBeInTheDocument();
  });

  it('detects threefold repetition across live moves from the starting position', () => {
    render(
      <MemoryRouter>
        <ChessGame currentUserId="u-local-2" />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /2P LOCAL/i }));
    fireEvent.click(screen.getByRole('button', { name: /START CHESS MATCH/i }));

    const sequence = [
      ['g1', 'f3'],
      ['g8', 'f6'],
      ['f3', 'g1'],
      ['f6', 'g8'],
      ['g1', 'f3'],
      ['g8', 'f6'],
      ['f3', 'g1'],
      ['f6', 'g8'],
    ];
    for (const [from, to] of sequence) {
      fireEvent.click(screen.getByRole('button', { name: from }));
      fireEvent.click(screen.getByRole('button', { name: to }));
    }

    expect(screen.getByText(/THREEFOLD REPETITION/i)).toBeInTheDocument();
  });
});
