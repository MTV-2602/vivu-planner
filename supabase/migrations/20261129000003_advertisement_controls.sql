BEGIN;

ALTER TABLE public.advertisements
  ADD COLUMN IF NOT EXISTS targets jsonb,
  ADD COLUMN IF NOT EXISTS redisplay_minutes integer NOT NULL DEFAULT 15
    CHECK (redisplay_minutes BETWEEN 1 AND 1440);

-- Keep ads created before multi-position support. Feed has no top slot.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'advertisements' AND column_name = 'placement'
  ) THEN
    UPDATE public.advertisements
    SET targets = CASE
      WHEN page = 'feed' AND placement = 'top'
        THEN '{"feed_left":"medium","feed_right":"medium"}'::jsonb
      ELSE jsonb_build_object(page || '_' || placement, 'medium')
    END
    WHERE targets IS NULL;
  END IF;
END;
$$;

ALTER TABLE public.advertisements ALTER COLUMN targets SET NOT NULL;
ALTER TABLE public.advertisements DROP CONSTRAINT IF EXISTS advertisements_targets_check;
ALTER TABLE public.advertisements ADD CONSTRAINT advertisements_targets_check CHECK (
  jsonb_typeof(targets) = 'object'
  AND targets <> '{}'::jsonb
  AND targets - ARRAY['trips_top','trips_left','trips_right','feed_left','feed_right'] = '{}'::jsonb
  AND NOT jsonb_path_exists(targets, '$.* ? (@.type() != "string" || (@ != "small" && @ != "medium" && @ != "large"))')
);
ALTER TABLE public.advertisements
  ADD COLUMN IF NOT EXISTS target_pages text[] GENERATED ALWAYS AS (array_remove(ARRAY[
    CASE WHEN targets ?| ARRAY['trips_top','trips_left','trips_right'] THEN 'trips' END,
    CASE WHEN targets ?| ARRAY['feed_left','feed_right'] THEN 'feed' END
  ], NULL::text)) STORED;

DROP INDEX IF EXISTS public.advertisements_enabled_page_idx;
ALTER TABLE public.advertisements DROP COLUMN IF EXISTS page, DROP COLUMN IF EXISTS placement;
CREATE INDEX IF NOT EXISTS advertisements_enabled_targets_idx
  ON public.advertisements USING gin (target_pages) WHERE enabled;

CREATE TABLE IF NOT EXISTS public.advertisement_clicks (
  ad_id uuid NOT NULL REFERENCES public.advertisements(id) ON DELETE CASCADE,
  target text NOT NULL CHECK (target IN ('trips_top','trips_left','trips_right','feed_left','feed_right')),
  click_count bigint NOT NULL DEFAULT 0 CHECK (click_count >= 0),
  PRIMARY KEY (ad_id, target)
);
ALTER TABLE public.advertisement_clicks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.advertisement_clicks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.advertisement_clicks TO service_role;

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
  RETURN destination;
END;
$$;
REVOKE ALL ON FUNCTION public.record_advertisement_click(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_advertisement_click(uuid,text) TO service_role;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('advertisement-images', 'advertisement-images', true, 3145728, ARRAY['image/jpeg','image/png','image/webp'])
ON CONFLICT (id) DO UPDATE
SET public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

NOTIFY pgrst, 'reload schema';
COMMIT;
