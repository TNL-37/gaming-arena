import { useState, useEffect } from 'react';
import { supabase, isSupabaseConfigured } from '../../supabaseClient';

const CATEGORIES = [
  { id: 'bug', label: 'BUG REPORT' },
  { id: 'gameplay', label: 'GAMEPLAY' },
  { id: 'suggestion', label: 'SUGGESTION' },
  { id: 'account', label: 'ACCOUNT / COINS' },
  { id: 'other', label: 'OTHER' },
];

const ERROR_MESSAGES = {
  missing_auth: 'Please sign in with Google to send feedback.',
  unauthorized: 'Your session expired. Sign in again and retry.',
  message_too_short: 'Please write at least 10 characters describing your issue.',
  message_too_long: 'Please keep your message under 1,500 characters.',
  rate_limited: 'You have sent several reports recently. Please try again later.',
  save_failed: 'Could not save your feedback right now. Please try again.',
};

export default function FeedbackModal({ lockState, onSignIn, onClose }) {
  const [category, setCategory] = useState('bug');
  const [message, setMessage] = useState('');
  const [senderEmail, setSenderEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);

  const isSignedIn = Boolean(isSupabaseConfigured && supabase && lockState === 'ready');

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (!isSignedIn) return undefined;
    let cancelled = false;
    supabase.auth.getUser().then(({ data }) => {
      if (!cancelled && data?.user?.email) {
        setSenderEmail(data.user.email);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isSignedIn]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting || !isSignedIn) return;

    const trimmed = message.trim();
    if (trimmed.length < 10) {
      setError(ERROR_MESSAGES.message_too_short);
      return;
    }
    if (trimmed.length > 1500) {
      setError(ERROR_MESSAGES.message_too_long);
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const { data, error: invokeErr } = await supabase.functions.invoke('feedback-server', {
        body: { category, message: trimmed },
      });

      if (invokeErr) {
        let code = '';
        try {
          const ctxBody = await invokeErr.context?.json?.();
          code = ctxBody?.error || '';
        } catch {
          code = '';
        }
        setError(ERROR_MESSAGES[code] || 'Could not send feedback. Please try again.');
        setSubmitting(false);
        return;
      }

      if (!data?.ok) {
        setError(ERROR_MESSAGES[data?.error] || 'Could not send feedback. Please try again.');
        setSubmitting(false);
        return;
      }

      setSent(true);
      setMessage('');
    } catch {
      setError('Network error sending feedback. Please try again.');
    }
    setSubmitting(false);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel"
        style={{ '--modal-color': '#22d3ee', maxWidth: '500px' }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="modal-close-btn"
          aria-label="Close feedback"
          onClick={onClose}
        >
          {'\u2715'}
        </button>

        <h2 className="modal-title">{'\u{1F4E9}'} SEND FEEDBACK</h2>

        {!isSignedIn ? (
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '14px', alignItems: 'center' }}>
            <p style={{ color: '#cbd5e1', fontSize: '18px', lineHeight: 1.4 }}>
              Sign in with Google to submit a bug report or suggestion. Your account email is linked privately as the reply address.
            </p>
            {lockState === 'signed_out' && onSignIn && (
              <button
                type="button"
                className="pixel-btn"
                style={{ '--card-color': '#facc15', width: 'auto' }}
                onClick={() => {
                  onClose();
                  onSignIn();
                }}
              >
                SIGN IN WITH GOOGLE
              </button>
            )}
          </div>
        ) : sent ? (
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '14px', alignItems: 'center' }}>
            <div style={{ fontSize: '36px' }}>{'\u2705'}</div>
            <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '11px', color: '#22c55e', lineHeight: 1.5 }}>
              FEEDBACK SENT!
            </div>
            <p style={{ color: '#cbd5e1', fontSize: '18px', lineHeight: 1.4 }}>
              Thanks for reporting this. If we follow up, our reply will go to your account email
              {senderEmail ? ` (${senderEmail})` : ''}.
            </p>
            <button type="button" className="pixel-tab" style={{ borderColor: '#22d3ee', color: '#22d3ee' }} onClick={onClose}>
              CLOSE
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px', textAlign: 'left' }}>
            <p style={{ color: '#cbd5e1', fontSize: '16px', lineHeight: 1.35, margin: 0 }}>
              Found a bug or have an idea? Your Google account email
              {senderEmail ? ` (${senderEmail})` : ''} is sent privately as Reply-To so we can follow up. Our inbox email stays hidden.
            </p>

            <div>
              <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#facc15', marginBottom: '6px' }}>
                CATEGORY
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {CATEGORIES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`pixel-tab pixel-tab-sm ${category === c.id ? 'active' : ''}`}
                    onClick={() => setCategory(c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                <label
                  htmlFor="feedback-message-box"
                  style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#22d3ee' }}
                >
                  DESCRIBE THE ISSUE
                </label>
                <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#94a3b8' }}>
                  {message.length}/1500
                </span>
              </div>
              <textarea
                id="feedback-message-box"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                maxLength={1500}
                rows={5}
                placeholder="Tell us what happened, which game it was, and what device/browser you used..."
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  resize: 'vertical',
                  padding: '10px 12px',
                  background: '#0b1021',
                  border: '2px solid #334a8a',
                  color: '#f8fafc',
                  fontSize: '16px',
                  lineHeight: 1.4,
                  fontFamily: 'inherit',
                }}
              />
            </div>

            {error && (
              <div
                style={{
                  background: '#7f1d1d',
                  border: '2px solid #f43f5e',
                  color: '#fecdd3',
                  padding: '8px 10px',
                  fontSize: '15px',
                  lineHeight: 1.35,
                }}
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              className="pixel-btn"
              disabled={submitting}
              style={{ '--card-color': '#22d3ee' }}
            >
              {submitting ? 'SENDING...' : 'SEND FEEDBACK'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}