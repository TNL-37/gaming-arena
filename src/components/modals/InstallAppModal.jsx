import { useEffect } from 'react';

const RAW_APK_URL = String(import.meta.env.VITE_ANDROID_APK_URL || '').trim();
const ANDROID_APK_URL =
  RAW_APK_URL.startsWith('https://') || RAW_APK_URL.startsWith('/') ? RAW_APK_URL : '';

export default function InstallAppModal({
  canPromptInstall,
  isIos,
  isAndroid,
  onPromptInstall,
  onShare,
  shareLabel,
  onClose,
}) {
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel"
        style={{ '--modal-color': '#facc15', maxWidth: '480px' }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="modal-close-btn"
          aria-label="Close install guide"
          onClick={onClose}
        >
          {'\u2715'}
        </button>

        <h2 className="modal-title">{'\u{1F4F2}'} INSTALL GAMING ARENA</h2>

        {canPromptInstall && (
          <div style={{ marginBottom: '16px' }}>
            <button
              type="button"
              className="pixel-btn"
              style={{ '--card-color': '#22c55e' }}
              onClick={async () => {
                const outcome = await onPromptInstall();
                if (outcome === 'accepted') onClose();
              }}
            >
              {'\u2B07\uFE0F'} INSTALL APP NOW
            </button>
          </div>
        )}

        {ANDROID_APK_URL && (
          <div
            style={{
              marginBottom: '16px',
              padding: '12px',
              background: '#0b1021',
              border: '2px solid #22c55e',
              textAlign: 'center',
            }}
          >
            <div
              style={{
                fontFamily: 'var(--font-pixel)',
                fontSize: '8px',
                color: '#86efac',
                marginBottom: '8px',
                lineHeight: 1.5,
              }}
            >
              DIRECT ANDROID APK
            </div>
            <a
              href={ANDROID_APK_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="pixel-tab pixel-tab-sm"
              style={{ display: 'inline-block', borderColor: '#22c55e', color: '#86efac' }}
            >
              {'\u{1F4E6}'} DOWNLOAD APK
            </a>
          </div>
        )}

        {(!isAndroid || isIos) && (
          <div
            style={{
              padding: '12px',
              background: '#0b1021',
              border: `2px solid ${isIos ? '#22d3ee' : '#334a8a'}`,
              marginBottom: '12px',
            }}
          >
            <div
              style={{
                fontFamily: 'var(--font-pixel)',
                fontSize: '9px',
                color: '#22d3ee',
                marginBottom: '8px',
              }}
            >
              iPHONE / iPAD (SAFARI)
            </div>
            <ul className="modal-list" style={{ fontSize: '18px' }}>
              <li>Tap the Share button in Safari.</li>
              <li>Scroll down and tap &ldquo;Add to Home Screen&rdquo;.</li>
              <li>Keep &ldquo;Open as Web App&rdquo; on and tap &ldquo;Add&rdquo;.</li>
            </ul>
          </div>
        )}

        {!isIos && (
          <div
            style={{
              padding: '12px',
              background: '#0b1021',
              border: `2px solid ${isAndroid ? '#22c55e' : '#334a8a'}`,
              marginBottom: '14px',
            }}
          >
            <div
              style={{
                fontFamily: 'var(--font-pixel)',
                fontSize: '9px',
                color: '#86efac',
                marginBottom: '8px',
              }}
            >
              ANDROID (CHROME) / DESKTOP
            </div>
            <ul className="modal-list" style={{ fontSize: '18px' }}>
              <li>Tap the browser menu ({'\u22EE'}) or address-bar install icon.</li>
              <li>Select &ldquo;Install app&rdquo; or &ldquo;Add to Home screen&rdquo;.</li>
              <li>Launch Gaming Arena full-screen from your Home screen.</li>
            </ul>
          </div>
        )}

        <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            style={{ borderColor: '#22d3ee', color: '#22d3ee' }}
            onClick={onShare}
          >
            {shareLabel || '\u{1F4E4} SHARE LINK'}
          </button>
          <button type="button" className="pixel-tab pixel-tab-sm" onClick={onClose}>
            CLOSE
          </button>
        </div>
      </div>
    </div>
  );
}