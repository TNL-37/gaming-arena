import { useState, useEffect } from 'react';
import { getFriendPresence } from '../../useFriendsAndPresence';

const ERROR_TEXT = {
  already_friends: 'You are already friends.',
  request_already_sent: 'Friend request already sent.',
  too_many_requests: 'Too many pending requests. Wait for replies first.',
  player_unavailable: 'That player is unavailable.',
  player_not_found: 'Player not found.',
  account_banned: 'Your account is suspended.',
};

function StatusBadge({ presence }) {
  const status = presence?.status || 'offline';
  if (status === 'in_game') {
    return (
      <span
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: '7px',
          padding: '3px 6px',
          border: '1px solid #facc15',
          background: 'rgba(250, 204, 21, 0.14)',
          color: '#fef08a',
          whiteSpace: 'nowrap',
        }}
      >
        {'\u25CF'} IN GAME{presence.gameTitle ? ` \u2022 ${presence.gameTitle}` : ''}
      </span>
    );
  }
  if (status === 'online') {
    return (
      <span
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: '7px',
          padding: '3px 6px',
          border: '1px solid #22c55e',
          background: 'rgba(34, 197, 94, 0.14)',
          color: '#86efac',
          whiteSpace: 'nowrap',
        }}
      >
        {'\u25CF'} ONLINE
      </span>
    );
  }
  return (
    <span
      style={{
        fontFamily: 'var(--font-pixel)',
        fontSize: '7px',
        padding: '3px 6px',
        border: '1px solid #475569',
        background: 'rgba(71, 85, 105, 0.2)',
        color: '#94a3b8',
        whiteSpace: 'nowrap',
      }}
    >
      {'\u25CB'} OFFLINE
    </span>
  );
}

