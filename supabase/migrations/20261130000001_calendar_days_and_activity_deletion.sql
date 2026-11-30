CREATE OR REPLACE FUNCTION public.append_trip_calendar_day(
  p_trip_id uuid, p_actor_id uuid, p_is_admin boolean, p_day int
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE trip public.trips%ROWTYPE;
DECLARE last_day public.itinerary_days%ROWTYPE;
DECLARE next_date date;
BEGIN
  SELECT * INTO trip FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT p_is_admin AND trip.user_id IS DISTINCT FROM p_actor_id AND NOT EXISTS (
    SELECT 1 FROM public.trip_collaborators WHERE trip_id = p_trip_id AND user_id = p_actor_id AND role = 'editor'
  ) THEN RAISE EXCEPTION 'CALENDAR_FORBIDDEN'; END IF;

  SELECT * INTO last_day FROM public.itinerary_days WHERE trip_id = p_trip_id ORDER BY day_number DESC LIMIT 1;
  IF EXISTS (SELECT 1 FROM public.itinerary_days WHERE trip_id = p_trip_id AND day_number = p_day) THEN RETURN true; END IF;
  IF p_day IS DISTINCT FROM coalesce(last_day.day_number, 0) + 1 THEN RETURN false; END IF;

  next_date := coalesce(last_day.date + 1, trip.start_date);
  INSERT INTO public.itinerary_days (trip_id, day_number, date) VALUES (p_trip_id, p_day, next_date);
  UPDATE public.trips SET end_date = greatest(end_date, next_date), updated_at = clock_timestamp() WHERE id = p_trip_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_trip_calendar_activity(
  p_trip_id uuid, p_actor_id uuid, p_is_admin boolean, p_item_id uuid
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE removed_title text;
BEGIN
  PERFORM 1 FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  SELECT item.title INTO removed_title FROM public.itinerary_items AS item
  JOIN public.itinerary_days AS day ON day.id = item.day_id
  WHERE day.trip_id = p_trip_id AND item.id = p_item_id;

  IF NOT public.apply_trip_calendar_item(
    p_trip_id, p_actor_id, p_is_admin, p_item_id, 'delete_event', NULL, NULL, NULL, NULL, NULL
  ) THEN RETURN false; END IF;

  -- Keep the deleted activity out of suggestions derived from the candidate pool.
  IF removed_title IS NOT NULL THEN
    UPDATE public.trips SET preferences = jsonb_set(preferences, '{deleted_calendar_titles}',
      CASE WHEN jsonb_typeof(preferences->'deleted_calendar_titles') = 'array' THEN preferences->'deleted_calendar_titles'
        ELSE '[]'::jsonb END || jsonb_build_array(removed_title))
    WHERE id = p_trip_id;
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.append_trip_calendar_day(uuid,uuid,boolean,int),
  public.delete_trip_calendar_activity(uuid,uuid,boolean,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.append_trip_calendar_day(uuid,uuid,boolean,int),
  public.delete_trip_calendar_activity(uuid,uuid,boolean,uuid) TO service_role;
