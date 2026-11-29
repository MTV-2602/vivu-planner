BEGIN;

ALTER TABLE public.advertisements DROP CONSTRAINT IF EXISTS advertisements_targets_check;
ALTER TABLE public.advertisements ADD CONSTRAINT advertisements_targets_check CHECK (
  jsonb_typeof(targets) = 'object'
  AND targets <> '{}'::jsonb
  AND targets - ARRAY['trips_top','trips_left','trips_right','feed_left','feed_right'] = '{}'::jsonb
  AND NOT jsonb_path_exists(targets, 'strict $.* ? (@.type() != "string" || (@ != "small" && @ != "medium" && @ != "large"))')
);

CREATE TABLE IF NOT EXISTS public.advertisement_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  side_size text NOT NULL DEFAULT 'medium' CHECK (side_size IN ('small','medium','large'))
);
INSERT INTO public.advertisement_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.advertisement_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.advertisement_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON TABLE public.advertisement_settings TO service_role;

CREATE TABLE IF NOT EXISTS public.advertisement_daily_clicks (
  day date PRIMARY KEY,
  click_count bigint NOT NULL DEFAULT 0 CHECK (click_count >= 0)
);
ALTER TABLE public.advertisement_daily_clicks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.advertisement_daily_clicks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.advertisement_daily_clicks TO service_role;

CREATE OR REPLACE FUNCTION public.record_advertisement_click(p_ad_id uuid, p_target text)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  destination text;
BEGIN
  SELECT target_url INTO destination
  FROM public.advertisements
  WHERE id = p_ad_id AND enabled AND targets ? p_target
    AND (starts_at IS NULL OR starts_at <= now())
    AND (ends_at IS NULL OR ends_at > now())
  FOR KEY SHARE;
  IF destination IS NULL THEN RETURN NULL; END IF;

  INSERT INTO public.advertisement_clicks(ad_id, target, click_count)
  VALUES (p_ad_id, p_target, 1)
  ON CONFLICT (ad_id, target) DO UPDATE
    SET click_count = advertisement_clicks.click_count + 1;

  INSERT INTO public.advertisement_daily_clicks(day, click_count)
  VALUES ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 1)
  ON CONFLICT (day) DO UPDATE
    SET click_count = advertisement_daily_clicks.click_count + 1;

  RETURN destination;
END;
$$;
REVOKE ALL ON FUNCTION public.record_advertisement_click(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_advertisement_click(uuid,text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
