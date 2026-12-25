// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, renderHook, act, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ResultModal from './components/ResultModal';
import { useCoinWallet } from './useCoinWallet';
import { REFILL_INTERVAL_MS } from './walletEngine';
import { setSoundEphemeral, setSoundMuted, getSoundSnapshot } from './soundEngine';

afterEach(cleanup);

describe('ResultModal additional branches', () => {
  it('calls custom onBackToArena when provided', () => {
    const onBackToArena = vi.fn();
    render(
      <MemoryRouter>
        <ResultModal
          type="lose"
          title="DEFEAT"
          subtitle="TRY AGAIN"
          onPlayAgain={vi.fn()}
          onBackToArena={onBackToArena}
        />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByText(/BACK TO ARENA/i));
    expect(onBackToArena).toHaveBeenCalledTimes(1);
  });

  it('navigates home on default BACK TO ARENA in draw mode', () => {
    render(
      <MemoryRouter initialEntries={['/chess']}>
        <Routes>
          <Route path="/" element={<div>HOME PAGE</div>} />
          <Route
            path="/chess"
            element={<ResultModal type="draw" title="DRAW" subtitle="STALEMATE" onPlayAgain={vi.fn()} />}
          />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(screen.getByText(/BACK TO ARENA/i));
    expect(screen.getByText('HOME PAGE')).toBeInTheDocument();
  });
});

describe('Guest mode guards (useCoinWallet & soundEngine)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T00:00:00Z'));
  });

  afterEach(() => {
    setSoundEphemeral(false);
    setSoundMuted(false);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('pauses background refill timer when useCoinWallet({ paused: true })', () => {
    const { result } = renderHook(() => useCoinWallet({ paused: true }));
    act(() => {
      result.current.spendCoins(200);
    });
    expect(result.current.coins).toBe(800);

    act(() => {
      vi.advanceTimersByTime(2 * REFILL_INTERVAL_MS);
    });
    expect(result.current.coins).toBe(800);
  });

  it('skips localStorage writes when soundEngine ephemeral mode is enabled', () => {
    setSoundEphemeral(true);
    const setSpy = vi.spyOn(Storage.prototype, 'setItem');
    setSoundMuted(true);
    expect(getSoundSnapshot().muted).toBe(true);
    expect(setSpy).not.toHaveBeenCalled();
  });
});
