// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import SignInModal from './SignInModal';

afterEach(cleanup);

describe('SignInModal', () => {
  it('closes and starts Google OAuth on CONTINUE WITH GOOGLE', () => {
    const onGoogleSignIn = vi.fn();
    const onClose = vi.fn();
    render(<SignInModal onGoogleSignIn={onGoogleSignIn} onGuestSignIn={vi.fn()} onClose={onClose} />);

    expect(screen.getByText('GUEST MODE LIMITS')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'CONTINUE WITH GOOGLE' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onGoogleSignIn).toHaveBeenCalledTimes(1);
  });

  it('closes after successful guest sign-in and shows error on failure or rejection', async () => {
    const onClose = vi.fn();
    const onGuestSignIn = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Guest sign-in is currently disabled.' })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ ok: true });

    render(<SignInModal onGoogleSignIn={vi.fn()} onGuestSignIn={onGuestSignIn} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'PLAY AS GUEST' }));
    expect(await screen.findByText('Guest sign-in is currently disabled.')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'PLAY AS GUEST' }));
    expect(await screen.findByText('Could not start guest session. Please try again.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'PLAY AS GUEST' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('supports Escape key and close button when idle, and ignores Escape while busy', async () => {
    let resolveGuest;
    const guestPromise = new Promise((res) => {
      resolveGuest = res;
    });
    const onClose = vi.fn();
    render(<SignInModal onGoogleSignIn={vi.fn()} onGuestSignIn={() => guestPromise} onClose={onClose} />);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Close sign-in modal' }));
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'PLAY AS GUEST' }));
    expect(screen.getByRole('button', { name: 'STARTING GUEST...' })).toBeDisabled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);

    resolveGuest({ ok: true });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(3));
  });
});
