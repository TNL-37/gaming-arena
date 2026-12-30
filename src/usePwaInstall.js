import { useState, useEffect, useCallback } from 'react';

function checkIsStandalone() {
  if (typeof window === 'undefined') return false;
  const displayStandalone =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  const iosStandalone = window.navigator?.standalone === true;
  return Boolean(displayStandalone || iosStandalone);
}

function detectIos() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iphone|ipad|ipod/i.test(ua)) return true;
  // iPadOS reports MacIntel with touch points
  return navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints || 0) > 1;
}

function detectAndroid() {
  if (typeof navigator === 'undefined') return false;
  return /android/i.test(navigator.userAgent || '');
}

export async function shareGamingArena() {
  if (typeof window === 'undefined') return 'failed';
  const shareUrl = window.location.origin;
  const shareData = {
    title: 'Gaming Arena',
    text: 'Play 10 classic arcade games (Ludo, Chess, Snake, 2048, Minesweeper, Sudoku, Solitaire, Wordle, Path to Doom & Dots and Boxes)!',
    url: shareUrl,
  };

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share(shareData);
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled';
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(shareUrl);
      return 'copied';
    } catch {
      return 'failed';
    }
  }

  return 'failed';
}

export function usePwaInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [isStandalone, setIsStandalone] = useState(() => checkIsStandalone());
  const [isIos] = useState(() => detectIos());
  const [isAndroid] = useState(() => detectAndroid());

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const onBeforeInstall = (e) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    const onInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    const mediaQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(display-mode: standalone)')
        : null;
    const onDisplayChange = (e) => {
      setIsStandalone(Boolean(e.matches || window.navigator?.standalone === true));
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    if (mediaQuery?.addEventListener) {
      mediaQuery.addEventListener('change', onDisplayChange);
    } else if (mediaQuery?.addListener) {
      mediaQuery.addListener(onDisplayChange);
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
      if (mediaQuery?.removeEventListener) {
        mediaQuery.removeEventListener('change', onDisplayChange);
      } else if (mediaQuery?.removeListener) {
        mediaQuery.removeListener(onDisplayChange);
      }
    };
  }, []);

  const promptInstall = useCallback(async () => {
    if (!deferredPrompt) return 'unavailable';
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      setDeferredPrompt(null);
      return choice?.outcome === 'accepted' ? 'accepted' : 'dismissed';
    } catch {
      setDeferredPrompt(null);
      return 'failed';
    }
  }, [deferredPrompt]);

  return {
    isStandalone,
    isIos,
    isAndroid,
    canPromptInstall: Boolean(deferredPrompt),
    promptInstall,
  };
}