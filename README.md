# Gaming Arena

[![CI](https://github.com/TNL-37/gaming-arena/actions/workflows/ci.yml/badge.svg)](https://github.com/TNL-37/gaming-arena/actions/workflows/ci.yml)

An offline-capable, retro 8-bit multi-game arcade web platform built with **React**, **Vite**, and **React Router**. Features **7 classic games**, a **date-seeded Daily Sudoku Challenge** with streak tracking, a client-side **Arcade Coin Wallet**, and **rule-based Bot AI** for multiplayer matches.

**Live Demo:** [https://gaming-arena-pro.vercel.app/](https://gaming-arena-pro.vercel.app/)

## Screenshots

| Home Hub | Gameplay |
| :---: | :---: |
| ![Gaming Arena Hub](docs/hub.png) | ![Gaming Arena Gameplay](docs/gameplay.png) |


## Features

- **7 Playable Games**
  - **Single Player (5):** Snake, 2048, Minesweeper, Sudoku (Easy/Medium/Hard + **Daily Challenge** with streak counter & 3-hint limit), Klondike Solitaire
  - **Multiplayer (2):** Ludo (2–4 players, animated dice) and Dots & Boxes (2–4 players, selectable 5×5, 7×7, and 9×9 grids)
- **Daily Sudoku Challenge:** Uses a deterministic Mulberry32 PRNG seeded by the current date (`YYYY-MM-DD`) so every player gets the same unique-solution puzzle each day, with local streak persistence.
- **Offline Arcade Coin Loop:** Client-side wallet stored in `localStorage` (1,000 coin cap, regenerates +50 coins every 10 minutes based on elapsed timestamps). *Note: This is a casual offline arcade loop, not a server-verified economy.*
- **Heuristic Bot AI & Custom Lobbies:** Toggle any multiplayer slot between Human and automated rule-based Bot, and customize player names.
  - **Ludo Bot:** Scores captures, safe tiles, home-stretch entry, and escaping nearby opponents.
  - **Dots & Boxes Bot:** Takes 3-sided boxes, prefers safe lines, and simulates chain lengths to minimize forced sacrifices.
- **Retro Arcade UI:** Pixel typography (`Press Start 2P` & `VT323`), in-game `? How to Play` modals, and animated Win/Lose + Multiplayer Podium Rank modals.

## Architecture & Project Structure

All 7 games and the coin wallet follow a **pure-engine / UI split**: core rules, move validation, board generation, and bot heuristics live in framework-free `*Engine.js` modules, while React components handle rendering and input. This keeps game logic deterministic and directly unit-testable with Vitest.

```text
src/
├── App.jsx                         # Multi-page Hub & React Router routes
├── walletEngine.js                 # Pure coin refill math & JSON validation
├── useCoinWallet.js                # React hook binding walletEngine to localStorage
├── components/
│   ├── ResultModal.jsx             # Reusable Win/Lose & 1st-4th Podium modal
│   └── ui.test.jsx                 # Testing Library UI & hook tests
└── games/
    ├── engines.test.js             # Vitest unit suite across all 8 engines
    ├── snake/                      # snakeEngine.js + SnakeGame.jsx (HTML5 Canvas)
    ├── game2048/                   # game2048Engine.js + Game2048.jsx
    ├── minesweeper/                # minesweeperEngine.js + MinesweeperGame.jsx
    ├── sudoku/                     # sudokuEngine.js (MRV solver + Daily PRNG) + SudokuGame.jsx
    ├── solitaire/                  # solitaireEngine.js + SolitaireGame.jsx
    ├── ludo/                       # ludoEngine.js + LudoGame.jsx
    └── dots-and-boxes/             # dotsEngine.js + DotsAndBoxesGame.jsx
```

## Controls & Accessibility

| Game | Keyboard | Mouse / Click | Touch / Mobile |
| :--- | :--- | :--- | :--- |
| **Snake** | Arrow Keys / WASD, Space (Pause) | On-screen D-pad | On-screen D-pad |
| **2048** | Arrow Keys / WASD | On-screen D-pad | Swipe gestures + D-pad |
| **Minesweeper** | — | Left-click dig, Right-click flag | Tap + `FLAG MODE` toggle |
| **Sudoku** | `1–9` to fill, `Backspace`/`0` to clear | Click cell + number pad | Tap cell + number pad |
| **Solitaire** | — | Click to select & move cards | Tap to select & move cards |
| **Ludo** | — | Click dice & highlighted tokens | Tap dice & highlighted tokens |
| **Dots & Boxes** | — | Click line segments | Tap line segments |

## Tech Stack & Tooling

- **Frontend:** React, Vite, React Router (`react-router-dom`), HTML5 Canvas
- **Testing & Quality:** Vitest, `@vitest/coverage-v8`, React Testing Library, `jsdom`, Oxlint
- **CI/CD:** GitHub Actions (`lint` → `test:coverage` → `build`) + Vercel auto-deploy

## Run Locally

```bash
git clone https://github.com/TNL-37/gaming-arena.git
cd gaming-arena
npm install
npm run dev
```

### Scripts

```bash
npm run lint           # Run Oxlint static analysis
npm test               # Run Vitest unit & component tests
npm run test:coverage  # Run tests with V8 coverage report
npm run build          # Build production bundle
```