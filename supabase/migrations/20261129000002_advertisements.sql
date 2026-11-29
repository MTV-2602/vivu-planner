BEGIN;

CREATE TABLE IF NOT EXISTS public.advertisements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  description text CHECK (char_length(description) <= 300),
  image_url text CHECK (char_length(image_url) <= 2048 AND image_url LIKE 'https://%'),
  target_url text CHECK (char_length(target_url) <= 2048 AND target_url LIKE 'https://%'),
  page text NOT NULL CHECK (page IN ('trips', 'feed')),
  placement text NOT NULL CHECK (placement IN ('top', 'left', 'right')),
  mode text NOT NULL DEFAULT 'random' CHECK (mode IN ('random', 'fixed')),
  enabled boolean NOT NULL DEFAULT false,
  starts_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS advertisements_enabled_page_idx
  ON public.advertisements (page, ends_at) WHERE enabled;

ALTER TABLE public.advertisements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.advertisements FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.advertisements TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
