# Gaming Arena

An offline-capable, retro 8-bit multi-game arcade web platform built with **React**, **Vite**, and **React Router**. Features **7 classic games**, a client-side **Arcade Coin Wallet** with timestamp-based offline regeneration, and **rule-based Bot AI** for multiplayer matches.

**Live Demo:** [https://gaming-arena-pro.vercel.app/](https://gaming-arena-pro.vercel.app/)

## Features

- **7 Playable Games**
  - **Single Player (5):** Snake, 2048, Minesweeper, Sudoku (3-hint limit), Klondike Solitaire
  - **Multiplayer (2):** Ludo (2-4 players, animated dice) and Dots & Boxes (2-4 players, selectable 5x5, 7x7, and 9x9 grids)
- **Offline Arcade Coin Loop:** Client-side wallet stored in `localStorage` (1,000 coin cap, regenerates +50 coins every 10 minutes based on elapsed timestamps) with scaled entry costs per game.
- **Heuristic Bot AI & Custom Lobbies:** Toggle any multiplayer slot between Human and automated rule-based Bot, and customize player names.
- **Retro Arcade UI:** Pixel typography (`Press Start 2P` and `VT323`), in-game `? How to Play` instruction modals, and animated Win/Lose + Multiplayer Podium Rank modals.

## Tech Stack

- **Frontend:** React, Vite, React Router (`react-router-dom`)
- **Graphics & Styling:** HTML5 Canvas (Snake), Custom CSS, Keyframe Animations
- **Persistence:** Browser `localStorage` (Coin Wallet & High Scores)

## Run Locally

```bash
git clone https://github.com/TNL-37/gaming-arena.git
cd gaming-arena
npm install
npm run dev
```