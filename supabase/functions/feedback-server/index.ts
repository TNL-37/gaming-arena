import { handleOptions, jsonResponse, logEvent, readJsonWithLimit } from '../_shared/http.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';

const ALLOWED_CATEGORIES = new Set(['bug', 'gameplay', 'suggestion', 'account', 'other']);
const CATEGORY_LABELS: Record<string, string> = {
  bug: 'Bug Report',
  gameplay: 'Gameplay Issue',
  suggestion: 'Suggestion',
  account: 'Account / Coins',
  other: 'Other',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return handleOptions(req);

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return jsonResponse(req, { ok: false, error: 'missing_auth' }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
      error: authErr,
    } = await userClient.auth.getUser();

    if (authErr || !user) {
      return jsonResponse(req, { ok: false, error: 'unauthorized' }, 401);
    }

    const parsedBody = await readJsonWithLimit(req, 16384);
    if (!parsedBody.ok) {
      return jsonResponse(req, { ok: false, error: 'payload_too_large' }, 413);
    }
    const body = parsedBody.body;
    const rawCat = String(body?.category || 'bug').trim().toLowerCase();
    const category = ALLOWED_CATEGORIES.has(rawCat) ? rawCat : 'other';
    const message = String(body?.message || '').trim();

    if (message.length < 10) {
      return jsonResponse(req, { ok: false, error: 'message_too_short' }, 400);
    }
    if (message.length > 1500) {
      return jsonResponse(req, { ok: false, error: 'message_too_long' }, 400);
    }

    const admin = createClient(supabaseUrl, serviceKey);
    const { data: banRow } = await admin
      .from('banned_users')
      .select('user_id')
      .eq('user_id', user.id)
      .maybeSingle();
    if (banRow) {
      return jsonResponse(req, { ok: false, error: 'account_banned' }, 403);
    }
    const now = Date.now();
    const tenMinAgo = new Date(now - 10 * 60 * 1000).toISOString();
    const dayAgo = new Date(now - 24 * 60 * 60 * 1000).toISOString();

    const [{ count: recentCount }, { count: dailyCount }] = await Promise.all([
      admin
        .from('feedback_reports')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .gte('created_at', tenMinAgo),
      admin
        .from('feedback_reports')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .gte('created_at', dayAgo),
    ]);

    if ((recentCount || 0) >= 3 || (dailyCount || 0) >= 10) {
      return jsonResponse(req, { ok: false, error: 'rate_limited' }, 429);
    }

    const { data: profile } = await admin
      .from('profiles')
      .select('username')
      .eq('id', user.id)
      .maybeSingle();

    const username = String(profile?.username || 'player').trim() || 'player';
    const userEmail = String(user.email || '').trim();

    const { data: savedRow, error: insertErr } = await admin
      .from('feedback_reports')
      .insert({
        user_id: user.id,
        username,
        user_email: userEmail,
        category,
        message,
        email_sent: false,
      })
      .select('id, created_at')
      .single();

    if (insertErr || !savedRow) {
      logEvent('error', 'feedback-server', 'insert_failed', {
        pg_code: insertErr?.code,
        message: insertErr?.message || 'unknown_error',
      });
      return jsonResponse(req, { ok: false, error: 'save_failed' }, 500);
    }

    const resendApiKey = (Deno.env.get('RESEND_API_KEY') || '').trim();
    const toEmail = (Deno.env.get('FEEDBACK_TO_EMAIL') || '').trim();
    const fromEmail =
      (Deno.env.get('FEEDBACK_FROM_EMAIL') || '').trim() ||
      'Gaming Arena Feedback <onboarding@resend.dev>';

    let emailSent = false;
    let emailError: string | null = null;

    if (!resendApiKey || !toEmail) {
      emailError = 'email_secrets_missing';
      logEvent('warn', 'feedback-server', 'email_not_configured', {
        has_api_key: Boolean(resendApiKey),
        has_to_email: Boolean(toEmail),
      });
    } else {
      const catLabel = CATEGORY_LABELS[category] || 'Feedback';
      const textBody = [
        'New Gaming Arena feedback report',
        '--------------------------------',
        `Category: ${catLabel}`,
        `Player: @${username}`,
        `Player Email: ${userEmail || 'Not available'}`,
        `User ID: ${user.id}`,
        `Report ID: ${savedRow.id}`,
        `Submitted: ${savedRow.created_at}`,
        '',
        'Message:',
        message,
      ].join('\n');

      const emailPayload: Record<string, unknown> = {
        from: fromEmail,
        to: [toEmail],
        subject: `[Gaming Arena] ${catLabel} from @${username}`,
        text: textBody,
      };
      if (userEmail) {
        emailPayload.reply_to = userEmail;
      }

      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(emailPayload),
          signal: AbortSignal.timeout(8000),
        });

        if (res.ok) {
          emailSent = true;
        } else {
          const detail = (await res.text().catch(() => '')).slice(0, 300);
          emailError = `http_${res.status}`;
          logEvent('error', 'feedback-server', 'email_send_failed', {
            status: res.status,
            detail,
          });
        }
      } catch (err) {
        emailError = err instanceof Error ? err.message.slice(0, 200) : 'fetch_failed';
        logEvent('error', 'feedback-server', 'email_fetch_exception', {
          message: emailError,
        });
      }
    }

    await admin
      .from('feedback_reports')
      .update({ email_sent: emailSent, email_error: emailError })
      .eq('id', savedRow.id);

    // Never expose destination email or provider error text to the browser
    return jsonResponse(req, { ok: true, id: savedRow.id, emailed: emailSent });
  } catch (err) {
    logEvent('error', 'feedback-server', 'unhandled_exception', {
      message: err instanceof Error ? err.message : String(err),
    });
    return jsonResponse(req, { ok: false, error: 'server_error' }, 500);
  }
});