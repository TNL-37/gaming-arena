// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, renderHook, act } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter } from 'react-router-dom';
import ResultModal from './ResultModal';
import { useCoinWallet } from '../useCoinWallet';

describe('ResultModal UI', () => {
  it('renders multiplayer podium rankings with 1st-place crown and triggers Play Again', () => {
    const onPlayAgain = vi.fn();
    render(
      <MemoryRouter>
        <ResultModal
          type="multi"
          title="MATCH COMPLETE!"
          subtitle="RED TAKES 1ST PLACE!"
          accentColor="#3b82f6"
          rankings={[
            { name: 'RED', color: '#f43f5e', isBot: false, detail: '4/4 HOME' },
            { name: 'GREEN', color: '#22c55e', isBot: true, detail: '2/4 HOME' },
          ]}
          onPlayAgain={onPlayAgain}
        />
      </MemoryRouter>
    );

    expect(screen.getByText('MATCH COMPLETE!')).toBeInTheDocument();
    expect(screen.getByText('RED TAKES 1ST PLACE!')).toBeInTheDocument();
    expect(screen.getAllByText(/RED/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/GREEN/)).toBeInTheDocument();
    expect(screen.getByText('4/4 HOME')).toBeInTheDocument();
    expect(screen.getByText(/BACK TO ARENA/i)).toBeInTheDocument();

    fireEvent.click(screen.getByText('PLAY AGAIN'));
    expect(onPlayAgain).toHaveBeenCalledTimes(1);
  });
});

describe('useCoinWallet Hook', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('starts at 1000 coins and deducts coins on spendCoins()', () => {
    const { result } = renderHook(() => useCoinWallet());
    expect(result.current.coins).toBe(1000);
    expect(result.current.nextRefillText).toBe('FULL');

    let ok;
    act(() => {
      ok = result.current.spendCoins(150);
    });

    expect(ok).toBe(true);
    expect(result.current.coins).toBe(850);
    expect(result.current.nextRefillText).toMatch(/^\+50 IN /);
  });
});