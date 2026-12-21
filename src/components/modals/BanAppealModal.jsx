import { useState, useEffect } from 'react';
import { supabase } from '../../supabaseClient';

export default function BanAppealModal({ userId, bannedInfo, onClose }) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [latestAppeal, setLatestAppeal] = useState(null);
  const [submittedEmailSent, setSubmittedEmailSent] = useState(null);

  useEffect(() => {
    if (!supabase || !userId) return undefined;
    let cancelled = false;
    supabase
      .from('ban_appeals')
      .select('id, status, email_sent, message, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(1)
      .then(({ data, error: qErr }) => {
        if (!cancelled && !qErr && Array.isArray(data) && data[0]) {
          setLatestAppeal(data[0]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!supabase || busy) return;
    const trimmed = message.trim();
    if (trimmed.length < 10) {
      setError('Please write at least 10 characters explaining your request.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const { data, error: invokeErr } = await supabase.functions.invoke('chat-server', {
        body: { action: 'submit_appeal', message: trimmed },
      });
      if (invokeErr) {
        setError('Could not submit request. Please try again.');
        setBusy(false);
        return;
      }
      if (!data?.ok) {
        const map = {
          not_banned: 'Your account is not suspended.',
          invalid_appeal_length: 'Message must be between 10 and 1000 characters.',
          appeal_rate_limited: 'You already submitted a recovery request in the last 24 hours.',
        };
        setError(map[data?.error] || 'Could not submit request. Please try again.');
        setBusy(false);
        return;
      }
      setLatestAppeal(data.appeal || { status: 'pending', created_at: new Date().toISOString() });
      setSubmittedEmailSent(Boolean(data.emailSent));
      setMessage('');
    } catch {
      setError('Network error submitting request.');
    }
    setBusy(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Request account recovery"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1350,
        background: 'rgba(2, 6, 23, 0.85)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '460px',
          background: '#0b1021',
          border: '4px solid #facc15',
          padding: '22px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          textAlign: 'left',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
          <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: '11px', color: '#facc15' }}>
            {'\u{1F4E8}'} REQUEST ACCOUNT RECOVERY
          </h2>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            aria-label="Close"
            onClick={onClose}
          >
            {'\u00D7'}
          </button>
        </div>

        {bannedInfo?.reason && (
          <div style={{ fontSize: '14px', color: '#fda4af', background: '#4c0519', border: '2px solid #f43f5e', padding: '8px 10px' }}>
            <strong>Reason:</strong> {bannedInfo.reason}
          </div>
        )}

        {latestAppeal && (
          <div style={{ fontSize: '14px', color: '#bae6fd', background: '#082f49', border: '2px solid #0ea5e9', padding: '8px 10px', lineHeight: 1.4 }}>
            <strong>Latest Appeal:</strong> {String(latestAppeal.status || 'pending').toUpperCase()}{' '}
            ({new Date(latestAppeal.created_at).toLocaleString()})
            {submittedEmailSent === true && ' — Emailed to admin.'}
            {submittedEmailSent === false && ' — Saved for admin review.'}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <label style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#cbd5e1' }}>
            EXPLAIN WHY YOUR ACCOUNT SHOULD BE RESTORED (10–1000 CHARS):
          </label>
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={1000}
            rows={4}
            placeholder="Write a brief, polite explanation for review..."
            style={{
              width: '100%',
              padding: '10px',
              background: '#131b36',
              border: '2px solid #334a8a',
              color: '#f8fafc',
              fontSize: '15px',
              resize: 'vertical',
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ color: '#94a3b8', fontSize: '13px' }}>{message.trim().length}/1000</span>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button type="button" className="pixel-tab pixel-tab-sm" onClick={onClose}>
                CANCEL
              </button>
              <button
                type="submit"
                disabled={busy}
                className="pixel-btn"
                style={{ '--card-color': '#22c55e', padding: '8px 14px' }}
              >
                {busy ? 'SENDING...' : 'SEND REQUEST'}
              </button>
            </div>
          </div>
        </form>

        {error && (
          <div style={{ color: '#fecdd3', background: '#7f1d1d', border: '2px solid #f43f5e', padding: '8px 10px', fontSize: '14px' }}>
            {error}
          </div>
        )}
      </div>
    </div>
  );
}