import { handleOptions, jsonResponse, logEvent, mapRpcError, readJsonWithLimit } from '../_shared/http.ts';
import { containsProfanity, QUICK_CHAT_PRESETS } from '../_shared/profanity.ts';

export interface ChatRpcError {
  code?: string;
  message?: string;
}

export interface ChatQueryResult<T = unknown> {
  data: T | null;
  error: ChatRpcError | null;
}

export interface ChatUser {
  id: string;
  email?: string | null;
}

export interface ChatUserClient {
  auth: {
    getUser: () => Promise<{
      data: { user: ChatUser | null };
      error: ChatRpcError | null;
    }>;
  };
}

export interface ChatAdminClient {
  rpc: (
    fn: string,
    args: Record<string, unknown>
  ) => Promise<ChatQueryResult<Record<string, unknown>>>;
  from: (table: string) => {
    select: (cols: string) => {
      eq: (col: string, val: unknown) => {
        maybeSingle: () => Promise<ChatQueryResult<Record<string, unknown>>>;
      };
    };
    update: (values: Record<string, unknown>) => {
      eq: (col: string, val: unknown) => Promise<{ error: ChatRpcError | null }>;
    };
  };
}

export interface ChatHandlerDeps {
  getEnv: (key: string) => string | undefined;
  createUserClient: (url: string, anonKey: string, authHeader: string) => ChatUserClient;
  createAdminClient: (url: string, serviceKey: string) => ChatAdminClient;
  fetchFn?: typeof fetch;
}

