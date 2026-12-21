BEGIN;

CREATE TABLE IF NOT EXISTS public.feedback_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  username text NOT NULL DEFAULT 'player',
  user_email text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'bug'
    CHECK (category IN ('bug', 'gameplay', 'suggestion', 'account', 'other')),
  message text NOT NULL CHECK (char_length(message) BETWEEN 10 AND 1500),
  email_sent boolean NOT NULL DEFAULT false,
  email_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS feedback_reports_user_created_idx
  ON public.feedback_reports (user_id, created_at DESC);

ALTER TABLE public.feedback_reports ENABLE ROW LEVEL SECURITY;

-- Private table: only Edge Functions / service_role can read or write
REVOKE ALL ON TABLE public.feedback_reports FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.feedback_reports TO service_role;

COMMIT;