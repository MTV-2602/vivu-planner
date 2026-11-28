BEGIN;

CREATE FUNCTION public.apply_trip_calendar_item(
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
COMMIT;
