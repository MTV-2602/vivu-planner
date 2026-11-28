BEGIN;

CREATE TABLE IF NOT EXISTS public.annual_pro_families (
  owner_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS public.annual_pro_seats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES public.annual_pro_families(owner_id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email = lower(btrim(email))),
  member_id uuid UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  UNIQUE (owner_id, email),
  CHECK (member_id IS DISTINCT FROM owner_id)
);

CREATE TABLE IF NOT EXISTS public.annual_pro_purchases (
  order_id text PRIMARY KEY REFERENCES public.payment_orders(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE
);

ALTER TABLE public.annual_pro_families ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.annual_pro_seats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.annual_pro_purchases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.annual_pro_families, public.annual_pro_seats, public.annual_pro_purchases FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_annual_pro_until(p_user_id uuid)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT max(f.expires_at)
  FROM public.annual_pro_families AS f
  WHERE f.expires_at > now() AND (
    f.owner_id = p_user_id OR EXISTS (
      SELECT 1 FROM public.annual_pro_seats AS s WHERE s.owner_id = f.owner_id AND s.member_id = p_user_id
    )
  )
$$;

CREATE OR REPLACE FUNCTION public.activate_annual_pro_order(p_order_id text, p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE entry public.payment_orders;
BEGIN
  SELECT * INTO entry FROM public.payment_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR entry.user_id <> p_user_id OR entry.plan <> 'annual_family' OR entry.amount <> 210000
    OR entry.status NOT IN ('pending', 'cancelled', 'completed') THEN
    RAISE EXCEPTION 'INVALID_ANNUAL_ORDER';
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  INSERT INTO public.annual_pro_purchases (order_id, owner_id) VALUES (p_order_id, p_user_id) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;

  DELETE FROM public.annual_pro_seats WHERE member_id = p_user_id;
  INSERT INTO public.annual_pro_families AS family (owner_id, expires_at)
  VALUES (p_user_id, now() + interval '1 year')
  ON CONFLICT (owner_id) DO UPDATE SET expires_at = greatest(family.expires_at, now()) + interval '1 year';
  UPDATE public.payment_orders SET status = 'completed', completed_at = COALESCE(completed_at, now()) WHERE id = p_order_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_annual_pro_family(p_user_id uuid, p_email text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE own_group public.annual_pro_families; member_group public.annual_pro_families;
BEGIN
  SELECT * INTO own_group FROM public.annual_pro_families WHERE owner_id = p_user_id AND expires_at > now();
  SELECT f.* INTO member_group FROM public.annual_pro_families f
    JOIN public.annual_pro_seats s ON s.owner_id = f.owner_id
    WHERE s.member_id = p_user_id AND f.expires_at > now();
  RETURN jsonb_build_object(
    'role', CASE WHEN own_group.owner_id IS NOT NULL THEN 'owner' WHEN member_group.owner_id IS NOT NULL THEN 'member' END,
    'expiresAt', COALESCE(own_group.expires_at, member_group.expires_at),
    'ownerName', (SELECT full_name FROM public.profiles WHERE id = member_group.owner_id),
    'seats', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', s.id, 'email', s.email, 'accepted', s.member_id IS NOT NULL) ORDER BY s.email)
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
DECLARE seat public.annual_pro_seats; target text := lower(btrim(p_target_email));
BEGIN
  IF p_action = 'invite' THEN
    PERFORM 1 FROM public.annual_pro_families WHERE owner_id = p_user_id AND expires_at > now() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FAMILY_OWNER_REQUIRED'; END IF;
    IF target IS NULL OR target = lower(btrim(p_email)) OR length(target) > 254 OR target !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
      RAISE EXCEPTION 'INVALID_INVITE_EMAIL';
    END IF;
    IF EXISTS (SELECT 1 FROM public.annual_pro_seats WHERE owner_id = p_user_id AND email = target) THEN RETURN; END IF;
    IF (SELECT count(*) FROM public.annual_pro_seats WHERE owner_id = p_user_id) >= 3 THEN RAISE EXCEPTION 'FAMILY_FULL'; END IF;
    INSERT INTO public.annual_pro_seats (owner_id, email) VALUES (p_user_id, target);
  ELSIF p_action = 'remove' THEN
    DELETE FROM public.annual_pro_seats WHERE id = p_seat_id AND owner_id = p_user_id;
  ELSIF p_action = 'accept' THEN
    PERFORM 1 FROM public.profiles WHERE id = p_user_id FOR UPDATE;
    IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_IN_FAMILY'; END IF;
    SELECT s.* INTO seat FROM public.annual_pro_seats s
      JOIN public.annual_pro_families f ON f.owner_id = s.owner_id
      WHERE s.id = p_seat_id AND s.email = lower(btrim(p_email)) AND s.member_id IS NULL
        AND s.owner_id <> p_user_id AND f.expires_at > now() FOR UPDATE OF s;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVITATION_UNAVAILABLE'; END IF;
    DELETE FROM public.annual_pro_seats WHERE member_id = p_user_id;
    UPDATE public.annual_pro_seats SET member_id = p_user_id WHERE id = seat.id;
  ELSIF p_action = 'decline' THEN
    DELETE FROM public.annual_pro_seats WHERE id = p_seat_id AND email = lower(btrim(p_email)) AND member_id IS NULL;
  ELSIF p_action = 'leave' THEN
    DELETE FROM public.annual_pro_seats WHERE member_id = p_user_id;
  ELSE RAISE EXCEPTION 'INVALID_FAMILY_ACTION';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.get_annual_pro_until(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activate_annual_pro_order(text,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_annual_pro_family(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.change_annual_pro_family(uuid,text,text,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_annual_pro_until(uuid), public.activate_annual_pro_order(text,uuid),
  public.get_annual_pro_family(uuid,text), public.change_annual_pro_family(uuid,text,text,text,uuid) TO service_role;

INSERT INTO public.pricing_plans (id, amount, price, label, name, duration_days, quota_total_grant, is_unlimited, features, is_active, description, sort_order)
VALUES ('annual_family', 210000, 210000, 'ViVu Pro Gia Đình', 'ViVu Pro Gia Đình', 365, 1, true,
  ARRAY['Lập chuyến Pro không giới hạn trong một năm', 'Chủ gói và tối đa 3 thành viên'], true,
  'Lập chuyến Pro không giới hạn trong một năm. Chia sẻ với tối đa 3 thành viên.', 30)
ON CONFLICT (id) DO NOTHING;


CREATE OR REPLACE FUNCTION public.consume_trip_wallet(p_user_id uuid, p_trip_id uuid, p_is_pro boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.profiles; t public.trips; prefs jsonb; source text; flag text;
BEGIN
  SELECT * INTO t FROM public.trips WHERE id = p_trip_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TRIP_NOT_FOUND'; END IF;
  prefs := CASE WHEN jsonb_typeof(t.preferences) = 'object' THEN t.preferences ELSE '{}'::jsonb END;
  flag := CASE WHEN p_is_pro THEN 'pro_credit_consumed' ELSE 'quota_consumed' END;
  IF COALESCE((prefs->>flag)::boolean, false) THEN RETURN jsonb_build_object('deducted', false); END IF;
  IF COALESCE((prefs->>'wallet_pending')::boolean, false) OR COALESCE((prefs->>'wallet_refunding')::boolean, false) THEN RAISE EXCEPTION 'WALLET_CONFLICT'; END IF;
  SELECT * INTO p FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  IF p_is_pro THEN
    IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN source := 'annual';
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
    'wallet_monthly_until', CASE WHEN source = 'monthly' THEN p.premium_until ELSE NULL END);
  IF p_is_pro THEN prefs := prefs || '{"is_ai_pro":true,"ai_tier":"pro"}'::jsonb; END IF;
  UPDATE public.trips SET preferences = prefs WHERE id = p_trip_id;
  RETURN jsonb_build_object('deducted', true, 'source', source);
END; $$;

CREATE OR REPLACE FUNCTION public.refund_trip_wallet(p_user_id uuid, p_trip_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.profiles; t public.trips; prefs jsonb; source text; flag text;
BEGIN
  SELECT * INTO t FROM public.trips WHERE id = p_trip_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  prefs := CASE WHEN jsonb_typeof(t.preferences) = 'object' THEN t.preferences ELSE '{}'::jsonb END; source := prefs->>'wallet_source';
  IF source IS NULL OR source NOT IN ('free', 'monthly', 'permanent', 'annual') THEN RETURN; END IF;
  flag := CASE WHEN source = 'free' THEN 'quota_consumed' ELSE 'pro_credit_consumed' END;
  IF NOT COALESCE((prefs->>flag)::boolean, false) THEN RETURN; END IF;
  SELECT * INTO p FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  IF source = 'annual' THEN
    UPDATE public.trips SET preferences = prefs || jsonb_build_object(flag, false) WHERE id = p_trip_id;
    RETURN;
  END IF;
  IF source = 'free' THEN p.quota_used := GREATEST(0, p.quota_used - 1);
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

CREATE OR REPLACE FUNCTION public.upgrade_trip_to_pro(
  p_trip_id uuid,
  p_user_id uuid
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_trip_user_id uuid;
  v_preferences jsonb;
  v_pro_credits int;
  v_monthly_credits int;
  v_premium_until timestamptz;
  v_remaining int;
  v_updated_prefs jsonb;
BEGIN
  -- 1. Kiểm tra chuyến đi và khóa dòng trip
  SELECT user_id, preferences
  INTO v_trip_user_id, v_preferences
  FROM public.trips
  WHERE id = p_trip_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TRIP_NOT_FOUND';
  END IF;

  -- 2. Kiểm tra quyền sở hữu
  IF v_trip_user_id <> p_user_id THEN
    RAISE EXCEPTION 'NOT_OWNER';
  END IF;

  -- 3. Kiểm tra chuyến đi đã là Pro chưa
  IF (v_preferences->>'is_ai_pro') = 'true' OR (v_preferences->>'ai_tier') = 'pro' THEN
    RAISE EXCEPTION 'ALREADY_PRO';
  END IF;

  -- 4. Khóa dòng profile FOR UPDATE để kiểm tra và trừ lượt
  SELECT pro_credits, monthly_credits, premium_until
  INTO v_pro_credits, v_monthly_credits, v_premium_until
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'USER_NOT_FOUND';
  END IF;

  v_pro_credits := COALESCE(v_pro_credits, 0);
  v_monthly_credits := COALESCE(v_monthly_credits, 0);

  -- 5. Trừ lượt (monthly_credits trước nếu còn hạn, sau đó pro_credits)
  IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN
    NULL;
  ELSIF v_premium_until IS NOT NULL AND v_premium_until > now() AND v_monthly_credits > 0 THEN
    v_monthly_credits := v_monthly_credits - 1;
    UPDATE public.profiles
    SET monthly_credits = v_monthly_credits,
        updated_at = now()
    WHERE id = p_user_id;
  ELSIF v_pro_credits > 0 THEN
    v_pro_credits := v_pro_credits - 1;
    UPDATE public.profiles
    SET pro_credits = v_pro_credits,
        updated_at = now()
    WHERE id = p_user_id;
  ELSE
    RAISE EXCEPTION 'NO_PRO_CREDIT';
  END IF;

  -- 6. Tính số lượt còn lại
  v_remaining := v_pro_credits + (CASE WHEN v_premium_until IS NOT NULL AND v_premium_until > now() THEN v_monthly_credits ELSE 0 END);

  IF v_remaining <= 0 THEN
    UPDATE public.profiles
    SET is_premium = false
    WHERE id = p_user_id AND role <> 'admin';
  END IF;

  -- 7. Cập nhật preferences của chuyến đi
  v_updated_prefs := (
    CASE WHEN jsonb_typeof(v_preferences) = 'object' THEN v_preferences ELSE '{}'::jsonb END
  ) || jsonb_build_object(
    'is_ai_pro', true,
    'ai_tier', 'pro',
    'pro_credit_consumed', true
  );

  UPDATE public.trips
  SET preferences = v_updated_prefs,
      updated_at = now()
  WHERE id = p_trip_id;

  RETURN v_remaining;
END;
$$;

COMMIT;
