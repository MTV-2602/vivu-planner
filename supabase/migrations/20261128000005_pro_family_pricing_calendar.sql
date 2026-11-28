-- ViVu Planner | Cập nhật Supabase cho database đã có schema gốc.
-- Chạy toàn bộ file một lần trong Supabase SQL Editor.
-- Gồm lượt Pro dùng thử, gói Gia Đình, giá ưu đãi, nhắc gia hạn và lịch tự lưu.

BEGIN;

-- 1. Lượt Pro dùng thử
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS pro_trial_granted boolean NOT NULL DEFAULT false;

UPDATE public.profiles
SET pro_credits = pro_credits + 1, pro_trial_granted = true
WHERE role = 'user' AND NOT pro_trial_granted;

CREATE OR REPLACE FUNCTION public.grant_profile_pro_trial()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.role = 'user' THEN
      NEW.pro_credits := COALESCE(NEW.pro_credits, 0) + 1;
      NEW.pro_trial_granted := true;
    END IF;
  ELSIF OLD.pro_trial_granted THEN
    NEW.pro_trial_granted := true;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_pro_trial ON public.profiles;
CREATE TRIGGER trg_profiles_pro_trial
  BEFORE INSERT OR UPDATE OF pro_trial_granted ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.grant_profile_pro_trial();

-- 2. Gói Gia Đình và quyền dùng Pro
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

-- 3. Giá ưu đãi, thanh toán và nhắc gia hạn
GRANT SELECT ON TABLE public.annual_pro_families, public.annual_pro_seats TO service_role;

-- Khởi tạo ưu đãi cũ khi thêm cột lần đầu để giữ các mức giá admin chỉnh sau đó.
DO $$
BEGIN
  LOCK TABLE public.pricing_plans IN ACCESS EXCLUSIVE MODE;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = 'public.pricing_plans'::regclass
      AND attname = 'original_amount' AND NOT attisdropped
  ) THEN
    ALTER TABLE public.pricing_plans ADD COLUMN original_amount integer
      CHECK (original_amount IS NULL OR original_amount > amount);
    UPDATE public.pricing_plans SET original_amount = 75000
    WHERE id = 'single_trip' AND amount = 19000;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.can_purchase_annual_pro(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.annual_pro_seats AS s
    JOIN public.annual_pro_families AS f ON f.owner_id = s.owner_id
    WHERE s.member_id = p_user_id AND f.expires_at > now()
  )
$$;

CREATE OR REPLACE FUNCTION public.guard_annual_pro_checkout()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.plan = 'annual_family' AND NEW.status = 'pending' THEN
    PERFORM 1 FROM public.profiles WHERE id = NEW.user_id FOR UPDATE;
    IF NOT public.can_purchase_annual_pro(NEW.user_id) THEN RAISE EXCEPTION 'ALREADY_IN_FAMILY'; END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_annual_pro_checkout ON public.payment_orders;
CREATE TRIGGER guard_annual_pro_checkout BEFORE INSERT ON public.payment_orders
FOR EACH ROW EXECUTE FUNCTION public.guard_annual_pro_checkout();

