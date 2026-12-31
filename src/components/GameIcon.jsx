export function GameIcon({ icon, gameId, size = 'md' }) {
  if (gameId === 'wordle') {
    return (
      <span
        className={`wordle-w-badge wordle-w-badge-${size}`}
        aria-hidden="true"
      >
        W
      </span>
    );
  }
  return <>{icon}</>;
}
