BEGIN;

ALTER TABLE public.app_notifications DROP CONSTRAINT IF EXISTS app_notifications_kind_check;
ALTER TABLE public.app_notifications ADD CONSTRAINT app_notifications_kind_check
  CHECK (kind IN ('announcement','welcome','pro_trial'));
ALTER TABLE public.app_notifications DROP CONSTRAINT IF EXISTS app_notifications_check;
ALTER TABLE public.app_notifications DROP CONSTRAINT IF EXISTS app_notifications_recipient_check;
ALTER TABLE public.app_notifications ADD CONSTRAINT app_notifications_recipient_check CHECK (
  (kind = 'announcement' AND user_id IS NULL) OR
  (kind IN ('welcome','pro_trial') AND user_id IS NOT NULL AND published_at IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS app_notifications_welcome_once
  ON public.app_notifications(user_id) WHERE kind = 'welcome';

CREATE OR REPLACE FUNCTION public.create_profile_welcome_notification()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = NEW.id AND role = 'user') THEN
    INSERT INTO public.app_notifications(kind,user_id,title,body,published_at)
    VALUES ('welcome',NEW.id,'Liên kết Google để nhận 1 lượt ViVu Pro',
      'Chào mừng bạn đến với ViVu Planner! Hãy liên kết tài khoản Google có cùng email đăng ký để nhận một lượt tạo chuyến đi Pro.',now())
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS create_profile_welcome_notification ON public.profiles;
DROP TRIGGER IF EXISTS zz_app_new_account_welcome ON auth.users;
-- Runs after on_auth_user_created has inserted the profile for this new account.
CREATE TRIGGER zz_app_new_account_welcome AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.create_profile_welcome_notification();

CREATE OR REPLACE FUNCTION public.confirm_pro_trial_notification(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  notice_id uuid;
  notice_title constant text := 'Bạn đã nhận 1 lượt ViVu Pro';
  notice_body constant text := 'Tài khoản đã liên kết Google thành công. Bạn có thể dùng lượt Pro này khi tạo chuyến đi.';
BEGIN
  UPDATE public.app_notifications SET kind = 'pro_trial', title = notice_title, body = notice_body, published_at = now()
  WHERE user_id = p_user_id AND kind = 'welcome' RETURNING id INTO notice_id;
  IF FOUND THEN
    DELETE FROM public.app_notification_reads WHERE notification_id = notice_id AND user_id = p_user_id;
  ELSE
    INSERT INTO public.app_notifications(kind,user_id,title,body,published_at)
    VALUES ('pro_trial',p_user_id,notice_title,notice_body,now());
  END IF;
END;
$$;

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

  PERFORM public.confirm_pro_trial_notification(p_user_id);
  RETURN 'granted';
END;
$$;

REVOKE ALL ON FUNCTION public.create_profile_welcome_notification(), public.confirm_pro_trial_notification(uuid),
  public.claim_google_pro_trial(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_google_pro_trial(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
