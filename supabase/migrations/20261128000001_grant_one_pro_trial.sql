BEGIN;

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

COMMIT;
