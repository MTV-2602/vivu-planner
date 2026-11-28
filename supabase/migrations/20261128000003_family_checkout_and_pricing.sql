BEGIN;

GRANT SELECT ON TABLE public.annual_pro_families, public.annual_pro_seats TO service_role;

ALTER TABLE public.pricing_plans ADD COLUMN original_amount integer
  CHECK (original_amount IS NULL OR original_amount > amount);

UPDATE public.pricing_plans SET original_amount = 75000
WHERE id = 'single_trip' AND amount = 19000;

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


CREATE TABLE public.annual_pro_expiry_reminders (
  owner_id uuid NOT NULL REFERENCES public.annual_pro_families(owner_id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz NOT NULL,
  sent_at timestamptz,
  PRIMARY KEY (owner_id, expires_at)
);
ALTER TABLE public.annual_pro_expiry_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.annual_pro_expiry_reminders FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.claim_annual_pro_expiry_reminders()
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

CREATE FUNCTION public.finish_annual_pro_expiry_reminder(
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

COMMIT;
