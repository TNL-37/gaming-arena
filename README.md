# Gaming Arena

[![CI](https://github.com/TNL-37/gaming-arena/actions/workflows/ci.yml/badge.svg)](https://github.com/TNL-37/gaming-arena/actions/workflows/ci.yml)

A full-stack multiplayer web arcade built with **React 19**, **React Router 7**, **Vite 8**, and **Supabase** (Auth, PostgreSQL with RLS, Realtime, `pg_cron`, and Edge Functions). Play 8 classic games across solo, vs-Bot, local 2P, and real-time online PvP modes with a **server-enforced coin economy** (solo and bot results are client-reported and rate-limited), trophy penalties & leaderboards, Chess time controls & Elo, PWA support, synthesized Web Audio SFX, and an admin console.

## Games (8)

| Game | Entry Cost | Modes |
| --- | --- | --- |
| **Chess** | 200 | Online PvP (Bullet / Blitz / Rapid + Elo), Local 2P, vs Bot (Easy / Medium / Hard, White / Black / Random) |
| **Dots & Boxes** | 150 | Online PvP, Local 2P, vs Bot |
| **Ludo** | 200 | Online PvP (2–4P), Local 2–4P, vs Bot |
| **Snake** | 50 | Solo |
| **2048** | 50 | Solo |
| **Minesweeper** | 100 | Solo |
| **Sudoku** | 100 | Solo |
| **Solitaire** | 100 | Solo |

## Key Features

- **Google Auth & Player Profiles:** Free one-time username setup (3–16 chars, validated against blocked/reserved names and uniqueness). Existing players can rename their account by clicking their username in the top bar for **500 coins** (atomic server-side transaction).
- **Real-Time Online Multiplayer:** Create/join **public or private** rooms for Chess, Dots & Boxes, and Ludo with Supabase Realtime sync, auto-rejoin on page reload, **Resign**, **Claim Win (Timeout)**, and a **60-second presence disconnect rule** (`room_presence` + `room_heartbeat` + `claim_disconnect`). Core Ludo move validation is shared between the React client and Deno Edge Function via `supabase/functions/_shared/ludoRules.js`.
- **Chess Time Controls, Clocks & Elo:** Online 1v1 Chess assigns colors randomly on join (`random() < 0.5`), enforces server-authoritative clocks with increment and flag-fall across **Bullet** (`1|0`, `2|1`), **Blitz** (`3|0`, `3|2`, `5|0`), and **Rapid** (`10|0`, `15|10`), and tracks separate per-category Elo ratings in `public.chess_ratings` (with VS Bot supporting White, Black, and Random color selection).
- **Competitive Leaderboards & Trophy Rules:** Ranked trophies use win/loss deltas floored at **0** (draws/ties and local PvP = 0 trophies) with a Top-10 podium `LeaderboardModal` (including pinned caller rank and Chess Bullet/Blitz/Rapid Elo tabs). Trophy rules are discoverable via **COINS & TROPHIES**, per-game **TROPHY RULES** inside `? HOW TO PLAY`, and `? RULES` in the leaderboard. Solo and vs-Bot matches enforce per-game minimum durations, a 6 wins/minute rate limit, and a 30 wins/day cap (`daily_limit_reached`).
- **Web Audio Sound Engine & Mute Toggle:** Zero-dependency `src/soundEngine.js` synthesizes UI clicks, locked-entry buzzes, moves, captures, dice rolls, checks, coin chimes, bonus fanfares, and win/lose cues, paired with a persistent bare SVG speaker icon immediately left of `ADMIN` / `@username` in the top bar.
- **PWA & Brand Assets:** Configured with `vite-plugin-pwa` (`manifest.webmanifest`, `sw.js`, Workbox caching, and `NetworkOnly` routing for `*.supabase.co`), custom `public/logo.svg`, favicon, and maskable/Apple touch icons.
- **Local / Bot Match Persistence:** Active vs-Bot and Local 2P matches save to `localStorage` (`src/localMatchStorage.js`) so refreshing preserves progress without re-charging entry fees.
- **Coin Economy & Streaks:**
  - New accounts start with a **+1,000 coin new user bonus**.
  - **Free Auto-Refill:** Below **1,000 coins**, balances regenerate **+50 coins every 10 minutes** back up to 1,000 via a single shared SQL helper (`public._apply_coin_refill`).
  - **Max Balance Limit:** Win payouts and bonuses can stack up to **50,000 coins**.
  - Win streaks apply payout multipliers and reset on a loss; daily login streaks reset after missing a calendar day in the configured timezone.
- **Server-Side Security & Hardening:**
  - Economy writes, room joins/payouts, bans, Elo updates, and username rules run through `SECURITY DEFINER` PostgreSQL RPCs and hardened Edge Functions (`_shared/http.ts` with configurable CORS via `ALLOWED_ORIGINS`, structured JSON logging, and safe error code mapping).
  - Row-Level Security (RLS) restricts private rooms and room presence to participants and locks down `game_tickets` and `chess_ratings` writes.
  - A `BEFORE INSERT` trigger on `game_rooms` caps hosts at **3 open/active rooms** and **5 room creations/minute**.
  - A `pg_cron` job (`_cleanup_abandoned_rooms`) runs every 15 minutes to cancel stale waiting rooms (> 30 min) and refund stuck playing rooms (> 2 hr inactive).
- **Admin Dashboard (`/admin`):** Server-side paginated user search (`admin_get_dashboard`), balance/streak management, account bans, blocked username rules, daily login bonus & timezone settings, room cancel/refund controls, and a **METRICS** tab (`admin_get_usage_metrics`) with DAU/WAU/MAU retention, daily trend bars, per-game breakdowns, online outcome counts, Chess Elo stats, and CSV export.
- **Fault Tolerance:** Top-level React `ErrorBoundary` catches runtime errors and presents a recovery screen back to the arena.

## Demo

- **Screenshots:** `docs/hub.png`, `docs/gameplay.png`
- **Online match demo video:** _TODO — add link or GIF after recording a 2-tab match._
- **Usage stats:** _TODO — add player / match counts once metrics are added._

## Project Structure

```text
gaming-arena/
├── .github/workflows/ci.yml
├── docs/
│   ├── gameplay.png
│   └── hub.png
├── public/
│   ├── apple-touch-icon.png
│   ├── favicon.ico
│   ├── icon-192.png
│   ├── icon-512.png
│   ├── icon-maskable-512.png
│   └── logo.svg
├── src/
│   ├── components/
│   │   ├── modals/
│   │   │   ├── ChangeUsernameModal.jsx
│   │   │   ├── HowCoinsModal.jsx
│   │   │   ├── LeaderboardModal.jsx
│   │   │   └── UsernameModal.jsx
│   │   ├── AdminDashboard.jsx
│   │   ├── ErrorBoundary.jsx
│   │   ├── OnlineLobby.jsx
│   │   ├── ResultModal.jsx
│   │   └── ui.test.jsx
│   ├── data/
│   │   └── games.js
│   ├── games/
│   │   ├── chess/          # ChessGame.jsx, chessEngine.js, chessTimeControls.js, tests
│   │   ├── dots-and-boxes/ # DotsAndBoxesGame.jsx, dotsEngine.js
│   │   ├── game2048/       # Game2048.jsx, game2048Engine.js
│   │   ├── ludo/           # LudoGame.jsx, ludoEngine.js
│   │   ├── minesweeper/    # MinesweeperGame.jsx, minesweeperEngine.js
│   │   ├── snake/          # SnakeGame.jsx, snakeEngine.js
│   │   ├── solitaire/      # SolitaireGame.jsx, solitaireEngine.js
│   │   ├── sudoku/         # SudokuGame.jsx, sudokuEngine.js
│   │   └── engines.test.js
│   ├── pages/
│   │   ├── GameShell.jsx
│   │   └── HomeHub.jsx
│   ├── App.jsx
│   ├── localMatchStorage.js
│   ├── main.jsx
│   ├── soundEngine.js
│   ├── soundEngine.test.js
│   ├── supabaseClient.js
│   ├── useAuth.js
│   ├── useCoinWallet.js
│   ├── useRoomPresence.js
│   ├── useRoomPresence.test.js
│   └── walletEngine.js
├── supabase/
│   ├── functions/
│   │   ├── _shared/
│   │   │   ├── http.ts
│   │   │   └── ludoRules.js
│   │   ├── chess-server/index.ts
│   │   ├── dots-server/index.ts
│   │   └── ludo-server/index.ts
│   ├── migrations/
│   │   ├── 20260101000001_schema.sql
│   │   ├── 20260101000002_fix_permissions_and_rejoin.sql
│   │   ├── 20260101000003_admin_and_login_streak.sql
│   │   ├── 20260101000004_bans_and_blocked_usernames.sql
│   │   ├── 20260101000005_online_finish_dots_ludo.sql
│   │   ├── 20260101000007_room_creation_limits.sql
│   │   ├── 20260101000008_shared_refill_helper.sql
│   │   ├── 20260101000009_cleanup_abandoned_rooms.sql
│   │   ├── 20260101000010_paginate_admin_dashboard.sql
│   │   ├── 20260101000011_trophy_penalties_and_leaderboard.sql
│   │   ├── 20260101000012_chess_time_controls_and_elo.sql
│   │   ├── 20260101000013_presence_disconnect_rule.sql
│   │   └── 20260101000014_admin_usage_metrics.sql
│   └── tests/database/
│       ├── 01_schema_rls_test.sql
│       ├── 02_trophies_leaderboard_test.sql
│       ├── 03_chess_elo_test.sql
│       ├── 04_presence_disconnect_test.sql
│       └── 05_admin_usage_metrics_test.sql
├── .env.example
├── index.html
├── package.json
├── vercel.json
└── vite.config.js