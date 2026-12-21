# Gaming Arena

A full-stack multiplayer web arcade built with **React**, **Vite**, and **Supabase** (Auth, PostgreSQL with RLS, Realtime, and Edge Functions). Play 8 classic games across solo, vs-Bot, local 2P, and real-time online PvP modes with a server-verified coin economy, leaderboards, and an admin console.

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

- **Google Auth & Player Profiles:** Free one-time username setup (3-16 chars, validated against blocked/reserved names and uniqueness). Existing players can rename their account by clicking their username in the top bar for **500 coins** (server-verified atomic transaction).
- **Real-Time Online Multiplayer:** Create/join **public or private** rooms for Chess, Dots & Boxes, and Ludo with Supabase Realtime sync, auto-rejoin on page reload, **Resign**, and **Claim Win (Timeout)** after 180 seconds.
- **Local / Bot Match Persistence:** Active vs-Bot and Local 2P matches save to `localStorage` (`src/localMatchStorage.js`) so refreshing preserves progress without re-charging entry fees.
- **Coin Economy & Streaks:**
  - New accounts start with a **+1,000 coin new user bonus**.
  - **Free Auto-Refill:** Below **1,000 coins**, balances regenerate **+50 coins every 10 minutes** back up to 1,000.
  - **Max Balance Limit:** Win payouts and bonuses can stack up to **50,000 coins**.
  - Win streaks apply payout multipliers and reset on a loss; daily login streaks reset after missing a calendar day in the configured timezone.
- **Server-Side Security:** Economy writes, room joins/payouts, bans, and username rules run through `SECURITY DEFINER` PostgreSQL RPCs and Supabase Edge Functions. Row-Level Security (RLS) restricts private rooms to participants only and locks down `game_tickets`.
- **Admin Dashboard (`/admin`):** Manage player balances/bans, blocked usernames, daily login bonus & timezone, and cancel/refund stuck open rooms.

## Demo

- **Screenshots:** `docs/hub.png`, `docs/gameplay.png`
- **Online match demo video:** _TODO - add link or GIF after recording a 2-tab match._
- **Usage stats:** _TODO - add player / match counts once live._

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
│   │   ├── OnlineLobby.jsx
│   │   ├── ResultModal.jsx
│   │   └── ui.test.jsx
│   ├── games/
│   │   ├── chess/          # ChessGame.jsx, chessEngine.js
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
│   │   ├── chess-server/index.ts
│   │   ├── dots-server/index.ts
│   │   └── ludo-server/index.ts
│   └── migrations/
│       ├── 20260101000001_schema.sql
│       ├── 20260101000002_fix_permissions_and_rejoin.sql
│       ├── 20260101000003_admin_and_login_streak.sql
│       ├── 20260101000004_bans_and_blocked_usernames.sql
│       └── 20260101000005_online_finish_dots_ludo.sql
├── package.json
├── vercel.json
└── vite.config.js
```

## Local Setup

1. Install dependencies: `npm install`
2. Add `.env.local` with `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`
3. Apply the numbered files in `supabase/migrations/` in order
4. Deploy Edge Functions (`chess-server`, `dots-server`, `ludo-server`)
5. Run locally: `npm run dev`

## Scripts

```bash
npm run dev           # Start Vite dev server
npm run build         # Production build
npm run lint          # Run oxlint
npm test              # Run Vitest suite
npm run test:coverage # Run Vitest with coverage
```

## Known Limitations

- Solo and vs-Bot results are currently reported by the client and guarded by server-side duration/rate/score checks (`finish_game_session`). Online PvP matches (Chess, Dots & Boxes, Ludo) are fully server-validated through Edge Functions.
- Edge Functions and SQL RPCs do not yet have automated server-side test suites.