export function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function sendAppealEmail({
  appeal,
  adminEmail,
  resendKey,
  fromEmail,
  fetchFn,
}: {
  appeal: Record<string, unknown>;
  adminEmail: string;
  resendKey: string;
  fromEmail: string;
  fetchFn: typeof fetch;
}): Promise<boolean> {
  const username = String(appeal.username || 'unknown');
  const userEmail = String(appeal.user_email || 'unknown');
  const userId = String(appeal.user_id || '');
  const bannedReason = String(appeal.banned_reason || 'Not specified');
  const message = String(appeal.message || '');
  const appealId = String(appeal.id || '');
  const createdAt = String(appeal.created_at || new Date().toISOString());

  const subject = `[Gaming Arena] Ban Recovery Request — @${username}`;
  const html = `
    <div style="font-family:monospace;line-height:1.5;color:#111827">
      <h2>Gaming Arena — Account Recovery Appeal</h2>
      <p><strong>Appeal ID:</strong> ${escapeHtml(appealId)}</p>
      <p><strong>Username:</strong> @${escapeHtml(username)}</p>
      <p><strong>User Email:</strong> ${escapeHtml(userEmail)}</p>
      <p><strong>User ID:</strong> ${escapeHtml(userId)}</p>
      <p><strong>Ban Reason:</strong> ${escapeHtml(bannedReason)}</p>
      <p><strong>Submitted At:</strong> ${escapeHtml(createdAt)}</p>
      <hr />
      <p><strong>Player Message:</strong></p>
      <p style="white-space:pre-wrap;background:#f3f4f6;padding:12px;border-radius:6px">${escapeHtml(message)}</p>
      <hr />
      <p>To approve, open <strong>/admin</strong> on Gaming Arena and unban <strong>@${escapeHtml(username)}</strong> (unbanning resets chat warnings and any active mute to 0).</p>
    </div>
  `;

  try {
    const res = await fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [adminEmail],
        reply_to: userEmail.includes('@') ? userEmail : undefined,
        subject,
        html,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      logEvent('warn', 'chat-server', 'appeal_email_failed', {
        status: res.status,
        detail: errText.slice(0, 200),
      });
      return false;
    }
    return true;
  } catch (err) {
    logEvent('warn', 'chat-server', 'appeal_email_exception', {
      message: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

export function createChatHandler(deps: ChatHandlerDeps) {
  const fetchFn = deps.fetchFn ?? fetch;

  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return handleOptions(req);

    try {
      const supabaseUrl = deps.getEnv('SUPABASE_URL') || '';
      const anonKey = deps.getEnv('SUPABASE_ANON_KEY') || '';
      const serviceKey = deps.getEnv('SUPABASE_SERVICE_ROLE_KEY') || '';

      const authHeader = req.headers.get('Authorization');
      if (!authHeader) {
        return jsonResponse(req, { ok: false, error: 'missing_auth' }, 401);
      }

      const userClient = deps.createUserClient(supabaseUrl, anonKey, authHeader);
      const {
        data: { user },
        error: authErr,
      } = await userClient.auth.getUser();

      if (authErr || !user) {
        return jsonResponse(req, { ok: false, error: 'unauthorized' }, 401);
      }

      const admin = deps.createAdminClient(supabaseUrl, serviceKey);
      const parsedBody = await readJsonWithLimit(req, 16384);
      if (!parsedBody.ok) {
        return jsonResponse(req, { ok: false, error: 'payload_too_large' }, 413);
      }
      const body = parsedBody.body;
      const action = String(body?.action || '');

      if (action === 'send') {
        const code = String(body?.code || '').trim().toUpperCase();
        const kind = body?.kind === 'quick' ? 'quick' : 'text';

        if (!code || code.length < 4 || code.length > 12) {
          return jsonResponse(req, { ok: false, error: 'invalid_room' });
        }

        if (kind === 'quick') {
          const presetKey = String(body?.preset || '');
          const presetText = Object.hasOwn(QUICK_CHAT_PRESETS, presetKey)
            ? QUICK_CHAT_PRESETS[presetKey]
            : undefined;
          if (!presetText) {
            return jsonResponse(req, { ok: false, error: 'invalid_preset' });
          }
          const { data, error } = await admin.rpc('online_send_chat_message', {
            p_code: code,
            p_user_id: user.id,
            p_kind: 'quick',
            p_body: presetText,
          });
          if (error) {
            return jsonResponse(req, { ok: false, error: mapRpcError('chat-server', action, error) });
          }
          return jsonResponse(req, data);
        }

        const text = String(body?.text || '').trim();
        if (!text || text.length > 160) {
          return jsonResponse(req, { ok: false, error: 'invalid_message' });
        }

        const { data: bannedRow } = await admin
          .from('banned_users')
          .select('user_id')
          .eq('user_id', user.id)
          .maybeSingle();
        if (bannedRow) {
          return jsonResponse(req, { ok: false, error: 'account_banned' });
        }

        const { data: warnRow } = await admin
          .from('chat_warnings')
          .select('strike_count, muted_until')
          .eq('user_id', user.id)
          .maybeSingle();
        if (
          warnRow &&
          typeof warnRow.muted_until === 'string' &&
          Date.parse(warnRow.muted_until) > Date.now()
        ) {
          const { data: admData } = await admin
            .from('admin_users')
            .select('user_id')
            .eq('user_id', user.id)
            .maybeSingle();
          if (!admData) {
            return jsonResponse(req, {
              ok: false,
              error: 'chat_muted',
              muted: true,
              mutedUntil: warnRow.muted_until,
            });
          }
        }

        if (containsProfanity(text)) {
          const { data: strikeData, error: strikeErr } = await admin.rpc(
            'online_record_chat_strike',
            {
              p_user_id: user.id,
              p_room_code: code,
              p_reason: 'profanity_chat',
            }
          );
          if (strikeErr) {
            return jsonResponse(req, {
              ok: false,
              error: mapRpcError('chat-server', action, strikeErr),
            });
          }
          if (strikeData?.error === 'account_banned') {
            return jsonResponse(req, { ok: false, error: 'account_banned' });
          }
          if (strikeData?.error === 'chat_muted') {
            return jsonResponse(req, {
              ok: false,
              error: 'chat_muted',
              strikes: Number(strikeData?.strikes) || 3,
              maxStrikes: Number(strikeData?.max_strikes) || 5,
              muted: true,
              mutedUntil: typeof strikeData?.muted_until === 'string' ? strikeData.muted_until : null,
              banned: false,
              adminExempt: false,
            });
          }
          const isBannedNow = Boolean(strikeData?.banned);
          return jsonResponse(req, {
            ok: false,
            error: isBannedNow ? 'profanity_banned' : 'profanity_warning',
            strikes: Number(strikeData?.strikes) || 1,
            maxStrikes: Number(strikeData?.max_strikes) || 5,
            muted: Boolean(strikeData?.muted),
            mutedUntil: typeof strikeData?.muted_until === 'string' ? strikeData.muted_until : null,
            banned: isBannedNow,
            adminExempt: Boolean(strikeData?.admin_exempt),
          });
        }

        const { data, error } = await admin.rpc('online_send_chat_message', {
          p_code: code,
          p_user_id: user.id,
          p_kind: 'text',
          p_body: text,
        });
        if (error) {
          return jsonResponse(req, { ok: false, error: mapRpcError('chat-server', action, error) });
        }
        return jsonResponse(req, data);
      }

      if (action === 'submit_appeal') {
        const message = String(body?.message || '').trim();
        if (message.length < 10 || message.length > 1000) {
          return jsonResponse(req, { ok: false, error: 'invalid_appeal_length' });
        }

        const { data, error } = await admin.rpc('online_submit_ban_appeal', {
          p_user_id: user.id,
          p_user_email: user.email || '',
          p_message: message,
        });
        if (error) {
          return jsonResponse(req, { ok: false, error: mapRpcError('chat-server', action, error) });
        }
        const appeal = data?.appeal as Record<string, unknown> | undefined;
        if (!data?.ok || !appeal) {
          return jsonResponse(req, data);
        }

        const resendKey = (deps.getEnv('RESEND_API_KEY') || '').trim();
        const adminEmail = (deps.getEnv('ADMIN_APPEAL_EMAIL') || '').trim();
        const fromEmail =
          (deps.getEnv('APPEAL_FROM_EMAIL') || '').trim() ||
          'Gaming Arena <onboarding@resend.dev>';

        let emailSent = false;
        if (resendKey && adminEmail) {
          emailSent = await sendAppealEmail({
            appeal,
            adminEmail,
            resendKey,
            fromEmail,
            fetchFn,
          });
          if (emailSent) {
            await admin
              .from('ban_appeals')
              .update({ email_sent: true })
              .eq('id', appeal.id);
          }
        } else {
          logEvent('warn', 'chat-server', 'appeal_email_not_configured', {
            appeal_id: appeal.id,
          });
        }

        return jsonResponse(req, {
          ok: true,
          appeal: { ...appeal, email_sent: emailSent },
          emailSent,
        });
      }

      return jsonResponse(req, { ok: false, error: 'invalid_action' }, 400);
    } catch (err) {
      logEvent('error', 'chat-server', 'unhandled_exception', {
        message: err instanceof Error ? err.message : String(err),
      });
      return jsonResponse(req, { ok: false, error: 'server_error' }, 500);
    }
  };
}