BEGIN;

DROP TRIGGER IF EXISTS trg_profiles_pro_trial ON public.profiles;
DROP FUNCTION IF EXISTS public.grant_profile_pro_trial();

-- Client profile writes only cover fields the account may edit.
REVOKE INSERT, UPDATE ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT INSERT (id, full_name, avatar_url, phone) ON TABLE public.profiles TO authenticated;
GRANT UPDATE (full_name, avatar_url, phone, updated_at) ON TABLE public.profiles TO authenticated;

CREATE TABLE IF NOT EXISTS public.google_pro_trial_claims (
  google_fingerprint bytea PRIMARY KEY,
  user_id uuid UNIQUE REFERENCES public.profiles(id) ON DELETE SET NULL,
  claimed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.google_pro_trial_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.google_pro_trial_claims FROM PUBLIC, anon, authenticated;

-- Preserve rewards granted before this migration and reserve existing linked Google identities.
INSERT INTO public.google_pro_trial_claims(google_fingerprint, user_id)
SELECT sha256(convert_to(i.identity_data->>'sub','UTF8')), p.id
FROM public.profiles p
JOIN auth.users u ON u.id = p.id
JOIN auth.identities i ON i.user_id = u.id AND i.provider = 'google'
WHERE p.pro_trial_granted AND u.email_confirmed_at IS NOT NULL
  AND nullif(i.identity_data->>'sub','') IS NOT NULL
  AND i.identity_data->>'email_verified' = 'true'
  AND lower(i.identity_data->>'email') = lower(u.email)
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.app_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('announcement','pro_trial')),
  user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'announcement' AND user_id IS NULL) OR
         (kind = 'pro_trial' AND user_id IS NOT NULL AND published_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS app_notifications_pro_trial_once
  ON public.app_notifications(user_id) WHERE kind = 'pro_trial';
CREATE INDEX IF NOT EXISTS app_notifications_recipient_published_idx
  ON public.app_notifications (user_id, published_at DESC) WHERE published_at IS NOT NULL;
ALTER TABLE public.app_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.app_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.app_notifications TO service_role;

CREATE TABLE IF NOT EXISTS public.app_notification_reads (
  notification_id uuid NOT NULL REFERENCES public.app_notifications(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id, user_id)
);
ALTER TABLE public.app_notification_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.app_notification_reads FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.claim_google_pro_trial(p_user_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  previously_granted boolean;
  google_subject text;
BEGIN
  SELECT pro_trial_granted INTO previously_granted
  FROM public.profiles
  WHERE id = p_user_id AND role = 'user'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'ineligible'; END IF;

  SELECT i.identity_data->>'sub' INTO google_subject
  FROM auth.users u
  JOIN auth.identities i ON i.user_id = u.id AND i.provider = 'google'
  WHERE u.id = p_user_id AND u.email_confirmed_at IS NOT NULL
    AND nullif(i.identity_data->>'sub','') IS NOT NULL
    AND i.identity_data->>'email_verified' = 'true'
    AND lower(i.identity_data->>'email') = lower(u.email)
  ORDER BY i.created_at
  LIMIT 1;
  IF NOT FOUND THEN RETURN 'google_required'; END IF;

  INSERT INTO public.google_pro_trial_claims(google_fingerprint, user_id)
  VALUES (sha256(convert_to(google_subject,'UTF8')), p_user_id)
  ON CONFLICT DO NOTHING;
  IF previously_granted THEN RETURN 'already_granted'; END IF;
  IF NOT FOUND THEN RETURN 'google_used'; END IF;

  UPDATE public.profiles SET pro_credits = pro_credits + 1, pro_trial_granted = true WHERE id = p_user_id;
  INSERT INTO public.personal_pro_state(user_id, trial_available)
  VALUES (p_user_id, true)
  ON CONFLICT (user_id) DO UPDATE SET trial_available = true;

  INSERT INTO public.app_notifications(kind,user_id,title,body,published_at)
  VALUES ('pro_trial',p_user_id,'Bạn đã nhận 1 lượt ViVu Pro','Tài khoản đã liên kết Google thành công. Bạn có thể dùng lượt Pro này khi tạo chuyến đi.',now());
  RETURN 'granted';
END;
$$;

CREATE OR REPLACE FUNCTION public.get_app_notifications(p_user_id uuid, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH visible AS (
    SELECT n.id,n.kind,n.title,n.body,n.published_at,r.read_at
    FROM public.app_notifications n
    LEFT JOIN public.app_notification_reads r ON r.notification_id = n.id AND r.user_id = p_user_id
    WHERE (n.user_id IS NULL OR n.user_id = p_user_id) AND n.published_at <= now()
  ),
  page AS (
    SELECT * FROM visible ORDER BY published_at DESC, id DESC LIMIT 30 OFFSET greatest(0,p_offset)
  )
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(page ORDER BY published_at DESC,id DESC) FROM page),'[]'::jsonb),
    'unreadCount', (SELECT count(*) FROM visible WHERE read_at IS NULL),
    'hasMore', (SELECT count(*) FROM visible) > greatest(0,p_offset) + 30
  );
$$;

CREATE OR REPLACE FUNCTION public.read_app_notifications(p_user_id uuid, p_id uuid DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  INSERT INTO public.app_notification_reads(notification_id,user_id)
  SELECT id,p_user_id FROM public.app_notifications
  WHERE (user_id IS NULL OR user_id = p_user_id) AND published_at <= now() AND (p_id IS NULL OR id = p_id)
  ON CONFLICT DO NOTHING;
$$;

REVOKE ALL ON FUNCTION public.claim_google_pro_trial(uuid), public.get_app_notifications(uuid,integer),
  public.read_app_notifications(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_google_pro_trial(uuid), public.get_app_notifications(uuid,integer),
  public.read_app_notifications(uuid,uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
