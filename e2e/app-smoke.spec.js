import { test, expect } from '@playwright/test';

const GAME_ROUTES = [
  { path: '/snake', heading: 'SNAKE' },
  { path: '/2048', heading: '2048' },
  { path: '/minesweeper', heading: 'MINESWEEPER' },
  { path: '/sudoku', heading: 'SUDOKU' },
  { path: '/solitaire', heading: 'SOLITAIRE' },
  { path: '/wordle', heading: 'WORDLE' },
  { path: '/path-to-doom', heading: 'PATH TO DOOM' },
  { path: '/ludo', heading: 'LUDO' },
  { path: '/dots-and-boxes', heading: 'DOTS & BOXES' },
  { path: '/chess', heading: 'CHESS' },
];

test('topbar audio settings dialog opens and closes cleanly', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto('/');
  const audioBtn = page.getByRole('button', { name: 'Audio settings' });
  await expect(audioBtn).toBeVisible();
  await audioBtn.click();
  await expect(page.getByRole('dialog', { name: 'Music and Sound Effects volume' })).toBeVisible();
  await audioBtn.click();
  await expect(page.getByRole('dialog', { name: 'Music and Sound Effects volume' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('all 10 game routes render without uncaught page errors', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  for (const route of GAME_ROUTES) {
    await page.goto(route.path);
    await expect(page.getByRole('heading', { name: new RegExp(route.heading, 'i') }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: /BACK TO ARENA/i }).first()).toBeVisible();
  }
  expect(errors).toEqual([]);
});
