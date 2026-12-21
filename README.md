# Gaming Arena

[![CI](https://github.com/TNL-37/gaming-arena/actions/workflows/ci.yml/badge.svg)](https://github.com/TNL-37/gaming-arena/actions/workflows/ci.yml)

A full-stack retro arcade web app built with **React 19**, **React Router 7**, **Vite 8**, and **Supabase** (Auth, PostgreSQL RLS, Realtime, `pg_cron`, and Deno Edge Functions).

## Features

### Multiplayer & Social
* **Chess:** Ranked Elo matchmaking queue (`RANKED QUEUE`) with widening Elo bands (`±150` -> `±300` -> `±500` -> `Any Elo` over 3 minutes), live searcher counts, and a 3-minute retry/go-back popup. Private Chess rooms (`PRIVATE ROOM`) remain unranked with room codes and direct friend invites.
* **Ludo & Dots and Boxes:** Public (ranked) and Private (unranked) lobbies with host **`START MATCH`** buttons, guest **`LEAVE ROOM`** flow, live format/seat badges (`5x5`/`7x7`/`9x9 GRID`, `2P/3P/4P LUDO`), **`RANDOM JOIN`**, and **5-minute waiting-room inactivity auto-close** via `pg_cron`.
* **Friends & Invites:** Friend requests, live online / in-game presence, direct room invites, popup invite cards, and an invite notification chime.
* **In-Game Chat & Moderation:** Floating bottom-left room chat (`RoomChat`) for waiting rooms and active/finished online matches with 8 one-tap quick-chat presets, short text messaging (160 chars), unread badge, and mute toggle.
  * Server-side profanity filter (`supabase/functions/_shared/profanity.ts`) with normalization for spacing, symbols, repeating letters, and common leetspeak.
  * **3-strike system:** Warnings `1/3` and `2/3` block the message with a popup; strike `3/3` auto-bans the account, cancels open waiting rooms/invites/queue entries, and shows a **Request Recovery** appeal form (`ban_appeals`) that emails the admin via Resend.
* **Offline & Turn Protection:** Realtime Presence + 15s server heartbeat with a **60-second disconnect grace period** for manual `claim_disconnect` wins, turn timeouts, and Chess clock flag-falls.

### Single-Player & Arcade Economy
* Minesweeper, Snake, Solitaire, Sudoku, and 2048 alongside local/vs-Bot Chess, Dots & Boxes, and Ludo.
* Coin wallet with automatic timed refills, daily login streak, win streak multipliers, leaderboards, and Web Audio retro SFX/music sliders.

### Admin Dashboard (`/admin`)
* User stats, coin/streak tracking, open rooms management, blocked username rules, feedback reports, and ban/unban controls (`admin_set_ban` resets chat warnings to `0` and marks pending appeals `accepted` on unban).

## Tech Stack
* **Frontend:** React 19, React Router 7, Vite 8, `vite-plugin-pwa`
* **Backend:** Supabase (PostgreSQL + RLS, Auth, Realtime, `pg_cron`, Deno Edge Functions)
* **Edge Functions:**
  * `chess-server` — room creation/join/cancel, moves, timeouts/disconnect claims, Elo matchmaking queue (`queue_join`, `queue_heartbeat`, `queue_cancel`)
  * `dots-server` & `ludo-server` — room lifecycle (`create`, `join`, `start`, `leave`, `cancel`, `check_expiry`), server-validated moves, timeouts/disconnect claims
  * `chat-server` — quick-chat/text validation, profanity 3-strike enforcement, and ban recovery appeal email delivery
* **Database Migrations:** `20260101000001` through `20260101000020`

## Testing & CI
GitHub Actions (`.github/workflows/ci.yml`) runs three jobs:
* **`verify`:** `oxlint`, Vitest unit/hook suite with v8 coverage (**54 tests — 91.92% statements / 94.53% lines**), Vite build, and Playwright E2E smoke tests.
* **`deno-tests`:** Edge Function shared logic tests.
* **`db-tests`:** pgTAP database schema, RLS, and RPC suites (pinned Supabase CLI `3.7.0`).

## Local Development

```bash
npm install
npm run lint
npm run test:coverage
npm run build
```