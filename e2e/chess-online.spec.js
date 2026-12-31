import { test, expect } from '@playwright/test';

const GAME_TITLES = [
  'SNAKE',
  '2048',
  'MINESWEEPER',
  'SUDOKU',
  'SOLITAIRE',
  'LUDO',
  'DOTS & BOXES',
  'CHESS',
];

const E2E_URL = process.env.E2E_SUPABASE_URL;
const E2E_KEY = process.env.E2E_SUPABASE_PUBLISHABLE_KEY;
const USER1_EMAIL = process.env.E2E_USER1_EMAIL;
const USER1_PASSWORD = process.env.E2E_USER1_PASSWORD;
const USER2_EMAIL = process.env.E2E_USER2_EMAIL;
const USER2_PASSWORD = process.env.E2E_USER2_PASSWORD;

const hasLiveAuth = Boolean(
  E2E_URL && E2E_KEY && USER1_EMAIL && USER1_PASSWORD && USER2_EMAIL && USER2_PASSWORD
);

async function signInWithPassword(email, password) {
  const endpoint = `${E2E_URL.replace(/\/+$/, '')}/auth/v1/token?grant_type=password`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      apikey: E2E_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    throw new Error(`Password sign-in failed for ${email}: HTTP ${res.status}`);
  }
  return res.json();
}

function getStorageKey(supabaseUrl) {
  const ref = new URL(supabaseUrl).hostname.split('.')[0];
  return `sb-${ref}-auth-token`;
}

test('home hub renders all 10 game cards', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'GAMING ARENA' })).toBeVisible();
  for (const title of GAME_TITLES) {
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  }
});

test('SPA route /admin loads directly without 404', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.locator('.lock-card, .game-page-title')).toBeVisible();
});

test('SPA route /chess loads directly without 404', async ({ page }) => {
  await page.goto('/chess');
  await expect(page.getByRole('heading', { level: 1, name: /CHESS/i })).toBeVisible();
});

test('two browsers play an online chess match with realtime sync', async ({ browser }) => {
  test.skip(
    !hasLiveAuth,
    'Set E2E_SUPABASE_URL, E2E_SUPABASE_PUBLISHABLE_KEY, and E2E_USER1/2 credentials to run live online Chess E2E.'
  );

  const [session1, session2] = await Promise.all([
    signInWithPassword(USER1_EMAIL, USER1_PASSWORD),
    signInWithPassword(USER2_EMAIL, USER2_PASSWORD),
  ]);
  const storageKey = getStorageKey(E2E_URL);

  const ctx1 = await browser.newContext();
  const ctx2 = await browser.newContext();

  await ctx1.addInitScript(
    ({ k, v }) => localStorage.setItem(k, JSON.stringify(v)),
    { k: storageKey, v: session1 }
  );
  await ctx2.addInitScript(
    ({ k, v }) => localStorage.setItem(k, JSON.stringify(v)),
    { k: storageKey, v: session2 }
  );

  try {
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();

    await Promise.all([p1.goto('/chess'), p2.goto('/chess')]);

    // Player 1 creates an online room
    await p1.getByRole('button', { name: /ONLINE PVP/i }).click();
    await p1.getByRole('button', { name: /OPEN ONLINE LOBBY/i }).click();
    await p1.getByRole('button', { name: /CREATE ONLINE ROOM/i }).click();
    await expect(p1.getByText('WAITING FOR OPPONENT...')).toBeVisible({ timeout: 15000 });

    const codeLocator = p1.locator('div').filter({ hasText: /^[A-Z0-9]{6}$/ }).first();
    const roomCode = (await codeLocator.textContent())?.trim();
    expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);

    // Player 2 joins the same room code
    await p2.getByRole('button', { name: /ONLINE PVP/i }).click();
    await p2.getByRole('button', { name: /OPEN ONLINE LOBBY/i }).click();
    await p2.locator('input[placeholder="ROOM CODE"]').fill(roomCode);
    await p2.getByRole('button', { name: /^JOIN$/i }).click();

    // Both players see the active room banner and board
    await expect(p1.getByText(`ROOM ${roomCode}`)).toBeVisible({ timeout: 15000 });
    await expect(p2.getByText(`ROOM ${roomCode}`)).toBeVisible({ timeout: 15000 });

    // Determine who plays White
    const p1IsWhite = await p1.getByText(/YOU:\s*.*WHITE/).isVisible();
    const whitePage = p1IsWhite ? p1 : p2;
    const blackPage = p1IsWhite ? p2 : p1;

    // White plays e2 -> e4
    await whitePage.getByRole('button', { name: 'e2' }).click();
    await whitePage.getByRole('button', { name: 'e4' }).click();

    // Black receives the Realtime update and gets the turn
    await expect(blackPage.getByText(/YOUR TURN/i)).toBeVisible({ timeout: 15000 });

    // White resigns; both browsers show end-of-match modal
    whitePage.once('dialog', (dialog) => dialog.accept());
    await whitePage.getByRole('button', { name: /RESIGN/i }).click();
    await expect(whitePage.getByText('GAME OVER')).toBeVisible({ timeout: 15000 });
    await expect(blackPage.getByText('YOU WIN!')).toBeVisible({ timeout: 15000 });
  } finally {
    await Promise.all([ctx1.close(), ctx2.close()]);
  }
});