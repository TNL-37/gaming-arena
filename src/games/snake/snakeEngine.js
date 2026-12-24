export const GRID_SIZE = 20;
export const CELL_SIZE = 20;
export const BOARD_PX = GRID_SIZE * CELL_SIZE;
export const INITIAL_SPEED = 130;

export const SNAKE_MODES = {
  EASY: { label: 'EASY', initialSpeed: 165, minSpeed: 95, step: 6 },
  MEDIUM: { label: 'MEDIUM', initialSpeed: INITIAL_SPEED, minSpeed: 65, step: 8 },
  HARD: { label: 'HARD', initialSpeed: 95, minSpeed: 48, step: 7 },
};

export const INITIAL_SNAKE = [
  { x: 10, y: 10 },
  { x: 9, y: 10 },
  { x: 8, y: 10 },
];

export function isOppositeDirection(a, b) {
  return a.x + b.x === 0 && a.y + b.y === 0;
}

export function getSpeedForScore(score, mode = 'MEDIUM') {
  const cfg = SNAKE_MODES[mode] || SNAKE_MODES.MEDIUM;
  return Math.max(cfg.minSpeed, cfg.initialSpeed - Math.floor(score / 50) * cfg.step);
}

export function spawnFood(snake, rng = Math.random) {
  const occupied = new Set(snake.map((seg) => `${seg.x},${seg.y}`));
  const empty = [];

  for (let x = 0; x < GRID_SIZE; x++) {
    for (let y = 0; y < GRID_SIZE; y++) {
      if (!occupied.has(`${x},${y}`)) {
        empty.push({ x, y });
      }
    }
  }

  if (empty.length === 0) return null;
  return empty[Math.floor(rng() * empty.length)];
}

export function stepSnake(state, direction, rng = Math.random) {
  const { snake, food, score } = state;
  const head = {
    x: snake[0].x + direction.x,
    y: snake[0].y + direction.y,
  };

  if (head.x < 0 || head.x >= GRID_SIZE || head.y < 0 || head.y >= GRID_SIZE) {
    return { snake, food, score, ateFood: false, gameOver: true };
  }

  const ateFood = food !== null && head.x === food.x && head.y === food.y;
  const bodyToCheck = ateFood ? snake : snake.slice(0, -1);

  if (bodyToCheck.some((seg) => seg.x === head.x && seg.y === head.y)) {
    return { snake, food, score, ateFood: false, gameOver: true };
  }

  const nextSnake = [head, ...snake];
  if (!ateFood) {
    nextSnake.pop();
    return { snake: nextSnake, food, score, ateFood: false, gameOver: false };
  }

  const nextScore = score + 10;
  const nextFood = spawnFood(nextSnake, rng);

  return {
    snake: nextSnake,
    food: nextFood,
    score: nextScore,
    ateFood: true,
    gameOver: nextFood === null,
  };
}