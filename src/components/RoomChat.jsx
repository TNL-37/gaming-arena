import { useState, useEffect, useRef, useCallback } from 'react';
import { supabase } from '../supabaseClient';
import { playSound } from '../soundEngine';

const QUICK_BUTTONS = [
  { key: 'glhf', label: 'GLHF' },
  { key: 'nice', label: 'NICE' },
  { key: 'gg', label: 'GG' },
  { key: 'oops', label: 'OOPS' },
  { key: 'whoa', label: 'WHOA' },
  { key: 'hurry', label: 'TURN!' },
  { key: 'wp', label: 'WP' },
  { key: 'rematch', label: 'REMATCH?' },
];

export default function RoomChat({
  roomCode,
  currentUserId,
  accentColor = '#22d3ee',
  onSyncWallet,
}) {
  const [open, setOpen] = useState(false);
  const [muted, setMuted] = useState(false);
  const [messages, setMessages] = useState([]);
  const [unread, setUnread] = useState(0);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const [strikes, setStrikes] = useState(0);
  const [mutedUntil, setMutedUntil] = useState(null);
  const [warningModal, setWarningModal] = useState(null);
  const listEndRef = useRef(null);
  const openRef = useRef(false);
  const mutedRef = useRef(false);

  useEffect(() => {
    openRef.current = open;
    mutedRef.current = muted;
  }, [open, muted]);

  useEffect(() => {
    if (open) {
      listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages, open]);

  useEffect(() => {
    if (!mutedUntil) return undefined;
    const remaining = Date.parse(mutedUntil) - Date.now();
    const delay = Number.isFinite(remaining) && remaining > 0
      ? Math.min(remaining, 2147483647)
      : 0;
    const id = setTimeout(() => setMutedUntil(null), delay);
    return () => clearTimeout(id);
  }, [mutedUntil]);

  // Initial message fetch + current strike count + Realtime inserts
  useEffect(() => {
    if (!supabase || !roomCode || !currentUserId) return undefined;
    let cancelled = false;

    supabase
      .from('room_messages')
      .select('id, room_code, sender_id, sender_username, kind, body, created_at')
      .eq('room_code', roomCode)
      .order('created_at', { ascending: true })
      .limit(80)
      .then(({ data, error }) => {
        if (!cancelled && !error && Array.isArray(data)) {
          setMessages(data);
        }
      });

    supabase
      .from('chat_warnings')
      .select('strike_count, strike_timestamps, muted_until')
      .eq('user_id', currentUserId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!cancelled && !error && data) {
          const cutoffMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
          const activeCount = Array.isArray(data.strike_timestamps)
            ? data.strike_timestamps.filter((ts) => Date.parse(ts) >= cutoffMs).length
            : Number(data.strike_count) || 0;
          setStrikes(Math.min(5, activeCount));
          if (data.muted_until && Date.parse(data.muted_until) > Date.now()) {
            setMutedUntil(data.muted_until);
          } else {
            setMutedUntil(null);
          }
        }
      });

    const ch = supabase
      .channel(`room-chat-${roomCode}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'room_messages',
          filter: `room_code=eq.${roomCode}`,
        },
        (payload) => {
          const msg = payload?.new;
          if (!msg?.id) return;
          setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
          if (msg.sender_id !== currentUserId) {
            if (!openRef.current) setUnread((n) => n + 1);
            if (!mutedRef.current) playSound('chat');
          }
        }
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(ch);
    };
  }, [roomCode, currentUserId]);

  const sendPayload = useCallback(
    async (payload) => {
      if (!supabase || !roomCode || sending) return;
      setSending(true);
      setNotice('');
      try {
        const { data, error } = await supabase.functions.invoke('chat-server', {
          body: { action: 'send', code: roomCode, ...payload },
        });
        if (error) {
          setNotice('Chat unavailable right now.');
          setSending(false);
          return;
        }
        if (!data?.ok) {
          if (data?.error === 'profanity_warning') {
            const count = Number(data.strikes) || 1;
            const maxS = Number(data.maxStrikes) || 5;
            const nextMutedUntil =
              data.muted && typeof data.mutedUntil === 'string' && Date.parse(data.mutedUntil) > Date.now()
                ? data.mutedUntil
                : null;
            setStrikes(count);
            if (nextMutedUntil) setMutedUntil(nextMutedUntil);
            setDraft('');
            setWarningModal({
              banned: false,
              muted: Boolean(nextMutedUntil),
              mutedUntil: nextMutedUntil,
              strikes: count,
              maxStrikes: maxS,
              adminExempt: Boolean(data.adminExempt),
            });
          } else if (data?.error === 'chat_muted') {
            const nextMutedUntil = data.mutedUntil || data.muted_until || null;
            if (nextMutedUntil) setMutedUntil(nextMutedUntil);
            setNotice(
              nextMutedUntil
                ? `Chat muted until ${new Date(nextMutedUntil).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST.`
                : 'Your chat is temporarily muted for 24 hours.'
            );
          } else if (data?.error === 'profanity_banned') {
            setStrikes(5);
            setMutedUntil(null);
            setDraft('');
            setWarningModal({
              banned: true,
              muted: false,
              mutedUntil: null,
              strikes: 5,
              maxStrikes: 5,
              adminExempt: false,
            });
            onSyncWallet?.();
          } else if (data?.error === 'account_banned') {
            onSyncWallet?.();
            setNotice('Your account is suspended.');
          } else if (data?.error === 'rate_limited') {
            setNotice('Slow down! Wait a second.');
          } else if (data?.error === 'invalid_message') {
            setNotice('Keep messages between 1 and 160 characters.');
          } else {
            setNotice('Could not send message.');
          }
          setSending(false);
          return;
        }

        if (payload.kind === 'text') setDraft('');
        if (data.message?.id) {
          setMessages((prev) =>
            prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message]
          );
        }
      } catch {
        setNotice('Network error sending message.');
      }
      setSending(false);
    },
    [roomCode, sending, onSyncWallet]
  );

  if (!supabase || !roomCode || !currentUserId) return null;
  const isChatMuted = Boolean(mutedUntil);
  const muteUntilLabel = isChatMuted
    ? `${new Date(mutedUntil).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST`
    : '';

  return (
    <>
      {!open ? (
        <button
          type="button"
          className="pixel-tab pixel-tab-sm room-chat-anchor-btn"
          style={{
            position: 'fixed',
            left: '14px',
            bottom: '14px',
            zIndex: 1090,
            borderColor: unread > 0 ? '#facc15' : accentColor,
            color: unread > 0 ? '#facc15' : '#e2e8f0',
            background: '#0b1021',
            boxShadow: '0 4px 16px rgba(0,0,0,0.55)',
          }}
          onClick={() => {
            setOpen(true);
            setUnread(0);
          }}
        >
          {'\u{1F4AC}'} CHAT{unread > 0 ? ` (${unread})` : ''}
        </button>
      ) : (
        <div
          role="region"
          aria-label="Room chat"
          className="room-chat-anchor-panel"
          style={{
            position: 'fixed',
            left: '14px',
            bottom: '14px',
            width: 'min(320px, calc(100vw - 28px))',
            height: 'min(380px, 60vh)',
            zIndex: 1090,
            background: '#0b1021',
            border: `3px solid ${accentColor}`,
            boxShadow: '0 8px 28px rgba(0,0,0,0.65)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '6px',
              padding: '7px 10px',
              background: '#131b36',
              borderBottom: '2px solid #263566',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
              <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: accentColor }}>
                {'\u{1F4AC}'} CHAT
              </span>
              {strikes > 0 && (
                <span
                  style={{
                    fontFamily: 'var(--font-pixel)',
                    fontSize: '7px',
                    color: '#fecdd3',
                    background: '#7f1d1d',
                    border: '1px solid #f43f5e',
                    padding: '1px 4px',
                  }}
                >
                  {'\u26A0'} {strikes}/5
                </span>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <button
                type="button"
                className="pixel-tab pixel-tab-sm"
                title={muted ? 'Unmute chat chime' : 'Mute chat chime'}
                aria-label={muted ? 'Unmute chat chime' : 'Mute chat chime'}
                style={{ padding: '3px 6px', fontSize: '10px', borderColor: '#334a8a' }}
                onClick={() => setMuted((m) => !m)}
              >
                {muted ? '\u{1F507}' : '\u{1F514}'}
              </button>
              <button
                type="button"
                className="pixel-tab pixel-tab-sm"
                aria-label="Minimize chat"
                style={{ padding: '3px 7px', fontSize: '10px', borderColor: '#64748b' }}
                onClick={() => setOpen(false)}
              >
                {'\u00D7'}
              </button>
            </div>
          </div>

          <div
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '8px 10px',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
            }}
          >
            {messages.length === 0 ? (
              <div style={{ color: '#94a3b8', fontSize: '14px', textAlign: 'center', marginTop: '14px' }}>
                No messages yet. Say GLHF!
              </div>
            ) : (
              messages.map((m) => {
                const isMine = m.sender_id === currentUserId;
                return (
                  <div
                    key={m.id}
                    style={{
                      alignSelf: isMine ? 'flex-end' : 'flex-start',
                      maxWidth: '88%',
                      background: isMine ? '#1e293b' : '#131b36',
                      border: `2px solid ${isMine ? accentColor : '#334a8a'}`,
                      padding: '5px 8px',
                      textAlign: 'left',
                    }}
                  >
                    <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '7px', color: isMine ? accentColor : '#facc15', marginBottom: '2px' }}>
                      @{m.sender_username}
                    </div>
                    <div style={{ color: '#f8fafc', fontSize: m.kind === 'quick' ? '14px' : '15px', lineHeight: 1.3, overflowWrap: 'anywhere' }}>
                      {m.body}
                    </div>
                  </div>
                );
              })
            )}
            <div ref={listEndRef} />
          </div>

          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '4px',
              padding: '6px 8px',
              borderTop: '2px solid #263566',
              background: '#0f172a',
            }}
          >
            {QUICK_BUTTONS.map((q) => (
              <button
                key={q.key}
                type="button"
                disabled={sending || isChatMuted}
                className="pixel-tab pixel-tab-sm"
                style={{
                  fontSize: '7px',
                  padding: '3px 6px',
                  borderColor: '#334a8a',
                  color: '#cbd5e1',
                }}
                onClick={() => sendPayload({ kind: 'quick', preset: q.key })}
              >
                {q.label}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!draft.trim()) return;
              sendPayload({ kind: 'text', text: draft.trim() });
            }}
            style={{
              display: 'flex',
              gap: '6px',
              padding: '8px',
              borderTop: '2px solid #263566',
              background: '#131b36',
            }}
          >
            <input
              type="text"
              value={draft}
              maxLength={160}
              disabled={isChatMuted}
              placeholder={isChatMuted ? 'Muted (24h)' : 'Message (keep it clean)'}
              onKeyDown={(e) => e.stopPropagation()}
              onChange={(e) => setDraft(e.target.value)}
              style={{
                flex: 1,
                minWidth: 0,
                padding: '6px 8px',
                background: '#0b1021',
                border: '2px solid #334a8a',
                color: '#f8fafc',
                fontSize: '14px',
              }}
            />
            <button
              type="submit"
              disabled={sending || isChatMuted || !draft.trim()}
              className="pixel-tab pixel-tab-sm"
              style={{ borderColor: accentColor, color: accentColor }}
            >
              {sending ? '...' : 'SEND'}
            </button>
          </form>

          {(notice || isChatMuted) && (
            <div style={{ padding: '4px 8px', background: '#450a0a', color: '#fecdd3', fontSize: '12px', textAlign: 'center' }}>
              {notice || `Chat muted until ${muteUntilLabel}.`}
            </div>
          )}
        </div>
      )}

      {warningModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={warningModal.banned ? 'Account suspended' : 'Chat warning'}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1300,
            background: 'rgba(2, 6, 23, 0.84)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: '400px',
              background: '#0b1021',
              border: `4px solid ${warningModal.banned ? '#f43f5e' : '#facc15'}`,
              padding: '22px 18px',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '12px',
            }}
          >
            <div
              style={{
                fontFamily: 'var(--font-pixel)',
                fontSize: '12px',
                color: warningModal.banned ? '#f43f5e' : '#facc15',
              }}
            >
              {warningModal.banned
                ? '\u{1F6AB} ACCOUNT SUSPENDED'
                : warningModal.muted
                  ? `\u{1F507} CHAT MUTED (24H) \u2022 ${warningModal.strikes}/${warningModal.maxStrikes}`
                  : `\u26A0\uFE0F WARNING ${warningModal.strikes}/${warningModal.maxStrikes}`}
            </div>
            <p style={{ color: '#e2e8f0', fontSize: '16px', lineHeight: 1.45 }}>
              {warningModal.banned
                ? 'Your message was blocked. Reaching 5 profanity warnings within 30 days automatically suspended your account. You can submit an account recovery appeal below.'
                : warningModal.adminExempt
                  ? 'Your message was blocked for profanity. (Admin accounts are exempt from automatic mutes and bans; regular accounts are muted for 24h at warning 3 and suspended at warning 5.)'
                  : warningModal.muted
                    ? `Your message was blocked for profanity. Warning ${warningModal.strikes} of ${warningModal.maxStrikes}: your chat is muted for 24 hours${warningModal.mutedUntil ? ` (until ${new Date(warningModal.mutedUntil).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST)` : ''}. Reaching ${warningModal.maxStrikes} warnings within 30 days bans your account.`
                    : `Your message was blocked for profanity. Warning ${warningModal.strikes} of ${warningModal.maxStrikes} (strikes expire after 30 days). Warning 3 mutes chat for 24 hours; warning ${warningModal.maxStrikes} bans your account.`}
            </p>
            <button
              type="button"
              className="pixel-tab"
              style={{
                borderColor: warningModal.banned ? '#f43f5e' : '#facc15',
                color: warningModal.banned ? '#fecdd3' : '#fef08a',
              }}
              onClick={() => setWarningModal(null)}
            >
              {warningModal.banned ? 'CLOSE' : 'I UNDERSTAND'}
            </button>
          </div>
        </div>
      )}
    </>
  );
}