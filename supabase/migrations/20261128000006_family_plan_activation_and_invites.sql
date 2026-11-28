-- Áp dụng sau 20261128000005 trong Supabase SQL Editor.
BEGIN;

ALTER TABLE public.payment_orders ADD COLUMN IF NOT EXISTS is_family_plan boolean NOT NULL DEFAULT false;
ALTER TABLE public.payment_orders ADD COLUMN IF NOT EXISTS replace_personal boolean NOT NULL DEFAULT false;
ALTER TABLE public.annual_pro_families ADD COLUMN IF NOT EXISTS plan_id text NOT NULL DEFAULT 'annual_family';
ALTER TABLE public.annual_pro_seats ALTER COLUMN email DROP NOT NULL;
ALTER TABLE public.annual_pro_seats ADD COLUMN IF NOT EXISTS invite_code text NOT NULL
  DEFAULT ('GD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)));
CREATE UNIQUE INDEX IF NOT EXISTS annual_pro_seats_invite_code ON public.annual_pro_seats(invite_code);

DROP POLICY IF EXISTS payments_owner_all ON public.payment_orders;
DROP POLICY IF EXISTS payments_owner_select ON public.payment_orders;
CREATE POLICY payments_owner_select ON public.payment_orders FOR SELECT USING (auth.uid() = user_id OR public.is_admin());
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.payment_orders FROM PUBLIC, anon, authenticated;

UPDATE public.payment_orders SET is_family_plan=true WHERE plan='annual_family' AND NOT is_family_plan;
UPDATE public.pricing_plans SET quota_total_grant=0 WHERE is_unlimited AND quota_total_grant<>0;

CREATE TABLE IF NOT EXISTS public.personal_pro_state (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  trial_available boolean NOT NULL DEFAULT false,
  wallet_generation integer NOT NULL DEFAULT 0
);
ALTER TABLE public.personal_pro_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.personal_pro_state FROM PUBLIC, anon, authenticated;
INSERT INTO public.personal_pro_state(user_id,trial_available)
SELECT p.id,p.pro_trial_granted AND p.pro_credits>0
  AND NOT EXISTS (SELECT 1 FROM public.trips t WHERE t.user_id=p.id AND t.preferences->>'wallet_source'='permanent' AND t.preferences->>'pro_credit_consumed'='true')
  AND (p.pro_credits>1 OR NOT EXISTS (
    SELECT 1 FROM public.payment_orders o WHERE o.user_id=p.id AND NOT o.is_family_plan AND o.status='completed'
      AND coalesce(o.duration_days_granted,0)=0 AND o.quota_granted>0
  ))
FROM public.profiles p ON CONFLICT(user_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.init_personal_pro_state()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO public.personal_pro_state(user_id,trial_available) VALUES(NEW.id,NEW.pro_trial_granted AND NEW.pro_credits>0)
  ON CONFLICT(user_id) DO NOTHING;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS init_personal_pro_state ON public.profiles;
CREATE TRIGGER init_personal_pro_state AFTER INSERT ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.init_personal_pro_state();

CREATE OR REPLACE FUNCTION public.has_individual_pro(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce((SELECT p.pro_credits>(CASE WHEN s.trial_available THEN 1 ELSE 0 END)
    OR (p.premium_until>now() AND p.monthly_credits>0)
    FROM public.profiles p LEFT JOIN public.personal_pro_state s ON s.user_id=p.id WHERE p.id=p_user_id),false)
$$;

CREATE OR REPLACE FUNCTION public.guard_annual_pro_checkout()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE config public.pricing_plans;
BEGIN
  IF NEW.status<>'pending' THEN
    IF NEW.plan='annual_family' OR NEW.is_family_plan THEN RAISE EXCEPTION 'FAMILY_REQUIRES_SETTLEMENT'; END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO config FROM public.pricing_plans WHERE id=NEW.plan FOR SHARE;
  IF NOT FOUND OR (NOT config.is_active AND NEW.method::text<>'admin') THEN RAISE EXCEPTION 'PLAN_NOT_AVAILABLE'; END IF;
  PERFORM 1 FROM public.profiles WHERE id=NEW.user_id AND role='user' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  IF NEW.method::text<>'admin' AND NEW.amount<>config.amount THEN RAISE EXCEPTION 'PLAN_PRICE_CHANGED'; END IF;
  IF NEW.method::text<>'admin' AND EXISTS (SELECT 1 FROM public.payment_orders o
    WHERE o.user_id=NEW.user_id AND o.status='pending' AND o.created_at>now()-interval '20 minutes') THEN
    RAISE EXCEPTION 'PRO_CHECKOUT_PENDING';
  END IF;
  NEW.is_family_plan := config.is_unlimited;
  NEW.quota_granted := CASE WHEN config.is_unlimited THEN 0 ELSE config.quota_total_grant END;
  NEW.duration_days_granted := config.duration_days;
  IF NEW.is_family_plan THEN
    IF NOT public.can_purchase_annual_pro(NEW.user_id) THEN RAISE EXCEPTION 'ALREADY_IN_FAMILY'; END IF;
    IF public.has_individual_pro(NEW.user_id) AND NOT NEW.replace_personal THEN RAISE EXCEPTION 'CONFIRM_REPLACE_PERSONAL'; END IF;
  ELSIF public.get_annual_pro_until(NEW.user_id) IS NOT NULL THEN RAISE EXCEPTION 'ACTIVE_FAMILY_PLAN';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.activate_annual_pro_order(p_order_id text,p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE entry public.payment_orders; effective_at timestamptz; term_days integer;
BEGIN
  SELECT * INTO entry FROM public.payment_orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR entry.user_id<>p_user_id OR NOT entry.is_family_plan OR entry.amount<=0
    OR entry.status NOT IN ('pending','cancelled','completed') THEN RAISE EXCEPTION 'INVALID_ANNUAL_ORDER'; END IF;
  PERFORM 1 FROM public.profiles WHERE id=p_user_id AND role='user' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM public.annual_pro_purchases WHERE order_id=p_order_id) THEN RETURN false; END IF;
  IF NOT public.can_purchase_annual_pro(p_user_id) THEN RAISE EXCEPTION 'ALREADY_IN_FAMILY'; END IF;
  IF entry.status<>'completed' AND NOT entry.replace_personal AND public.has_individual_pro(p_user_id) THEN
    RAISE EXCEPTION 'CONFIRM_REPLACE_PERSONAL';
  END IF;
  term_days := coalesce(nullif(entry.duration_days_granted,0),CASE WHEN entry.plan='annual_family' THEN 365 END);
  IF term_days IS NULL OR term_days<1 OR term_days>3650 THEN RAISE EXCEPTION 'INVALID_FAMILY_TERM'; END IF;
  effective_at := coalesce(entry.completed_at,CASE WHEN entry.status='completed' THEN entry.created_at END,now());
  IF effective_at+make_interval(days=>term_days)<=now() THEN RAISE EXCEPTION 'LEGACY_FAMILY_EXPIRED'; END IF;

  UPDATE public.profiles SET pro_credits=0,monthly_credits=0,premium_until=NULL,is_premium=false WHERE id=p_user_id;
  UPDATE public.personal_pro_state SET trial_available=false,wallet_generation=wallet_generation+1 WHERE user_id=p_user_id;
  DELETE FROM public.annual_pro_seats WHERE member_id=p_user_id;
  INSERT INTO public.annual_pro_families AS family(owner_id,expires_at,plan_id)
  VALUES(p_user_id,effective_at+make_interval(days=>term_days),entry.plan)
  ON CONFLICT(owner_id) DO UPDATE SET expires_at=greatest(family.expires_at,effective_at)+make_interval(days=>term_days),plan_id=entry.plan;
  INSERT INTO public.annual_pro_purchases(order_id,owner_id) VALUES(p_order_id,p_user_id);
  UPDATE public.payment_orders SET status='completed',completed_at=effective_at,quota_granted=0 WHERE id=p_order_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_individual_pro_order(p_order_id text,p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE entry public.payment_orders; term_days integer;
BEGIN
  SELECT * INTO entry FROM public.payment_orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR entry.user_id<>p_user_id OR entry.is_family_plan
    OR entry.status NOT IN ('pending','cancelled','completed') OR entry.quota_granted<=0 THEN RAISE EXCEPTION 'INVALID_INDIVIDUAL_ORDER'; END IF;
  IF entry.status='completed' THEN RETURN false; END IF;
  SELECT coalesce(entry.duration_days_granted,(SELECT duration_days FROM public.pricing_plans WHERE id=entry.plan AND NOT is_unlimited)) INTO term_days;
  IF term_days IS NULL THEN RAISE EXCEPTION 'PLAN_NOT_AVAILABLE'; END IF;
  PERFORM public.grant_plan_credits(p_user_id,entry.quota_granted,term_days);
  UPDATE public.payment_orders SET status='completed',completed_at=now() WHERE id=p_order_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_annual_pro_family(p_user_id uuid, p_email text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE own_group public.annual_pro_families; member_group public.annual_pro_families;
BEGIN
  SELECT * INTO own_group FROM public.annual_pro_families WHERE owner_id = p_user_id;
  SELECT f.* INTO member_group FROM public.annual_pro_families f
    JOIN public.annual_pro_seats s ON s.owner_id = f.owner_id
    WHERE s.member_id = p_user_id AND f.expires_at > now();
  IF member_group.owner_id IS NOT NULL AND own_group.expires_at <= now() THEN own_group := NULL; END IF;
  RETURN jsonb_build_object(
    'role', CASE WHEN own_group.owner_id IS NOT NULL THEN 'owner' WHEN member_group.owner_id IS NOT NULL THEN 'member' END,
     'expiresAt', COALESCE(own_group.expires_at, member_group.expires_at),
    'planId', COALESCE(own_group.plan_id, member_group.plan_id),
    'hasIndividualPro', public.has_individual_pro(p_user_id),
    'needsActivation', EXISTS (
      SELECT 1 FROM public.payment_orders o WHERE o.user_id=p_user_id AND o.status='completed'
        AND o.is_family_plan AND o.method::text IN ('payos','momo')
        AND NOT EXISTS (SELECT 1 FROM public.annual_pro_purchases a WHERE a.order_id=o.id)
    ),
    'ownerName', (SELECT full_name FROM public.profiles WHERE id = member_group.owner_id),
    'seats', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', s.id, 'email', coalesce(s.email,(SELECT p.email FROM public.profiles p WHERE p.id=s.member_id)), 'code', CASE WHEN s.member_id IS NULL THEN s.invite_code END, 'accepted', s.member_id IS NOT NULL) ORDER BY s.email)
      FROM public.annual_pro_seats s WHERE s.owner_id = own_group.owner_id
    ), '[]'::jsonb),
    'invitations', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', s.id, 'ownerName', p.full_name, 'expiresAt', f.expires_at) ORDER BY p.full_name)
      FROM public.annual_pro_seats s JOIN public.annual_pro_families f ON f.owner_id = s.owner_id
      JOIN public.profiles p ON p.id = f.owner_id
      WHERE s.member_id IS NULL AND s.email = lower(btrim(p_email)) AND f.expires_at > now()
    ), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.change_annual_pro_family(p_user_id uuid, p_email text, p_action text, p_target_email text, p_seat_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE seat public.annual_pro_seats; target text := nullif(lower(btrim(p_target_email)),''); seat_owner uuid;
BEGIN
  IF p_action = 'invite' THEN
    PERFORM 1 FROM public.annual_pro_families WHERE owner_id = p_user_id AND expires_at > now() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FAMILY_OWNER_REQUIRED'; END IF;
    IF target IS NOT NULL AND (target = lower(btrim(p_email)) OR length(target) > 254 OR target !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') THEN
      RAISE EXCEPTION 'INVALID_INVITE_EMAIL';
    END IF;
    IF EXISTS (SELECT 1 FROM public.annual_pro_seats WHERE owner_id = p_user_id AND email = target) THEN RETURN; END IF;
    IF (SELECT count(*) FROM public.annual_pro_seats WHERE owner_id = p_user_id) >= 3 THEN RAISE EXCEPTION 'FAMILY_FULL'; END IF;
    INSERT INTO public.annual_pro_seats (owner_id, email) VALUES (p_user_id, target);
  ELSIF p_action = 'remove' THEN
    DELETE FROM public.annual_pro_seats WHERE id = p_seat_id AND owner_id = p_user_id;
  ELSIF p_action IN ('accept','join_code') THEN
    PERFORM 1 FROM public.profiles WHERE id=p_user_id AND role='user' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
    IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_IN_FAMILY'; END IF;
    IF public.has_individual_pro(p_user_id) THEN RAISE EXCEPTION 'INDIVIDUAL_PRO_ACTIVE'; END IF;
    IF EXISTS (SELECT 1 FROM public.payment_orders WHERE user_id=p_user_id AND status='pending'
      AND created_at>now()-interval '20 minutes') THEN RAISE EXCEPTION 'FAMILY_CHECKOUT_PENDING'; END IF;
    SELECT owner_id INTO seat_owner FROM public.annual_pro_seats
    WHERE id=p_seat_id OR invite_code=upper(btrim(p_target_email));
    IF seat_owner IS NULL OR seat_owner=p_user_id THEN RAISE EXCEPTION 'INVITATION_UNAVAILABLE'; END IF;
    PERFORM 1 FROM public.annual_pro_families WHERE owner_id=seat_owner AND expires_at>now() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVITATION_UNAVAILABLE'; END IF;
    SELECT s.* INTO seat FROM public.annual_pro_seats s WHERE s.owner_id=seat_owner AND s.member_id IS NULL
      AND ((p_action='join_code' AND s.invite_code=upper(btrim(p_target_email))) OR (p_action='accept' AND s.id=p_seat_id AND s.email IS NOT NULL))
      AND (s.email IS NULL OR s.email=lower(btrim(p_email))) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVITATION_UNAVAILABLE'; END IF;
    DELETE FROM public.annual_pro_seats WHERE member_id=p_user_id;
    UPDATE public.annual_pro_seats SET member_id=p_user_id WHERE id=seat.id;
  ELSIF p_action = 'decline' THEN
    DELETE FROM public.annual_pro_seats WHERE id = p_seat_id AND email = lower(btrim(p_email)) AND member_id IS NULL;
  ELSIF p_action = 'leave' THEN
    PERFORM 1 FROM public.profiles WHERE id=p_user_id FOR UPDATE;
    DELETE FROM public.annual_pro_seats WHERE member_id = p_user_id;
  ELSE RAISE EXCEPTION 'INVALID_FAMILY_ACTION';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.grant_plan_credits(
  p_user_id uuid,
  p_credits int,
  p_duration_days int
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pro_credits int;
  v_monthly_credits int;
  v_premium_until timestamptz;
  v_new_pro_credits int;
  v_new_monthly_credits int;
  v_new_premium_until timestamptz;
BEGIN
  IF p_credits <= 0 THEN
    RETURN;
  END IF;

  SELECT pro_credits, monthly_credits, premium_until
  INTO v_pro_credits, v_monthly_credits, v_premium_until
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'USER_NOT_FOUND';
  END IF;

  IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN RAISE EXCEPTION 'ACTIVE_FAMILY_PLAN'; END IF;
  DELETE FROM public.annual_pro_seats WHERE member_id=p_user_id;
  v_pro_credits := COALESCE(v_pro_credits, 0);
  v_monthly_credits := COALESCE(v_monthly_credits, 0);

  IF p_duration_days <= 0 THEN
    v_new_pro_credits := v_pro_credits + p_credits;
    v_new_monthly_credits := CASE WHEN v_premium_until IS NOT NULL AND v_premium_until > now() THEN v_monthly_credits ELSE 0 END;
    v_new_premium_until := CASE WHEN v_premium_until IS NOT NULL AND v_premium_until > now() THEN v_premium_until ELSE NULL END;
  ELSE
    v_new_pro_credits := v_pro_credits;
    IF v_premium_until IS NOT NULL AND v_premium_until > now() THEN
      v_new_monthly_credits := v_monthly_credits + p_credits;
      v_new_premium_until := v_premium_until + (p_duration_days || ' days')::interval;
    ELSE
      v_new_monthly_credits := p_credits;
      v_new_premium_until := now() + (p_duration_days || ' days')::interval;
    END IF;
  END IF;

  UPDATE public.profiles
  SET
    pro_credits = v_new_pro_credits,
    monthly_credits = v_new_monthly_credits,
    premium_until = v_new_premium_until,
    is_premium = true,
    updated_at = now()
  WHERE id = p_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.consume_trip_wallet(p_user_id uuid, p_trip_id uuid, p_is_pro boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.profiles; t public.trips; prefs jsonb; source text; flag text; wallet public.personal_pro_state;
BEGIN
  SELECT * INTO t FROM public.trips WHERE id = p_trip_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TRIP_NOT_FOUND'; END IF;
  prefs := CASE WHEN jsonb_typeof(t.preferences) = 'object' THEN t.preferences ELSE '{}'::jsonb END;
  flag := CASE WHEN p_is_pro THEN 'pro_credit_consumed' ELSE 'quota_consumed' END;
  IF COALESCE((prefs->>flag)::boolean, false) THEN RETURN jsonb_build_object('deducted', false); END IF;
  IF COALESCE((prefs->>'wallet_pending')::boolean, false) OR COALESCE((prefs->>'wallet_refunding')::boolean, false) THEN RAISE EXCEPTION 'WALLET_CONFLICT'; END IF;
  SELECT * INTO p FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  SELECT * INTO wallet FROM public.personal_pro_state WHERE user_id=p_user_id;
  IF p_is_pro THEN
    IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN source := 'annual';
    ELSIF wallet.trial_available AND p.pro_credits>0 THEN
      source := 'trial'; p.pro_credits := p.pro_credits-1;
      UPDATE public.personal_pro_state SET trial_available=false WHERE user_id=p_user_id;
    ELSIF p.premium_until > now() AND p.monthly_credits > 0 THEN
      source := 'monthly'; p.monthly_credits := p.monthly_credits - 1;
    ELSIF p.pro_credits > 0 THEN
      source := 'permanent'; p.pro_credits := p.pro_credits - 1;
    ELSE RAISE EXCEPTION 'NO_PRO_CREDIT'; END IF;
  ELSE
    IF p.quota_used >= p.quota_total THEN RAISE EXCEPTION 'NO_FREE_CREDIT'; END IF;
    source := 'free'; p.quota_used := p.quota_used + 1;
  END IF;
  UPDATE public.profiles SET quota_used = p.quota_used, pro_credits = p.pro_credits,
    monthly_credits = p.monthly_credits,
    is_premium = (p.role = 'admin' OR p.pro_credits + CASE WHEN p.premium_until > now() THEN p.monthly_credits ELSE 0 END > 0), updated_at = now()
  WHERE id = p_user_id;
  prefs := prefs || jsonb_build_object(flag, true, 'wallet_source', source,
    'wallet_generation', coalesce(wallet.wallet_generation,0), 'wallet_monthly_until', CASE WHEN source = 'monthly' THEN p.premium_until ELSE NULL END);
  IF p_is_pro THEN prefs := prefs || '{"is_ai_pro":true,"ai_tier":"pro"}'::jsonb; END IF;
  UPDATE public.trips SET preferences = prefs WHERE id = p_trip_id;
  RETURN jsonb_build_object('deducted', true, 'source', source);
END; $$;

CREATE OR REPLACE FUNCTION public.refund_trip_wallet(p_user_id uuid, p_trip_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.profiles; t public.trips; prefs jsonb; source text; flag text; wallet public.personal_pro_state;
BEGIN
  SELECT * INTO t FROM public.trips WHERE id = p_trip_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  prefs := CASE WHEN jsonb_typeof(t.preferences) = 'object' THEN t.preferences ELSE '{}'::jsonb END; source := prefs->>'wallet_source';
  IF source IS NULL OR source NOT IN ('free', 'monthly', 'permanent', 'annual', 'trial') THEN RETURN; END IF;
  flag := CASE WHEN source = 'free' THEN 'quota_consumed' ELSE 'pro_credit_consumed' END;
  IF NOT COALESCE((prefs->>flag)::boolean, false) THEN RETURN; END IF;
  SELECT * INTO p FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  SELECT * INTO wallet FROM public.personal_pro_state WHERE user_id=p_user_id;
  IF source = 'annual' OR (source <> 'free' AND coalesce((prefs->>'wallet_generation')::int,0) <> coalesce(wallet.wallet_generation,0)) THEN
    UPDATE public.trips SET preferences = prefs || jsonb_build_object(flag, false) WHERE id = p_trip_id;
    RETURN;
  END IF;
  IF source = 'free' THEN p.quota_used := GREATEST(0, p.quota_used - 1);
  ELSIF source = 'trial' THEN
    IF NOT coalesce(wallet.trial_available,false) THEN
      UPDATE public.personal_pro_state SET trial_available=true WHERE user_id=p_user_id;
      p.pro_credits := p.pro_credits+1;
    END IF;
  ELSIF source = 'permanent' THEN p.pro_credits := p.pro_credits + 1;
  ELSIF (prefs->>'wallet_monthly_until')::timestamptz > now() AND p.premium_until >= (prefs->>'wallet_monthly_until')::timestamptz THEN
    p.monthly_credits := p.monthly_credits + 1;
  END IF;
  UPDATE public.profiles SET quota_used = p.quota_used, pro_credits = p.pro_credits,
    monthly_credits = p.monthly_credits,
    is_premium = (p.role = 'admin' OR p.pro_credits + CASE WHEN p.premium_until > now() THEN p.monthly_credits ELSE 0 END > 0), updated_at = now()
  WHERE id = p_user_id;
  UPDATE public.trips SET preferences = prefs || jsonb_build_object(flag, false) WHERE id = p_trip_id;
END; $$;

CREATE OR REPLACE FUNCTION public.admin_update_wallets(p_user_id uuid, p_expected jsonb, p_values jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.profiles;
BEGIN
  SELECT * INTO p FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  IF p.role = 'admin' THEN RAISE EXCEPTION 'ADMIN_WALLET_PROTECTED'; END IF;
  IF p.quota_total IS DISTINCT FROM (p_expected->>'quota_total')::int
    OR p.quota_used IS DISTINCT FROM (p_expected->>'quota_used')::int
    OR p.pro_credits IS DISTINCT FROM (p_expected->>'pro_credits')::int
    OR p.monthly_credits IS DISTINCT FROM (p_expected->>'monthly_credits')::int
    OR p.premium_until IS DISTINCT FROM (p_expected->>'premium_until')::timestamptz THEN
    RAISE EXCEPTION 'WALLET_CONFLICT';
  END IF;
  IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN RAISE EXCEPTION 'ACTIVE_FAMILY_PLAN'; END IF;
  IF (p_values->>'pro_credits')::int=0 THEN UPDATE public.personal_pro_state SET trial_available=false WHERE user_id=p_user_id; END IF;
  UPDATE public.profiles SET quota_total = (p_values->>'quota_total')::int,
    pro_credits = (p_values->>'pro_credits')::int, monthly_credits = (p_values->>'monthly_credits')::int,
    premium_until = (p_values->>'premium_until')::timestamptz,
    is_premium = (p_values->>'is_premium')::boolean, updated_at = now()
  WHERE id = p_user_id RETURNING * INTO p;
  RETURN to_jsonb(p);
END; $$;

CREATE OR REPLACE FUNCTION public.upgrade_trip_to_pro(p_trip_id uuid,p_user_id uuid)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t public.trips; p public.profiles;
BEGIN
  SELECT * INTO t FROM public.trips WHERE id=p_trip_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TRIP_NOT_FOUND'; END IF;
  IF t.user_id<>p_user_id THEN RAISE EXCEPTION 'NOT_OWNER'; END IF;
  IF t.preferences->>'is_ai_pro'='true' OR t.preferences->>'ai_tier'='pro' THEN RAISE EXCEPTION 'ALREADY_PRO'; END IF;
  PERFORM public.consume_trip_wallet(p_user_id,p_trip_id,true);
  IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN RETURN 0; END IF;
  SELECT * INTO p FROM public.profiles WHERE id=p_user_id;
  RETURN p.pro_credits+CASE WHEN p.premium_until>now() THEN p.monthly_credits ELSE 0 END;
END;
$$;

GRANT SELECT ON public.annual_pro_purchases TO service_role;
REVOKE ALL ON FUNCTION public.init_personal_pro_state(), public.has_individual_pro(uuid),
  public.settle_individual_pro_order(text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.has_individual_pro(uuid), public.settle_individual_pro_order(text,uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