CREATE OR REPLACE FUNCTION public.activate_annual_pro_order(p_order_id text, p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE entry public.payment_orders;
BEGIN
  SELECT * INTO entry FROM public.payment_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR entry.user_id <> p_user_id OR entry.plan <> 'annual_family' OR entry.amount <= 0
    OR entry.status NOT IN ('pending', 'cancelled', 'completed') THEN
    RAISE EXCEPTION 'INVALID_ANNUAL_ORDER';
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  INSERT INTO public.annual_pro_purchases (order_id, owner_id) VALUES (p_order_id, p_user_id) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT public.can_purchase_annual_pro(p_user_id) THEN RAISE EXCEPTION 'ALREADY_IN_FAMILY'; END IF;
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
  SELECT * INTO own_group FROM public.annual_pro_families WHERE owner_id = p_user_id;
  SELECT f.* INTO member_group FROM public.annual_pro_families f
    JOIN public.annual_pro_seats s ON s.owner_id = f.owner_id
    WHERE s.member_id = p_user_id AND f.expires_at > now();
  IF member_group.owner_id IS NOT NULL AND own_group.expires_at <= now() THEN own_group := NULL; END IF;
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
    IF EXISTS (SELECT 1 FROM public.payment_orders
      WHERE user_id = p_user_id AND plan = 'annual_family' AND status = 'pending'
        AND created_at > now() - interval '30 minutes') THEN
      RAISE EXCEPTION 'FAMILY_CHECKOUT_PENDING';
    END IF;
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


CREATE TABLE IF NOT EXISTS public.annual_pro_expiry_reminders (
  owner_id uuid NOT NULL REFERENCES public.annual_pro_families(owner_id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz NOT NULL,
  sent_at timestamptz,
  PRIMARY KEY (owner_id, expires_at)
);
ALTER TABLE public.annual_pro_expiry_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.annual_pro_expiry_reminders FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.claim_annual_pro_expiry_reminders()
RETURNS TABLE (owner_id uuid, expires_at timestamptz, claimed_at timestamptz, email text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH claimed AS (
    INSERT INTO public.annual_pro_expiry_reminders AS reminder (owner_id, expires_at, claimed_at)
    SELECT family.owner_id, family.expires_at, now()
    FROM public.annual_pro_families AS family
    JOIN public.profiles AS profile ON profile.id = family.owner_id
    LEFT JOIN public.annual_pro_expiry_reminders AS previous
      ON previous.owner_id = family.owner_id AND previous.expires_at = family.expires_at
    WHERE family.expires_at > now() AND family.expires_at <= now() + interval '7 days'
      AND nullif(btrim(profile.email), '') IS NOT NULL
      AND previous.sent_at IS NULL
      AND (previous.claimed_at IS NULL OR previous.claimed_at <= now() - interval '15 minutes')
    ORDER BY family.expires_at
    LIMIT 25
    ON CONFLICT ON CONSTRAINT annual_pro_expiry_reminders_pkey DO UPDATE SET claimed_at = EXCLUDED.claimed_at
    WHERE reminder.sent_at IS NULL AND reminder.claimed_at <= now() - interval '15 minutes'
    RETURNING reminder.owner_id, reminder.expires_at, reminder.claimed_at
  )
  SELECT claimed.owner_id, claimed.expires_at, claimed.claimed_at, profile.email
  FROM claimed JOIN public.profiles AS profile ON profile.id = claimed.owner_id
$$;

CREATE OR REPLACE FUNCTION public.finish_annual_pro_expiry_reminder(
  p_owner_id uuid, p_expires_at timestamptz, p_claimed_at timestamptz, p_sent boolean
) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  UPDATE public.annual_pro_expiry_reminders
  SET sent_at = CASE WHEN p_sent THEN now() END,
      claimed_at = CASE WHEN p_sent THEN claimed_at ELSE '-infinity'::timestamptz END
  WHERE owner_id = p_owner_id AND expires_at = p_expires_at AND claimed_at = p_claimed_at
$$;

REVOKE ALL ON FUNCTION public.can_purchase_annual_pro(uuid), public.guard_annual_pro_checkout(),
  public.claim_annual_pro_expiry_reminders(), public.finish_annual_pro_expiry_reminder(uuid,timestamptz,timestamptz,boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_purchase_annual_pro(uuid),
  public.claim_annual_pro_expiry_reminders(), public.finish_annual_pro_expiry_reminder(uuid,timestamptz,timestamptz,boolean)
  TO service_role;

REVOKE ALL ON FUNCTION public.get_annual_pro_until(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activate_annual_pro_order(text,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_annual_pro_family(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.change_annual_pro_family(uuid,text,text,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_annual_pro_until(uuid), public.activate_annual_pro_order(text,uuid),
  public.get_annual_pro_family(uuid,text), public.change_annual_pro_family(uuid,text,text,text,uuid) TO service_role;

-- 4. Lưu mọi thay đổi của lịch trình
CREATE OR REPLACE FUNCTION public.apply_trip_calendar_item(
  p_trip_id uuid, p_actor_id uuid, p_is_admin boolean, p_item_id uuid, p_action text,
  p_day int, p_start int, p_end int, p_event jsonb, p_standby jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE target_day uuid;
DECLARE owner uuid;
DECLARE prefs jsonb;
DECLARE place_key text;
DECLARE standby_items jsonb;
DECLARE item_category public.item_type;
BEGIN
  SELECT user_id, coalesce(preferences, '{}'::jsonb) INTO owner, prefs
  FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF jsonb_typeof(prefs) <> 'object' THEN prefs := '{}'::jsonb; END IF;
  IF NOT p_is_admin AND owner <> p_actor_id AND NOT EXISTS (
    SELECT 1 FROM public.trip_collaborators WHERE trip_id = p_trip_id AND user_id = p_actor_id AND role = 'editor'
  ) THEN RAISE EXCEPTION 'CALENDAR_FORBIDDEN'; END IF;

  IF p_action IN ('move_event', 'assign_standby') THEN
    SELECT id INTO target_day FROM public.itinerary_days WHERE trip_id = p_trip_id AND day_number = p_day;
    IF target_day IS NULL OR p_start < 0 OR p_end <= p_start OR p_end > 1440 THEN RETURN false; END IF;
  END IF;

  IF p_action = 'move_event' THEN
    UPDATE public.itinerary_items SET day_id = target_day,
      start_time = make_time(p_start / 60, p_start % 60, 0), end_time = make_time(p_end / 60, p_end % 60, 0),
      order_index = p_start
    WHERE id = p_item_id AND day_id IN (SELECT id FROM public.itinerary_days WHERE trip_id = p_trip_id);
    IF NOT FOUND THEN RETURN false; END IF;
  ELSIF p_action = 'assign_standby' THEN
    place_key := p_event->>'placeId';
    IF place_key IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.itinerary_items AS item JOIN public.itinerary_days AS day ON day.id = item.day_id
      WHERE day.trip_id = p_trip_id AND item.google_place_id = place_key AND item.id <> p_item_id
    ) THEN RETURN false; END IF;
    item_category := (CASE p_event->>'category'
      WHEN 'hotel' THEN 'accommodation' WHEN 'cafe' THEN 'dining'
      WHEN 'accommodation' THEN 'accommodation' WHEN 'transport' THEN 'transport'
      WHEN 'dining' THEN 'dining' WHEN 'rental' THEN 'rental'
      WHEN 'experience' THEN 'experience' ELSE 'attraction' END)::public.item_type;
    INSERT INTO public.itinerary_items (
      id, day_id, item_type, title, description, start_time, end_time, location_name, location_lat,
      location_lng, google_place_id, estimated_cost, order_index, i18n
    ) VALUES (
      p_item_id, target_day, item_category, p_event->>'title', p_event->>'notes',
      make_time(p_start / 60, p_start % 60, 0), make_time(p_end / 60, p_end % 60, 0),
      p_event->>'address', (p_event->>'lat')::double precision, (p_event->>'lng')::double precision,
      place_key, (p_event->>'cost')::numeric, p_start,
      coalesce(p_event->'i18n', '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object('original_price', p_event->'original_price'))
    ) ON CONFLICT (id) DO NOTHING;
  ELSIF p_action IN ('return_standby', 'delete_event') THEN
    DELETE FROM public.itinerary_items
    WHERE id = p_item_id AND day_id IN (SELECT id FROM public.itinerary_days WHERE trip_id = p_trip_id);
    IF NOT FOUND THEN RETURN true; END IF;
    IF p_action = 'return_standby' THEN place_key := p_standby->>'id'; END IF;
  ELSIF p_action = 'add_standby' THEN
    place_key := p_standby->>'id';
  ELSE
    RETURN false;
  END IF;

  IF place_key IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(item), '[]'::jsonb) INTO standby_items
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(prefs->'standby_places') = 'array'
      THEN prefs->'standby_places' ELSE '[]'::jsonb END) AS item
    WHERE item->>'id' IS DISTINCT FROM place_key;
    IF p_action IN ('return_standby', 'add_standby') THEN standby_items := standby_items || jsonb_build_array(p_standby); END IF;
    prefs := jsonb_set(prefs, '{standby_places}', standby_items, true);
  END IF;
  IF p_action <> 'add_standby' THEN
    WITH ranked AS (
      SELECT item.id, row_number() OVER (PARTITION BY item.day_id ORDER BY item.start_time, item.order_index, item.id)::int AS position
      FROM public.itinerary_items AS item JOIN public.itinerary_days AS day ON day.id = item.day_id
      WHERE day.trip_id = p_trip_id
    )
    UPDATE public.itinerary_items AS item SET order_index = ranked.position FROM ranked
    WHERE item.id = ranked.id AND item.order_index <> ranked.position;
  END IF;
  UPDATE public.trips SET preferences = prefs, updated_at = clock_timestamp() WHERE id = p_trip_id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_trip_calendar_item(uuid,uuid,boolean,uuid,text,int,int,int,jsonb,jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_trip_calendar_item(uuid,uuid,boolean,uuid,text,int,int,int,jsonb,jsonb)
  TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
