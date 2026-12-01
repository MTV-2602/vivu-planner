CREATE OR REPLACE FUNCTION public.delete_trip_calendar_day(
  p_trip_id uuid, p_actor_id uuid, p_is_admin boolean, p_day_id uuid, p_return_to_cart boolean
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE trip public.trips%ROWTYPE;
DECLARE removed_day int;
DECLARE later_day record;
DECLARE prefs jsonb;
DECLARE breakdown jsonb;
DECLARE removed_titles jsonb;
DECLARE standby_places jsonb;
BEGIN
  SELECT * INTO trip FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_is_admin IS DISTINCT FROM true AND trip.user_id IS DISTINCT FROM p_actor_id AND NOT EXISTS (
    SELECT 1 FROM public.trip_collaborators WHERE trip_id = p_trip_id AND user_id = p_actor_id AND role = 'editor'
  ) THEN RAISE EXCEPTION 'CALENDAR_FORBIDDEN'; END IF;

  SELECT day_number INTO removed_day FROM public.itinerary_days WHERE id = p_day_id AND trip_id = p_trip_id;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM public.itinerary_days WHERE trip_id = p_trip_id AND id <> p_day_id
  ) THEN RETURN false; END IF;

  prefs := CASE WHEN jsonb_typeof(trip.preferences) = 'object' THEN trip.preferences ELSE '{}'::jsonb END;
  -- Keep candidate suggestions from automatically returning removed activities to the cart.
  SELECT coalesce(jsonb_agg(DISTINCT title), '[]'::jsonb) INTO removed_titles
    FROM public.itinerary_items WHERE day_id = p_day_id AND status NOT IN ('replaced', 'skipped');
  prefs := jsonb_set(prefs, '{deleted_calendar_titles}',
    CASE WHEN jsonb_typeof(prefs->'deleted_calendar_titles') = 'array' THEN prefs->'deleted_calendar_titles'
      ELSE '[]'::jsonb END || removed_titles);
  WITH day_items AS (
    SELECT item.*, coalesce(nullif(item.google_place_id, ''), item.id::text) AS place_key
    FROM public.itinerary_items AS item
    WHERE item.day_id = p_day_id AND item.status NOT IN ('replaced', 'skipped')
  ), returned AS (
    SELECT DISTINCT ON (place_key) place_key, item.order_index, jsonb_build_object(
      'id', place_key, 'name', item.title, 'category', item.item_type, 'address', item.location_name,
      'lat', item.location_lat, 'lng', item.location_lng, 'cost', item.estimated_cost,
      'suggestedDuration', CASE WHEN item.end_time > item.start_time
        THEN greatest(1, floor(extract(epoch FROM (item.end_time - item.start_time)) / 60)::int) ELSE 90 END,
      'partner_id', coalesce(item.partner_id::text, item.i18n->>'partner_id'),
      'is_partner', CASE WHEN item.partner_id IS NOT NULL THEN 'true'::jsonb ELSE item.i18n->'is_partner' END,
      'is_pro_partner', CASE WHEN item.partner_id IS NOT NULL THEN 'true'::jsonb ELSE item.i18n->'is_pro_partner' END,
      'pro_badge', item.i18n->'pro_badge', 'i18n', item.i18n,
      'location_verified', item.i18n->'location_verified', 'coordinate_source', item.i18n->'coordinate_source',
      'opening_hours', item.i18n->'opening_hours', 'original_price', item.i18n->'original_price'
    ) AS place
    FROM day_items AS item
    WHERE p_return_to_cart
    ORDER BY place_key, item.order_index, item.id
  ), standby AS (
    SELECT place, 0 AS source_order, position AS sort_order
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(prefs->'standby_places') = 'array'
      THEN prefs->'standby_places' ELSE '[]'::jsonb END) WITH ORDINALITY AS existing(place, position)
    WHERE NOT EXISTS (SELECT 1 FROM day_items WHERE place_key = existing.place->>'id')
    UNION ALL
    SELECT place, 1, order_index FROM returned
  )
  SELECT coalesce(jsonb_agg(place ORDER BY source_order, sort_order, place->>'id'), '[]'::jsonb)
    INTO standby_places FROM standby;
  prefs := jsonb_set(prefs, '{standby_places}', standby_places);

  DELETE FROM public.itinerary_days WHERE id = p_day_id AND trip_id = p_trip_id;
  -- Renumber in order so each unique day number is free before it is reused.
  FOR later_day IN SELECT id FROM public.itinerary_days
    WHERE trip_id = p_trip_id AND day_number > removed_day ORDER BY day_number
  LOOP
    UPDATE public.itinerary_days SET day_number = day_number - 1, date = date - 1, weather_summary = NULL
      WHERE id = later_day.id;
  END LOOP;

  breakdown := trip.budget_breakdown;
  IF jsonb_typeof(breakdown->'planned_by_day') = 'object' THEN
    SELECT jsonb_set(breakdown, '{planned_by_day}', coalesce(jsonb_object_agg(
      CASE WHEN day_number > removed_day THEN (day_number - 1)::text ELSE key END, value
    ), '{}'::jsonb)) INTO breakdown
    FROM (SELECT key, value, CASE WHEN key ~ '^[1-9][0-9]{0,9}$' THEN key::numeric END AS day_number
      FROM jsonb_each(breakdown->'planned_by_day')) AS plans
    WHERE day_number IS DISTINCT FROM removed_day;
  END IF;
  IF jsonb_typeof(breakdown->'expense_logs') = 'array' THEN
    -- Day 0 keeps recorded spending in the trip journal after its calendar day is removed.
    SELECT jsonb_set(breakdown, '{expense_logs}', coalesce(jsonb_agg(CASE
      WHEN day_number = removed_day THEN jsonb_set(log, '{day_number}', '0'::jsonb)
      WHEN day_number > removed_day THEN jsonb_set(log, '{day_number}', to_jsonb(day_number - 1))
      ELSE log END ORDER BY position), '[]'::jsonb)) INTO breakdown
    FROM (SELECT log, position, CASE WHEN log->>'day_number' ~ '^[1-9][0-9]{0,9}$'
      THEN (log->>'day_number')::numeric END AS day_number
      FROM jsonb_array_elements(breakdown->'expense_logs') WITH ORDINALITY AS logs(log, position)) AS expenses;
  END IF;

  UPDATE public.trips SET preferences = prefs, budget_breakdown = breakdown, updated_at = clock_timestamp(),
    end_date = (SELECT max(date) FROM public.itinerary_days WHERE trip_id = p_trip_id)
    WHERE id = p_trip_id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_trip_calendar_day(uuid,uuid,boolean,uuid,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_trip_calendar_day(uuid,uuid,boolean,uuid,boolean) TO service_role;

NOTIFY pgrst, 'reload schema';
