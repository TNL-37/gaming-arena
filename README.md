# Gaming Arena

[![CI](https://github.com/TNL-37/gaming-arena/actions/workflows/ci.yml/badge.svg)](https://github.com/TNL-37/gaming-arena/actions/workflows/ci.yml)

A full-stack multiplayer web arcade built with **React**, **Vite**, and **Supabase** (Auth, PostgreSQL with RLS, Realtime, `pg_cron`, and Edge Functions). Play 8 classic games across solo, vs-Bot, local 2P, and real-time online PvP modes with a **server-enforced coin economy** (solo and bot results are client-reported and rate-limited), leaderboards, and an admin console.

## Games (8)

| Game | Modes |
| --- | --- |
| **Chess** | Online PvP, Local 2P, vs Bot (Easy / Medium / Hard) |
| **Dots & Boxes** | Online PvP, Local 2P, vs Bot |
| **Ludo** | Online PvP, Local 2-4P, vs Bot |
| **Snake** | Solo |
| **2048** | Solo |
| **Minesweeper** | Solo |
| **Sudoku** | Solo |
| **Solitaire** | Solo |

## Key Features

- **Google Auth & Player Profiles:** Free one-time username setup (3–16 chars, validated against blocked/reserved names and uniqueness). Existing players can rename their account by clicking their username in the top bar for **500 coins** (atomic server-side transaction).
- **Real-Time Online Multiplayer:** Create/join **public or private** rooms for Chess, Dots & Boxes, and Ludo with Supabase Realtime sync, auto-rejoin on page reload, **Resign**, and **Claim Win (Timeout)** after 180 seconds. Core Ludo move validation is shared between the React client and Deno Edge Function via `supabase/functions/_shared/ludoRules.js`.
- **Competitive Leaderboard & Anti-Farming:** Ranked trophies are awarded strictly for server-validated online PvP matches. Solo and vs-Bot matches award coins and win streaks (0 trophies) and enforce per-game minimum durations, a 6 wins/minute rate limit, and a 30 wins/day cap (`daily_limit_reached`).
- **Local / Bot Match Persistence:** Active vs-Bot and Local 2P matches save to `localStorage` (`src/localMatchStorage.js`) so refreshing preserves progress without re-charging entry fees.
- **Coin Economy & Streaks:**
  - New accounts start with a **+1,000 coin new user bonus**.
  - **Free Auto-Refill:** Below **1,000 coins**, balances regenerate **+50 coins every 10 minutes** back up to 1,000 via a single shared SQL helper (`public._apply_coin_refill`).
  - **Max Balance Limit:** Win payouts and bonuses can stack up to **50,000 coins**.
  - Win streaks apply payout multipliers and reset on a loss; daily login streaks reset after missing a calendar day in the configured timezone.
- **Server-Side Security & Hardening:**
  - Economy writes, room joins/payouts, bans, and username rules run through `SECURITY DEFINER` PostgreSQL RPCs and hardened Edge Functions (`_shared/http.ts` with configurable CORS via `ALLOWED_ORIGINS`, structured JSON logging, and safe error code mapping).
  - Row-Level Security (RLS) restricts private rooms to participants only and locks down `game_tickets`.
  - A `BEFORE INSERT` trigger on `game_rooms` caps hosts at **3 open/active rooms** and **5 room creations/minute**.
  - A `pg_cron` job (`_cleanup_abandoned_rooms`) runs every 15 minutes to cancel stale waiting rooms (> 30 min) and refund stuck playing rooms (> 2 hr inactive).
- **Admin Dashboard (`/admin`):** Server-side paginated user search (`admin_get_dashboard`), balance/streak management, account bans, blocked username rules, daily login bonus & timezone settings, and cancel/refund controls for open rooms.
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
├── src/
│   ├── components/
│   │   ├── AdminDashboard.jsx
│   │   ├── ErrorBoundary.jsx
│   │   ├── OnlineLobby.jsx
│   │   ├── ResultModal.jsx
│   │   └── ui.test.jsx
│   ├── games/
│   │   ├── chess/          # ChessGame.jsx, chessEngine.js, chessEngine.test.js
│   │   ├── dots-and-boxes/ # DotsAndBoxesGame.jsx, dotsEngine.js
│   │   ├── game2048/       # Game2048.jsx, game2048Engine.js
│   │   ├── ludo/           # LudoGame.jsx, ludoEngine.js
│   │   ├── minesweeper/    # MinesweeperGame.jsx, minesweeperEngine.js
│   │   ├── snake/          # SnakeGame.jsx, snakeEngine.js
│   │   ├── solitaire/      # SolitaireGame.jsx, solitaireEngine.js
│   │   ├── sudoku/         # SudokuGame.jsx, sudokuEngine.js
│   │   └── engines.test.js
│   ├── App.jsx
│   ├── localMatchStorage.js
│   ├── main.jsx
│   ├── supabaseClient.js
│   ├── useAuth.js
│   ├── useCoinWallet.js
│   └── walletEngine.js
├── supabase/
│   ├── functions/
│   │   ├── _shared/
│   │   │   ├── http.ts
│   │   │   └── ludoRules.js
│   │   ├── chess-server/index.ts
│   │   ├── dots-server/index.ts
│   │   └── ludo-server/index.ts
│   └── migrations/
│       ├── 20260101000001_schema.sql
│       ├── 20260101000002_fix_permissions_and_rejoin.sql
│       ├── 20260101000003_admin_and_login_streak.sql
│       ├── 20260101000004_bans_and_blocked_usernames.sql
│       ├── 20260101000005_online_finish_dots_ludo.sql
│       ├── 20260101000007_room_creation_limits.sql
│       ├── 20260101000008_shared_refill_helper.sql
│       ├── 20260101000009_cleanup_abandoned_rooms.sql
│       └── 20260101000010_paginate_admin_dashboard.sql
├── .env.example
├── package.json
├── vercel.json
└── vite.config.js