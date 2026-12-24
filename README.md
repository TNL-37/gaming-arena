# Gaming Arena

[![CI](https://github.com/TNL-37/gaming-arena/actions/workflows/ci.yml/badge.svg)](https://github.com/TNL-37/gaming-arena/actions/workflows/ci.yml)

A full-stack retro arcade web app built with **React 19**, **React Router 7**, **Vite 8**, and **Supabase** (Auth, PostgreSQL RLS, Realtime, `pg_cron`, and Deno Edge Functions).

**Play live:** https://gaming-arena-pro.vercel.app

## Features

### Multiplayer & Social
* **Chess:** Ranked Elo matchmaking queue (`RANKED QUEUE`) with widening Elo bands (`±150` -> `±300` -> `±500` -> `Any Elo` over 3 minutes), live searcher counts, and a 3-minute retry/go-back popup. Private Chess rooms (`PRIVATE ROOM`) remain unranked with room codes and direct friend invites.
* **Ludo & Dots and Boxes:** Public (ranked) and Private (unranked) lobbies with host **`START MATCH`** buttons, guest **`LEAVE ROOM`** flow, live format/seat badges (`5x5`/`7x7`/`9x9 GRID`, `2P/3P/4P LUDO`), **`RANDOM JOIN`**, and **5-minute waiting-room inactivity auto-close** via `pg_cron`.
* **Friends & Invites:** Friend requests, live online / in-game presence, direct room invites, popup invite cards, and an invite notification chime.
* **In-Game Chat & Moderation:** Floating bottom-left room chat (`RoomChat`) for waiting rooms and active/finished online matches with 8 one-tap quick-chat presets, short text messaging (160 chars), unread badge, and mute toggle.
  * Server-side profanity filter (`supabase/functions/_shared/profanity.ts`) normalizing spacing, symbols, repeating letters, zero-width characters, accents, and common leetspeak.
  * **3-strike system:** Warnings `1/3` and `2/3` block the message with a popup; strike `3/3` auto-bans the account, cancels open waiting rooms/invites/queue entries, and displays a **Request Recovery** appeal form (`ban_appeals`) that emails the admin via Resend.
* **Offline & Turn Protection:** Realtime Presence + 15s server heartbeat with a **60-second disconnect grace period** for manual `claim_disconnect` wins, turn timeouts, and Chess clock flag-falls.
* **Rejoin, Exit & Filter Updates:** Tightened room rejoin and exit confirmations across Chess, Ludo, and Dots & Boxes, plus expanded server-side profanity filtering.

### Single-Player & Arcade Economy
* Minesweeper (per-mode best times), Snake (per-mode survival times/scores), Solitaire, Sudoku (3-mistake loss), and 2048 alongside local/vs-Bot Chess, Dots & Boxes, and Ludo (Ludo King rules, dice tumble, non-merging SVG pawns, and 4-color `HOME` center with celebration animation and persistent finished pawns).
* Coin wallet with automatic timed refills, daily login streak, win streak multipliers, leaderboards, and Web Audio retro SFX/music sliders.

### Admin Dashboard (`/admin`)
* User stats, coin/streak tracking, open rooms management, blocked username rules, feedback reports, and ban/unban controls (`admin_set_ban` resets chat warnings to `0` and marks pending appeals `accepted` on unban).

### Mobile, PWA & Android App
* **Installable PWA:** In-app install/share modal (`InstallAppModal` / `usePwaInstall`) with standalone home-screen support via `vite-plugin-pwa`.
* **Mobile & Touch Controls:** Safe-area layout (`viewport-fit=cover`), live swipe controls for Snake and 2048 with the D-pad hidden on touch-only devices, single-finger scrolling (`overflow-x: clip`, `touch-action: pan-x pan-y`), zoom lock (`maximum-scale=1.0, user-scalable=no`), and Google Translate prompt suppression (`translate="no"`, `notranslate`).
* **Android TWA Verification:** `public/.well-known/assetlinks.json` serves Digital Asset Links for `app.vercel.gaming_arena_pro.twa`. Signed `.apk`/`.aab` packages and keystores stay outside this repository.

## Tech Stack
* **Frontend:** React 19, React Router 7, Vite 8, `vite-plugin-pwa`
* **Backend:** Supabase (PostgreSQL + RLS, Auth, Realtime, `pg_cron`, Deno Edge Functions)
* **Edge Functions (5):**
  * `chess-server` — room lifecycle, server-validated moves, timeouts/disconnect claims, Elo matchmaking queue (`queue_join`, `queue_heartbeat`, `queue_cancel`)
  * `dots-server` & `ludo-server` — room lifecycle (`create`, `join`, `start`, `leave`, `cancel`, `check_expiry`), server-validated moves, timeouts/disconnect claims
  * `chat-server` — quick-chat/text validation, profanity 3-strike enforcement, and ban recovery appeal email delivery
  * `feedback-server` — player feedback report submission and optional email notification
* **Database Migrations:** 21 files (`20260101000001` through `20260101000022`; `006` is skipped)

## Setup

### 1. Frontend Environment Variables (`.env.local` / Vercel)
Create a `.env.local` file in the repo root (do not commit it):

```env
VITE_SUPABASE_URL=https://<PROJECT_REF>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=<YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY>
```

Without these variables configured, the app falls back to local/offline mode for single-player and local games.

### 2. Apply Database Migrations
Apply the 21 migration files in order (`20260101000001` through `20260101000022`; there is no `006` file):
* **CLI (fresh project):** `npx supabase db push`
* **Manual:** Paste and run each SQL file sequentially in **Supabase -> SQL Editor**. Ensure `pg_cron` and Realtime are enabled on the project.

### 3. Edge Function Secrets (Supabase)
Configure these under **Supabase -> Edge Functions -> Secrets** (never commit secrets to Git):
* `RESEND_API_KEY` — Resend API key used by `chat-server` and `feedback-server`
* `ADMIN_APPEAL_EMAIL` — Destination inbox read by `chat-server` for ban recovery requests
* `APPEAL_FROM_EMAIL` *(optional)* — Sender address for appeal emails (defaults to `Gaming Arena <onboarding@resend.dev>`)
* `FEEDBACK_TO_EMAIL` — Destination inbox read by `feedback-server` for feedback reports
* `FEEDBACK_FROM_EMAIL` *(optional)* — Sender address override for feedback emails
* `ALLOWED_ORIGINS` *(optional)* — Comma-separated CORS origins read by `_shared/http.ts` (defaults to `https://gaming-arena-pro.vercel.app,http://localhost:5173,http://127.0.0.1:5173`)

`SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically by Supabase. If Resend secrets are omitted, ban appeals still save in `public.ban_appeals` with `email_sent = false`.

### 4. Deploy Edge Functions
Deploy all 5 functions via Supabase CLI (replace `<PROJECT_REF>` with your project ref; CLI `3.7.0` uses `--remote=`):

```bash
npx supabase functions deploy chess-server --remote=<PROJECT_REF>
npx supabase functions deploy dots-server --remote=<PROJECT_REF>
npx supabase functions deploy ludo-server --remote=<PROJECT_REF>
npx supabase functions deploy chat-server --remote=<PROJECT_REF>
npx supabase functions deploy feedback-server --remote=<PROJECT_REF>
```

### 5. Local Development

```bash
npm install
npm run lint
npm run test:coverage
npm run build
```

## Data & Privacy
* **Room chat (`room_messages`):** Stores room code, sender ID/username, message kind (`quick` or `text`), message body (up to 160 chars), and timestamp. RLS restricts reads to room participants. A daily `pg_cron` job (`cleanup-room-messages`, `04:00 UTC`) deletes messages older than **7 days**.
* **Moderation strikes (`chat_warnings`):** Stores strike count (`0–3`), last violation timestamp, and a reason tag with the room code (`profanity_chat (<ROOM_CODE>)`) — the blocked message text itself is not stored. Strikes reset to `0` when an admin unbans the account.
* **Ban appeals (`ban_appeals`):** Stores `user_id`, `username`, `user_email`, `banned_reason`, appeal message (10–1000 chars), status, `email_sent`, and timestamp. RLS restricts reads to the user's own appeals. No automated purge job is currently configured for appeals. When Resend secrets are set, appeals (including `user_email` as `reply_to`) are emailed directly to `ADMIN_APPEAL_EMAIL`.
* **Accounts & feedback:** Google OAuth emails are stored in Supabase Auth and shown only in `/admin`. Feedback reports are stored for admin review and emailed to `FEEDBACK_TO_EMAIL` when Resend secrets are configured.

## Testing & CI
GitHub Actions (`.github/workflows/ci.yml`) runs three jobs:
* **`verify` (Node 24):** `oxlint`, Vitest with v8 coverage (**54 tests — 91.78% statements / 84.46% branches / 91.4% functions / 94.36% lines**), Vite build, and Playwright E2E smoke tests. Online Chess E2E runs when the 6 GitHub Secrets (`E2E_SUPABASE_URL`, `E2E_SUPABASE_PUBLISHABLE_KEY`, `E2E_USER1_EMAIL`, `E2E_USER1_PASSWORD`, `E2E_USER2_EMAIL`, `E2E_USER2_PASSWORD`) are set and skips otherwise.
* **`deno-tests` (Deno v2.x):** `deno test --allow-env supabase/functions/_shared supabase/functions/chat-server` (`http_test.ts`, `ludoRules_test.ts`, `profanity_test.ts`, `handler_test.ts`).
* **`db-tests` (Supabase CLI 3.7.0):** Runs `supabase test db` across 11 pgTAP suites (**218 assertions**, `01_schema_rls_test.sql` through `11_ban_guest_eviction_and_ludo_bot_takeover_test.sql`).

## Known Limits & Test Backlog
* **Solo & vs-Bot reporting:** Solo and bot game results are client-reported and rate-limited server-side rather than server-simulated (known design limit, not a bug).
* **Skipped migration number:** `20260101000006` is skipped; existing timestamps should be left as-is to stay aligned with Supabase's migration history.
* **Lowest-covered Vitest modules:** `ludoEngine.js` (67.08% stmts / 74.24% lines) and `game2048Engine.js` (71.42% stmts / 76.08% lines) remain the lowest-covered engine files.