# Gaming Arena

[![CI](https://github.com/TNL-37/gaming-arena/actions/workflows/ci.yml/badge.svg)](https://github.com/TNL-37/gaming-arena/actions/workflows/ci.yml)

A full-stack retro arcade web app featuring **10 classic games** (7 single-player + 3 multiplayer), built with **React 19**, **React Router 7**, **Vite 8**, and **Supabase** (Auth, PostgreSQL RLS, Realtime, `pg_cron`, and Deno Edge Functions).

**Play live:** https://gaming-arena-pro.vercel.app

## Features

### Multiplayer & Social
- **Chess:** Ranked Elo matchmaking queue (`RANKED QUEUE`) with widening Elo bands (`±150` -> `±300` -> `±500` -> `Any Elo` over 3 minutes), live searcher counts, and a 3-minute retry/go-back popup. Private Chess rooms (`PRIVATE ROOM`) remain unranked with room codes and direct friend invites.
- **Ludo & Dots and Boxes:** Public (ranked) and Private (unranked) lobbies with host **`START MATCH`** buttons, guest **`LEAVE ROOM`** flow, live format/seat badges (`5x5`/`7x7`/`9x9 GRID`, `2P/3P/4P LUDO`), **`RANDOM JOIN`**, and **5-minute waiting-room inactivity auto-close** via `pg_cron`.
- **Friends & Invites:** Friend requests, live online / in-game presence, direct room invites, popup invite cards, and an invite notification chime.
- **In-Game Chat & Moderation:** Floating bottom-left room chat (`RoomChat`) for waiting rooms and active/finished online matches with 8 one-tap quick-chat presets, short text messaging (160 chars), unread badge, and mute toggle.
  - Server-side profanity filter (`supabase/functions/_shared/profanity.ts`) normalizing spacing, symbols, repeating letters, zero-width characters, accents, and common leetspeak.
  - **5-strike system:** Warnings `1/5` and `2/5` block the message with a popup; strike `3/5` applies a 24-hour chat mute (blocking free-text and quick-chat); strike `4/5` issues a final warning; strike `5/5` auto-bans the account, cancels open waiting rooms/invites/queue entries, and displays a **Request Recovery** appeal form (`ban_appeals`) that emails the admin via Resend. Individual strikes expire after a rolling 30-day window (migration `031`).
- **Offline & Turn Protection:** Realtime Presence + 15s server heartbeat with a **60-second disconnect grace period** for manual `claim_disconnect` wins, turn timeouts, and Chess clock flag-falls.
- **Rejoin, Exit & Filter Updates:** Tightened room rejoin and exit confirmations across Chess, Ludo, and Dots & Boxes, plus expanded server-side profanity filtering.

### Guest Mode
- **Anonymous Sign-In:** `SignInModal` offers **`CONTINUE WITH GOOGLE`** and **`PLAY AS GUEST`** using Supabase Anonymous Sign-Ins (migration `024`).
- **Scoped Economy & Identity:** Fixed display name **`Guest`** (unique internal `guest_*` handle, `profiles.is_guest = true`, no custom username) starting with **500 coins** and no passive refills or daily login bonus. Solo/bot wins refund only the entry cost (no streak multiplier, trophies, leaderboards, Chess Elo, friends, or chat).
- **Private Rooms & Ephemeral Storage:** Guests can join **private online rooms only**. Guest mode skips browser `localStorage` persistence (ephemeral sound settings, paused local wallet refill timer, and disabled `localMatchStorage` reads/writes/clears — resets on refresh).
- **Cleanup Helper:** `public._cleanup_expired_guests()` deletes anonymous guest rows older than 24 hours that are not in active rooms.

### Single-Player & Arcade Economy
- Minesweeper (per-mode best times), Snake (per-mode survival times/scores), Solitaire, Sudoku (3-mistake loss), 2048, **Wordle**, and **Path to Doom** alongside local/vs-Bot Chess, Dots & Boxes, and Ludo (Ludo King rules, dice tumble, non-merging SVG pawns, and 4-color `HOME` center with celebration animation and persistent finished pawns).
- **Wordle & Path to Doom (10 Total Games):** Added **Wordle** (`wordle`, custom green badge with white **W** via `GameIcon`, 5-letter target in 6 tries with 16,119 dictionary words and 1,134 curated answers) and **Path to Doom** (`path-to-doom`, 4-letter word ladder to `DOOM` with 7,279 dictionary words and 782 BFS-verified solvable starts at par + 4 steps). Both offer **Simple Play** and **Daily Challenge** modes (100-coin entry, +10/-3 Simple & +16/-4 Daily trophies, 15s anti-farming minimum), account-synced IST Daily streaks and word stats via `solo-server` (`get_word_stats`, cached per user via `wordStats.js` with retry and an inline **`RETRY SYNC`** button; **win streak**, **best streak**, **wins/played**, **best-attempt** corner pill, and horizontal **attempts/steps vs. games won** bar graph; skipped in guest mode), and responsive portrait/landscape/Fullscreen layouts.
- **Server-Verified Solo & Bot Wins:** Solo and local/bot match sessions start and settle through the **`solo-server`** Edge Function using deterministic seeded replays (`_shared/seededRng.js`, `_shared/soloVerify.ts`) server-side Sudoku puzzle, hint, and mistake validation (migration `025`), plus server-side Wordle guess checks (`wordle_guess`, keeping the target hidden until loss/settlement), Path to Doom word-ladder replay verification (migration `027`), and server-authoritative solo Chess bot moves (`chess_move`, shared `Int8Array` minimax in `_shared/chessRules.js`, migration `029`, settling bot wins strictly from server-stored ticket history). Direct client calls to `start_game_session`, `finish_game_session`, `solo_start_game_session`, `solo_finish_game_session`, and direct `game_tickets` reads are revoked (`service_role` only).
- **Account-Synced Mid-Game Saves & Resume Prompts:** Active non-daily rounds across all 10 games resume per account (server-stored `verification_data` for Wordle, Path to Doom, Sudoku, and solo Chess bot; separate `client_state` / `client_state_updated_at` snapshots via `createCloudStateSaver` for Snake, 2048, Minesweeper, Solitaire, Dots & Boxes, Ludo, and local PvP Chess — 250ms debounce, 500ms for Snake, pause/tab-hide flush, and retry on `{ ok: false }` or network failure; migration `033`). Entering a game calls `get_active_sessions` (with 1 automatic retry) and shows an **`UNFINISHED GAME FOUND`** prompt with progress hints (guesses, steps, or cells filled) to resume or abandon, or a **`COULD NOT CHECK SAVED GAME`** retry card if the lookup fails. Daily challenges auto-resume (continue only) and cannot be abandoned.
- Coin wallet with automatic timed refills, daily login streak, win streak multipliers, leaderboards, and Web Audio retro SFX/music sliders.

### Admin Dashboard (`/admin`)
- User stats, coin/streak tracking, usage metrics (`admin_get_usage_metrics` with CSV export), open rooms management, blocked username rules, feedback reports, and ban/unban controls (`admin_set_ban` resets chat warnings to `0` and marks pending appeals `accepted` on unban).
- **Guest Exclusion:** `admin_get_dashboard` and `admin_get_usage_metrics` filter out guest/anonymous accounts (`auth.users.is_anonymous = true` or `profiles.is_guest = true`) from `GOOGLE SIGNUPS`, `PROFILES READY`, active user counts, `total_coins`, `avg_login_streak`, the `USERS` table, `DAU`/`WAU`/`MAU`, `new_signups`, daily `DAU`/`SIGNUPS`, and `unique_players` (migration `026`). Match totals, coin economy flow, open rooms, and `banned_users` continue to include guest activity.

### Mobile, PWA & Android App
- **Installable PWA:** In-app install/share modal (`InstallAppModal` / `usePwaInstall`) with standalone home-screen support via `vite-plugin-pwa`, plus a production service-worker update check on tab focus with a non-blocking **`UPDATE READY • RELOAD`** button (`src/main.jsx`).
- **Mobile & Touch Controls:** Safe-area layout (`viewport-fit=cover`), live swipe controls for Snake and 2048 with the D-pad hidden on touch-only devices, single-finger scrolling (`overflow-x: clip`, `touch-action: pan-x pan-y`), zoom lock (`maximum-scale=1.0, user-scalable=no`), and Google Translate prompt suppression (`translate="no"`, `notranslate`).
- **Responsive Auto-Fit & Fullscreen Mode:** Every game in `GameShell` includes a **FULLSCREEN** toggle (native Fullscreen API with CSS viewport fallback for browsers like iOS Safari) that hides the topbar (username, coins, streaks, audio) and global toasts while keeping the game board, in-game controls, **RoomChat**, **How to Play**, **Back to Arena**, and **Exit Fullscreen**. Boards, pieces, tiles, and digits scale automatically across mobile/desktop portrait and landscape layouts using viewport units and CSS container queries.
- **Android TWA Verification:** `public/.well-known/assetlinks.json` serves Digital Asset Links for `app.vercel.gaming_arena_pro.twa`. Signed `.apk`/`.aab` packages and keystores stay outside this repository.

## Tech Stack
- **Frontend:** React 19, React Router 7, Vite 8, `vite-plugin-pwa`
- **Backend:** Supabase (PostgreSQL + RLS, Auth incl. Anonymous Sign-Ins, Realtime, `pg_cron`, Deno Edge Functions)
- **Edge Functions (6):**
  - `solo-server` — server-verified solo/bot session start & finish, deterministic replay verification (`_shared/soloVerify.ts`, `_shared/seededRng.js`), server-side Sudoku hints/checks, Wordle guess checks (`wordle_guess`, target hidden until loss/settlement), Path to Doom word-ladder replay verification, server-authoritative solo Chess bot moves (`chess_move`, `_shared/chessRules.js`), and account-synced saves/word stats (`get_active_sessions`, `save_client_state`, `abandon_ticket`, `get_word_stats`, migration `033`)
  - `chess-server` — room lifecycle, server-validated moves, timeouts/disconnect claims, Elo matchmaking queue (`queue_join`, `queue_heartbeat`, `queue_cancel`)
  - `dots-server` & `ludo-server` — room lifecycle (`create`, `join`, `start`, `leave`, `cancel`, `check_expiry`), server-validated moves, timeouts/disconnect claims
  - `chat-server` — quick-chat/text validation, profanity 5-strike enforcement (24h mute at 3, auto-ban at 5), and ban recovery appeal email delivery
  - `feedback-server` — player feedback report submission and optional email notification
- **Database Migrations:** 32 files (`20260101000001` through `20260101000033`; `006` is skipped)

## Setup

### 1. Frontend Environment Variables (`.env.local` / Vercel)
Create a `.env.local` file in the repo root (do not commit it):

```env
VITE_SUPABASE_URL=https://<PROJECT_REF>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=<YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY>
```

Without these variables configured, the app falls back to local/offline mode for single-player and local games.

### 2. Apply Database Migrations
Apply the 32 migration files in order (`20260101000001` through `20260101000033`; there is no `006` file):
- **CLI (fresh or linked project):** `npx supabase db push --remote --yes` (after `npx supabase link --project-ref <PROJECT_REF>`)
- **Manual:** Paste and run each SQL file sequentially in **Supabase -> SQL Editor**. Ensure `pg_cron`, Realtime, and Anonymous Sign-Ins (for Guest Mode) are enabled on the project.

### 3. Edge Function Secrets (Supabase)
Configure these under **Supabase -> Edge Functions -> Secrets** (never commit secrets to Git):
- `RESEND_API_KEY` — Resend API key used by `chat-server` and `feedback-server`
- `ADMIN_APPEAL_EMAIL` — Destination inbox read by `chat-server` for ban recovery requests
- `APPEAL_FROM_EMAIL` *(optional)* — Sender address for appeal emails (defaults to `Gaming Arena <onboarding@resend.dev>`)
- `FEEDBACK_TO_EMAIL` — Destination inbox read by `feedback-server` for feedback reports
- `FEEDBACK_FROM_EMAIL` *(optional)* — Sender address override for feedback emails
- `ALLOWED_ORIGINS` *(optional)* — Comma-separated CORS origins read by `_shared/http.ts` (defaults to `https://gaming-arena-pro.vercel.app,http://localhost:5173,http://127.0.0.1:5173`)

`SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically by Supabase. If Resend secrets are omitted, ban appeals still save in `public.ban_appeals` with `email_sent = false`.

### 4. Deploy Edge Functions
Deploy all 6 functions via Supabase CLI (replace `<PROJECT_REF>` with your project ref; CLI `3.8.0` uses `--remote=<PROJECT_REF>`, `--use-api` to bundle without Docker, and `--yes` for non-interactive deploys):

```bash
npx supabase functions deploy solo-server --remote=<PROJECT_REF> --use-api --yes
npx supabase functions deploy chess-server --remote=<PROJECT_REF> --use-api --yes
npx supabase functions deploy dots-server --remote=<PROJECT_REF> --use-api --yes
npx supabase functions deploy ludo-server --remote=<PROJECT_REF> --use-api --yes
npx supabase functions deploy chat-server --remote=<PROJECT_REF> --use-api --yes
npx supabase functions deploy feedback-server --remote=<PROJECT_REF> --use-api --yes
```

### 5. Local Development

```bash
npm install
npm run lint
npm run test:coverage
npm run build
```

## Data & Privacy
- **Profiles & game tickets:** RLS restricts `public.profiles` reads to authenticated users reading their own row only (migration `023`). Direct client reads on `public.game_tickets` and direct client `EXECUTE` on `start_game_session`, `finish_game_session`, `solo_start_game_session`, and `solo_finish_game_session` are revoked (`service_role` only, migration `025`). Migration `033` adds `client_state` / `client_state_updated_at` separate from server-only `verification_data`, with `solo_get_active_sessions`, `solo_save_client_state`, `solo_abandon_ticket`, and `solo_get_word_stats` also restricted to `service_role`.
- **Guest accounts:** Anonymous Supabase Auth accounts (`is_anonymous = true`, `profiles.is_guest = true`) store no email, display as `Guest`, skip browser `localStorage` persistence, and are excluded from leaderboards, Chess Elo, friends, chat, and `/admin` user/signup counts.
- **Room chat (`room_messages`):** Stores room code, sender ID/username, message kind (`quick` or `text`), message body (up to 160 chars), and timestamp. RLS restricts reads to room participants. A daily `pg_cron` job (`cleanup-room-messages`, `04:00 IST` / `22:30 UTC`) deletes messages older than **7 days**.
- **Moderation strikes (`chat_warnings`):** Stores strike count (`0–5`), rolling 30-day per-strike timestamps (`strike_timestamps`), optional `muted_until` (24h mute at strike 3), last violation timestamp, and a reason tag with the room code (`profanity_chat (<ROOM_CODE>)`) — the blocked message text itself is not stored. Strikes and active mutes reset when an admin unbans the account.
- **Ban appeals (`ban_appeals`):** Stores `user_id`, `username`, `user_email`, `banned_reason`, appeal message (10–1000 chars), status, `email_sent`, and timestamp. RLS restricts reads to the user's own appeals. No automated purge job is currently configured for appeals. When Resend secrets are set, appeals (including `user_email` as `reply_to`) are emailed directly to `ADMIN_APPEAL_EMAIL`.
- **Accounts & feedback:** Google OAuth emails are stored in Supabase Auth and shown only in `/admin`. Feedback reports are stored for admin review and emailed to `FEEDBACK_TO_EMAIL` when Resend secrets are configured.

## Testing & CI
GitHub Actions (`.github/workflows/ci.yml`) runs three jobs:
- **`verify` (Node 24):** `oxlint` (0 warnings / 0 errors across 105 files), Vitest with v8 coverage (**88 tests across 15 files — 97.88% statements / 91.94% branches / 98.76% functions / 99.5% lines**; thresholds: `90%` stmts/funcs/lines, `80%` branches), Vite build, and Playwright E2E smoke tests (`e2e/app-smoke.spec.js`, `e2e/chess-online.spec.js`). Online Chess E2E runs when the 6 GitHub Secrets (`E2E_SUPABASE_URL`, `E2E_SUPABASE_PUBLISHABLE_KEY`, `E2E_USER1_EMAIL`, `E2E_USER1_PASSWORD`, `E2E_USER2_EMAIL`, `E2E_USER2_PASSWORD`) are set and skips otherwise.
- **`deno-tests` (Deno v2.x):** `deno test --allow-env --node-modules-dir=none supabase/functions/_shared supabase/functions/chat-server supabase/functions/solo-server supabase/functions/chess-server` (**60 tests** across `http_test.ts`, `ludoRules_test.ts`, `profanity_test.ts`, `chat-server/handler_test.ts`, `chess-server/threefold_test.ts`, `solo-server/phase1_chess_bot_test.ts`, `solo-server/phase1_fairness_test.ts`, `solo-server/phase2_security_test.ts`, `solo-server/solo_test.ts`, `solo-server/solo_verify_win_test.ts`, and `solo-server/word_games_test.ts`).
- **`db-tests` (Supabase CLI 3.7.0):** Runs `supabase test db` across 21 pgTAP suites (**399 assertions**, `01_schema_rls_test.sql` through `21_phase1_account_saves_and_word_stats_test.sql`).

## Known Limits & Test Backlog
- **Skipped migration number:** `20260101000006` is skipped; existing timestamps should be left as-is to stay aligned with Supabase's migration history.
- **Coverage gaps:** Among included Vitest modules, `SignInModal.jsx` (90% stmts / 77.77% branches / 96.15% lines), `ludoRules.js` (94.44% stmts / 80.83% branches / 98.18% lines), and `game2048Engine.js` (95.71% stmts / 87.5% branches / 100% lines) have the lowest coverage. Hooks/pages such as `useAuth.js`, `useFriendsAndPresence.js`, and `usePwaInstall.js`, plus the multiplayer/feedback Edge Functions (`chess-server`, `dots-server`, `ludo-server`, `feedback-server`), do not yet have dedicated unit test suites.
- **Operational follow-ups:** Verify `public._cleanup_expired_guests()` is scheduled (e.g., via `pg_cron`) if automatic 24-hour guest pruning is desired; `ban_appeals` also has no automated purge job configured yet.
