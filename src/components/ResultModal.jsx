import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { playSound } from '../soundEngine';

const CONFETTI_COLORS = ['#facc15', '#f43f5e', '#22d3ee', '#22c55e', '#a855f7', '#ec4899'];

const RANK_LABELS = ['1ST', '2ND', '3RD', '4TH'];
const RANK_COLORS = ['#facc15', '#cbd5e1', '#fb923c', '#94a3b8'];

export default function ResultModal({
  type = 'win', // 'win' | 'lose' | 'multi' | 'draw'
  title,
  subtitle,
  rankings = [], // [{ name, color, detail, isBot }] sorted 1st -> 4th
  accentColor = '#facc15',
  onPlayAgain,
  secondaryLabel,
  onSecondary,
  showBackToArena = true,
  onBackToArena,
  soundType,
}) {
  const navigate = useNavigate();
  const isWin = type === 'win' || type === 'multi';
  const isDraw = type === 'draw';
  const borderColor = type === 'lose' ? '#f43f5e' : isDraw ? '#94a3b8' : accentColor;

  useEffect(() => {
    const cue = soundType ?? (type === 'lose' ? 'lose' : type === 'draw' ? 'draw' : 'win');
    if (cue && cue !== 'none') playSound(cue);
  }, [type, soundType]);

  const handleBackToArena = () => {
    if (onBackToArena) {
      onBackToArena();
      return;
    }
    navigate('/');
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(6, 10, 24, 0.88)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 'clamp(12px, 3vw, 20px)',
        zIndex: 1200,
        overflowY: 'auto',
      }}
    >
      <style>{`
        @keyframes arenaPopIn {
          0% { transform: scale(0.7); opacity: 0; }
          70% { transform: scale(1.04); opacity: 1; }
          100% { transform: scale(1); opacity: 1; }
        }
        @keyframes arenaShake {
          0%, 100% { transform: translateX(0); }
          15% { transform: translateX(-10px); }
          30% { transform: translateX(10px); }
          45% { transform: translateX(-8px); }
          60% { transform: translateX(8px); }
          75% { transform: translateX(-4px); }
        }
        @keyframes crownFloat {
          0%, 100% { transform: translateY(0) rotate(-6deg); }
          50% { transform: translateY(-6px) rotate(6deg); }
        }
        @keyframes confettiFall {
          0% { transform: translateY(-20vh) rotate(0deg); opacity: 1; }
          100% { transform: translateY(110vh) rotate(540deg); opacity: 0.2; }
        }
      `}</style>

      {/* Pixel Confetti for Wins & Multiplayer Podium */}
      {isWin && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            inset: 0,
            overflow: 'hidden',
            pointerEvents: 'none',
            zIndex: 0,
          }}
        >
          {Array.from({ length: 28 }).map((_, i) => (
            <span
              key={i}
              style={{
                position: 'absolute',
                top: '-20px',
                left: `${(i * 3.7) % 100}%`,
                width: i % 2 === 0 ? '10px' : '8px',
                height: i % 2 === 0 ? '10px' : '14px',
                background: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
                animation: `confettiFall ${2.2 + (i % 5) * 0.45}s linear ${(i % 7) * 0.18}s infinite`,
              }}
            />
          ))}
        </div>
      )}

      {/* Modal Box */}
      <div
        style={{
          position: 'relative',
          zIndex: 1,
          background: '#131b36',
          border: `4px solid ${borderColor}`,
          boxShadow: `0 12px 0 rgba(0,0,0,0.7), 0 0 28px ${borderColor}55`,
          maxWidth: '460px',
          width: '100%',
          maxHeight: '90dvh',
          overflowY: 'auto',
          padding: 'clamp(22px, 4vw, 32px) clamp(14px, 3vw, 24px) clamp(18px, 4vw, 26px)',
          textAlign: 'center',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '16px',
          animation: type === 'lose' ? 'arenaShake 0.45s ease' : 'arenaPopIn 0.35s ease',
        }}
      >
        {/* Single-Player Avatar with Crown on Win */}
        {type !== 'multi' && (
          <div style={{ position: 'relative', display: 'inline-flex', flexDirection: 'column', alignItems: 'center', marginTop: '6px' }}>
            {type === 'win' && (
              <span
                style={{
                  fontSize: '34px',
                  lineHeight: 1,
                  marginBottom: '-6px',
                  animation: 'crownFloat 1.2s ease-in-out infinite',
                }}
              >
                {'\u{1F451}'}
              </span>
            )}
            <div
              style={{
                width: '64px',
                height: '64px',
                background: '#0b1021',
                border: `4px solid ${borderColor}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '34px',
              }}
            >
              {type === 'win' ? '\u{1F579}\uFE0F' : isDraw ? '\u{1F91D}' : '\u{1F480}'}
            </div>
          </div>
        )}

        {/* Title & Subtitle */}
        <h2
          style={{
            fontFamily: 'var(--font-pixel)',
            fontSize: 'clamp(14px, 3.8vw, 18px)',
            color: borderColor,
            lineHeight: 1.4,
          }}
        >
          {title}
        </h2>

        {subtitle && (
          <p style={{ color: '#e2e8f0', fontSize: 'clamp(18px, 4vw, 22px)', marginTop: '-6px', lineHeight: 1.3 }}>
            {subtitle}
          </p>
        )}

        {/* Multiplayer 1st / 2nd / 3rd / 4th Rank Window */}
        {type === 'multi' && rankings.length > 0 && (
          <div
            style={{
              width: '100%',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
              marginTop: '4px',
            }}
          >
            {rankings.map((player, idx) => {
              const isFirst = idx === 0;
              return (
                <div
                  key={idx}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '8px 12px',
                    background: isFirst ? '#1d2b57' : '#0b1021',
                    border: `3px solid ${isFirst ? '#facc15' : '#263566'}`,
                    boxShadow: isFirst ? '0 0 14px rgba(250, 204, 21, 0.35)' : 'none',
                    padding: '10px 12px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                    <span
                      style={{
                        fontFamily: 'var(--font-pixel)',
                        fontSize: 'clamp(9px, 2.4vw, 11px)',
                        color: RANK_COLORS[idx] || '#94a3b8',
                        minWidth: '34px',
                        textAlign: 'left',
                      }}
                    >
                      {RANK_LABELS[idx] || `${idx + 1}TH`}
                    </span>

                    <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                      {isFirst && (
                        <span
                          style={{
                            position: 'absolute',
                            top: '-16px',
                            fontSize: '16px',
                            animation: 'crownFloat 1.2s ease-in-out infinite',
                          }}
                        >
                          {'\u{1F451}'}
                        </span>
                      )}
                      <span
                        style={{
                          width: '28px',
                          height: '28px',
                          background: '#131b36',
                          border: `2px solid ${player.color}`,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: '15px',
                        }}
                      >
                        {player.isBot ? '\u{1F916}' : '\u{1F464}'}
                      </span>
                    </div>

                    <span
                      style={{
                        fontFamily: 'var(--font-pixel)',
                        fontSize: 'clamp(9px, 2.4vw, 11px)',
                        color: player.color,
                        overflowWrap: 'anywhere',
                        textAlign: 'left',
                      }}
                    >
                      {player.name}
                    </span>
                  </div>

                  <span
                    style={{
                      fontFamily: 'var(--font-pixel)',
                      fontSize: 'clamp(8px, 2.2vw, 10px)',
                      color: '#e2e8f0',
                    }}
                  >
                    {player.detail}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* Action Buttons */}
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center', width: '100%', marginTop: '6px' }}>
          {onPlayAgain && (
            <button
              type="button"
              className="pixel-btn"
              style={{ width: 'auto', minWidth: '150px', '--card-color': borderColor, touchAction: 'manipulation' }}
              onClick={onPlayAgain}
            >
              PLAY AGAIN
            </button>
          )}
          {secondaryLabel && onSecondary && (
            <button
              type="button"
              className="pixel-tab"
              style={{ touchAction: 'manipulation' }}
              onClick={onSecondary}
            >
              {secondaryLabel}
            </button>
          )}
        </div>

        {showBackToArena && (
          <button
            type="button"
            className="pixel-tab"
            style={{ touchAction: 'manipulation', marginTop: '-2px' }}
            onClick={handleBackToArena}
          >
            {'\u2190'} BACK TO ARENA
          </button>
        )}
      </div>
    </div>
  );
}