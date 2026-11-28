-- Số thành viên được mời của gói Gia Đình, chưa tính chủ nhóm.
BEGIN;

ALTER TABLE public.pricing_plans ADD COLUMN IF NOT EXISTS family_member_limit integer NOT NULL DEFAULT 3
  CHECK (family_member_limit >= 0);
ALTER TABLE public.payment_orders ADD COLUMN IF NOT EXISTS family_member_limit_granted integer
  CHECK (family_member_limit_granted >= 0);
ALTER TABLE public.annual_pro_families ADD COLUMN IF NOT EXISTS family_member_limit integer NOT NULL DEFAULT 3
  CHECK (family_member_limit >= 0);

UPDATE public.pricing_plans SET features=array_remove(features,'Chủ gói và tối đa 3 thành viên')
WHERE id='annual_family' AND features @> ARRAY['Chủ gói và tối đa 3 thành viên'];
UPDATE public.pricing_plans SET description='Lập chuyến Pro không giới hạn trong thời hạn gói.'
WHERE id='annual_family' AND description='Lập chuyến Pro không giới hạn trong một năm. Chia sẻ với tối đa 3 thành viên.';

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
  NEW.family_member_limit_granted := CASE WHEN config.is_unlimited THEN config.family_member_limit END;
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
  INSERT INTO public.annual_pro_families AS family(owner_id,expires_at,plan_id,family_member_limit)
  VALUES(p_user_id,effective_at+make_interval(days=>term_days),entry.plan,coalesce(entry.family_member_limit_granted,3))
  ON CONFLICT(owner_id) DO UPDATE SET expires_at=greatest(family.expires_at,effective_at)+make_interval(days=>term_days),
    plan_id=entry.plan,family_member_limit=EXCLUDED.family_member_limit;
  INSERT INTO public.annual_pro_purchases(order_id,owner_id) VALUES(p_order_id,p_user_id);
  UPDATE public.payment_orders SET status='completed',completed_at=effective_at,quota_granted=0 WHERE id=p_order_id;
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
    'memberLimit', COALESCE(own_group.family_member_limit, member_group.family_member_limit),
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
DECLARE seat public.annual_pro_seats; target text := nullif(lower(btrim(p_target_email)),''); seat_owner uuid; member_limit integer;
DECLARE replace_personal boolean := p_action IN ('accept_replace_personal','join_code_replace_personal');
DECLARE has_personal boolean;
BEGIN
  IF replace_personal THEN p_action := replace(p_action, '_replace_personal', ''); END IF;
  IF p_action = 'invite' THEN
    SELECT family_member_limit INTO member_limit FROM public.annual_pro_families
    WHERE owner_id = p_user_id AND expires_at > now() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FAMILY_OWNER_REQUIRED'; END IF;
    IF target IS NOT NULL AND (target = lower(btrim(p_email)) OR length(target) > 254 OR target !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') THEN
      RAISE EXCEPTION 'INVALID_INVITE_EMAIL';
    END IF;
    IF EXISTS (SELECT 1 FROM public.annual_pro_seats WHERE owner_id = p_user_id AND email = target) THEN RETURN; END IF;
    IF (SELECT count(*) FROM public.annual_pro_seats WHERE owner_id = p_user_id) >= member_limit THEN RAISE EXCEPTION 'FAMILY_FULL'; END IF;
    INSERT INTO public.annual_pro_seats (owner_id, email) VALUES (p_user_id, target);
  ELSIF p_action = 'remove' THEN
    DELETE FROM public.annual_pro_seats WHERE id = p_seat_id AND owner_id = p_user_id;
  ELSIF p_action IN ('accept','join_code') THEN
    PERFORM 1 FROM public.profiles WHERE id=p_user_id AND role='user' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
    IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_IN_FAMILY'; END IF;
    has_personal := public.has_individual_pro(p_user_id);
    IF has_personal AND NOT replace_personal THEN RAISE EXCEPTION 'INDIVIDUAL_PRO_ACTIVE'; END IF;
    IF EXISTS (SELECT 1 FROM public.payment_orders WHERE user_id=p_user_id AND status='pending'
      AND created_at>now()-interval '20 minutes') THEN RAISE EXCEPTION 'FAMILY_CHECKOUT_PENDING'; END IF;
    SELECT owner_id INTO seat_owner FROM public.annual_pro_seats
    WHERE id=p_seat_id OR invite_code=upper(btrim(p_target_email));
    IF seat_owner IS NULL OR seat_owner=p_user_id THEN RAISE EXCEPTION 'INVITATION_UNAVAILABLE'; END IF;
    SELECT family_member_limit INTO member_limit FROM public.annual_pro_families
    WHERE owner_id=seat_owner AND expires_at>now() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVITATION_UNAVAILABLE'; END IF;
    SELECT s.* INTO seat FROM public.annual_pro_seats s WHERE s.owner_id=seat_owner AND s.member_id IS NULL
      AND ((p_action='join_code' AND s.invite_code=upper(btrim(p_target_email))) OR (p_action='accept' AND s.id=p_seat_id AND s.email IS NOT NULL))
      AND (s.email IS NULL OR s.email=lower(btrim(p_email))) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVITATION_UNAVAILABLE'; END IF;
    -- Khi gia hạn xuống ít chỗ hơn, giữ quyền thành viên đã tham gia và chặn nhận thêm.
    IF (SELECT count(*) FROM public.annual_pro_seats WHERE owner_id=seat_owner AND member_id IS NOT NULL) >= member_limit THEN
      RAISE EXCEPTION 'FAMILY_FULL';
    END IF;
    IF has_personal THEN
      UPDATE public.profiles SET pro_credits=0,monthly_credits=0,premium_until=NULL,is_premium=false WHERE id=p_user_id;
      UPDATE public.personal_pro_state SET trial_available=false,wallet_generation=wallet_generation+1 WHERE user_id=p_user_id;
    END IF;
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

NOTIFY pgrst, 'reload schema';
COMMIT;