export default function FriendsModal({
  lockState,
  onSignIn,
  social,
  onClose,
}) {
  const [tab, setTab] = useState('friends');
  const [query, setQuery] = useState('');
  const [searchState, setSearchState] = useState({ query: '', players: [] });
  const [busyId, setBusyId] = useState(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const isSignedIn = lockState === 'ready' && Boolean(social);
  const friends = social?.friends || [];
  const incoming = social?.incoming || [];
  const outgoing = social?.outgoing || [];
  const friendStatuses = social?.friendStatuses || {};

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const trimmedQuery = query.trim();
  const isQueryActive = isSignedIn && tab === 'search' && trimmedQuery.length >= 2;
  const searchResults =
    isQueryActive && searchState.query === trimmedQuery ? searchState.players : [];
  const searching = isQueryActive && searchState.query !== trimmedQuery;

  useEffect(() => {
    if (!isQueryActive) return undefined;

    let cancelled = false;
    const timer = setTimeout(async () => {
      const res = await social.searchPlayers(trimmedQuery);
      if (cancelled) return;
      if (res.ok) {
        setSearchState({ query: trimmedQuery, players: res.players });
      } else {
        setSearchState({ query: trimmedQuery, players: [] });
        setError('Could not search players. Please try again.');
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isQueryActive, trimmedQuery, social]);

  const sortedFriends = [...friends].sort((a, b) => {
    const rank = { in_game: 0, online: 1, offline: 2 };
    const ra = rank[getFriendPresence(friendStatuses, a.id).status] ?? 2;
    const rb = rank[getFriendPresence(friendStatuses, b.id).status] ?? 2;
    if (ra !== rb) return ra - rb;
    return String(a.username || '').localeCompare(String(b.username || ''));
  });

  const handleAdd = async (targetId) => {
    if (busyId) return;
    setBusyId(targetId);
    setError('');
    setNotice('');
    const res = await social.sendFriendRequest(targetId);
    setBusyId(null);
    if (!res?.ok) {
      setError(ERROR_TEXT[res?.error] || 'Could not send friend request.');
      return;
    }
    setSearchState((prev) => ({
      ...prev,
      players: prev.players.map((p) =>
        p.id === targetId
          ? { ...p, relation: res.status === 'accepted' ? 'friends' : 'outgoing' }
          : p
      ),
    }));
    setNotice(res.auto_accepted ? 'Friend request accepted!' : 'Friend request sent!');
  };

  const handleRespond = async (targetId, action) => {
    if (busyId) return;
    setBusyId(targetId);
    setError('');
    setNotice('');
    const res = await social.respondFriendRequest(targetId, action);
    setBusyId(null);
    if (!res?.ok) {
      setError('Could not update friend request.');
      return;
    }
    setSearchState((prev) => ({
      ...prev,
      players: prev.players.map((p) =>
        p.id === targetId
          ? { ...p, relation: action === 'accept' ? 'friends' : 'none' }
          : p
      ),
    }));
    setNotice(action === 'accept' ? 'Added to your friends list!' : 'Request declined.');
  };

  const handleRemove = async (targetId) => {
    if (busyId) return;
    setBusyId(targetId);
    setError('');
    setNotice('');
    const res = await social.removeFriend(targetId);
    setBusyId(null);
    setConfirmRemoveId(null);
    if (!res?.ok) {
      setError('Could not remove friend.');
      return;
    }
    setNotice('Removed.');
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel modal-panel-wide"
        style={{ '--modal-color': '#22c55e', maxWidth: '560px' }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="modal-close-btn"
          aria-label="Close friends"
          onClick={onClose}
        >
          {'\u2715'}
        </button>

        <h2 className="modal-title">{'\u{1F465}'} FRIENDS</h2>

        {!isSignedIn ? (
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '14px', alignItems: 'center' }}>
            <p style={{ color: '#cbd5e1', fontSize: '18px', lineHeight: 1.4 }}>
              Sign in with Google to add friends, see who is online or in a game, and send room invites.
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
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`pixel-tab pixel-tab-sm ${tab === 'friends' ? 'active' : ''}`}
                onClick={() => { setTab('friends'); setError(''); setNotice(''); }}
              >
                FRIENDS ({friends.length})
              </button>
              <button
                type="button"
                className={`pixel-tab pixel-tab-sm ${tab === 'search' ? 'active' : ''}`}
                onClick={() => { setTab('search'); setError(''); setNotice(''); }}
              >
                + SEARCH / ADD
              </button>
              <button
                type="button"
                className={`pixel-tab pixel-tab-sm ${tab === 'requests' ? 'active' : ''}`}
                style={incoming.length > 0 ? { borderColor: '#facc15', color: '#facc15' } : undefined}
                onClick={() => { setTab('requests'); setError(''); setNotice(''); }}
              >
                REQUESTS ({incoming.length})
              </button>
            </div>

            {notice && (
              <div style={{ background: '#14532d', border: '2px solid #22c55e', color: '#bbf7d0', padding: '7px 10px', fontSize: '15px' }}>
                {notice}
              </div>
            )}
            {error && (
              <div style={{ background: '#7f1d1d', border: '2px solid #f43f5e', color: '#fecdd3', padding: '7px 10px', fontSize: '15px' }}>
                {error}
              </div>
            )}

            {tab === 'friends' && (
              sortedFriends.length === 0 ? (
                <p style={{ color: '#94a3b8', fontSize: '18px', textAlign: 'center', padding: '16px 0' }}>
                  No friends yet. Open <strong>+ SEARCH / ADD</strong> to find players by username!
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '340px', overflowY: 'auto' }}>
                  {sortedFriends.map((f) => {
                    const presence = getFriendPresence(friendStatuses, f.id);
                    const confirming = confirmRemoveId === f.id;
                    return (
                      <div
                        key={f.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '10px',
                          flexWrap: 'wrap',
                          background: '#0b1021',
                          border: '2px solid #263566',
                          padding: '10px 12px',
                        }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', minWidth: 0 }}>
                          <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '10px', color: '#f8fafc', overflowWrap: 'anywhere' }}>
                            @{f.username}
                          </span>
                          <div>
                            <StatusBadge presence={presence} />
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          {confirming ? (
                            <>
                              <button
                                type="button"
                                className="pixel-tab pixel-tab-sm"
                                disabled={busyId === f.id}
                                style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
                                onClick={() => handleRemove(f.id)}
                              >
                                CONFIRM
                              </button>
                              <button
                                type="button"
                                className="pixel-tab pixel-tab-sm"
                                onClick={() => setConfirmRemoveId(null)}
                              >
                                CANCEL
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="pixel-tab pixel-tab-sm"
                              style={{ borderColor: '#64748b', color: '#cbd5e1' }}
                              onClick={() => setConfirmRemoveId(f.id)}
                            >
                              REMOVE
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            )}

            {tab === 'search' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <input
                  type="text"
                  value={query}
                  onChange={(e) => {
                    const next = e.target.value;
                    setQuery(next);
                    if (next.trim().length < 2) {
                      setSearchState({ query: '', players: [] });
                    }
                  }}
                  maxLength={20}
                  placeholder="Type a username (min 2 chars)..."
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '10px 12px',
                    background: '#0b1021',
                    border: '2px solid #334a8a',
                    color: '#f8fafc',
                    fontFamily: 'var(--font-pixel)',
                    fontSize: '10px',
                  }}
                />
                {query.trim().length < 2 ? (
                  <p style={{ color: '#94a3b8', fontSize: '16px', textAlign: 'center', padding: '10px 0' }}>
                    Enter at least 2 characters to search players.
                  </p>
                ) : searching ? (
                  <p style={{ color: '#94a3b8', fontFamily: 'var(--font-pixel)', fontSize: '9px', textAlign: 'center', padding: '12px 0' }}>
                    SEARCHING...
                  </p>
                ) : searchResults.length === 0 ? (
                  <p style={{ color: '#94a3b8', fontSize: '16px', textAlign: 'center', padding: '10px 0' }}>
                    No players found matching &ldquo;{query.trim()}&rdquo;.
                  </p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '300px', overflowY: 'auto' }}>
                    {searchResults.map((p) => (
                      <div
                        key={p.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '10px',
                          background: '#0b1021',
                          border: '2px solid #263566',
                          padding: '10px 12px',
                        }}
                      >
                        <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '10px', color: '#f8fafc', overflowWrap: 'anywhere' }}>
                          @{p.username}
                        </span>
                        {p.relation === 'friends' ? (
                          <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#22c55e' }}>
                            FRIENDS
                          </span>
                        ) : p.relation === 'outgoing' ? (
                          <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#facc15' }}>
                            PENDING
                          </span>
                        ) : p.relation === 'incoming' ? (
                          <button
                            type="button"
                            className="pixel-tab pixel-tab-sm"
                            disabled={busyId === p.id}
                            style={{ borderColor: '#22c55e', color: '#86efac' }}
                            onClick={() => handleRespond(p.id, 'accept')}
                          >
                            ACCEPT
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="pixel-tab pixel-tab-sm"
                            disabled={busyId === p.id}
                            style={{ borderColor: '#22d3ee', color: '#22d3ee' }}
                            onClick={() => handleAdd(p.id)}
                          >
                            {busyId === p.id ? '...' : '+ ADD'}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === 'requests' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', maxHeight: '340px', overflowY: 'auto' }}>
                <div>
                  <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#facc15', marginBottom: '6px' }}>
                    INCOMING ({incoming.length})
                  </div>
                  {incoming.length === 0 ? (
                    <p style={{ color: '#94a3b8', fontSize: '15px', margin: '4px 0' }}>No incoming requests.</p>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      {incoming.map((req) => (
                        <div
                          key={req.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '8px',
                            flexWrap: 'wrap',
                            background: '#0b1021',
                            border: '2px solid #facc15',
                            padding: '9px 12px',
                          }}
                        >
                          <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '10px', color: '#f8fafc' }}>
                            @{req.username}
                          </span>
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <button
                              type="button"
                              className="pixel-tab pixel-tab-sm"
                              disabled={busyId === req.user_id}
                              style={{ borderColor: '#22c55e', color: '#86efac' }}
                              onClick={() => handleRespond(req.user_id, 'accept')}
                            >
                              ACCEPT
                            </button>
                            <button
                              type="button"
                              className="pixel-tab pixel-tab-sm"
                              disabled={busyId === req.user_id}
                              style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
                              onClick={() => handleRespond(req.user_id, 'decline')}
                            >
                              DECLINE
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#22d3ee', marginBottom: '6px' }}>
                    SENT ({outgoing.length})
                  </div>
                  {outgoing.length === 0 ? (
                    <p style={{ color: '#94a3b8', fontSize: '15px', margin: '4px 0' }}>No outgoing requests.</p>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      {outgoing.map((req) => (
                        <div
                          key={req.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '8px',
                            background: '#0b1021',
                            border: '2px solid #263566',
                            padding: '9px 12px',
                          }}
                        >
                          <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '10px', color: '#cbd5e1' }}>
                            @{req.username}
                          </span>
                          <button
                            type="button"
                            className="pixel-tab pixel-tab-sm"
                            disabled={busyId === req.user_id}
                            style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
                            onClick={() => handleRemove(req.user_id)}
                          >
                            CANCEL
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}