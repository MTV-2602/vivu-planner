BEGIN;

DO $$
DECLARE owner_id uuid := gen_random_uuid();
DECLARE viewer_id uuid := gen_random_uuid();
DECLARE trip_id uuid;
DECLARE removed_id uuid;
DECLARE later_id uuid;
DECLARE first_id uuid;
DECLARE manual_id uuid := gen_random_uuid();
DECLARE saved public.trips%ROWTYPE;
BEGIN
  INSERT INTO auth.users (id, email) VALUES
    (owner_id, owner_id || '@example.com'), (viewer_id, viewer_id || '@example.com');
  INSERT INTO public.trips (user_id, title, destination_city, start_date, end_date, budget_total, preferences, budget_breakdown)
    VALUES (owner_id, 'Calendar deletion', 'Hanoi', '2026-12-01', '2026-12-04', 1000,
      '{"standby_places":[{"id":"existing","name":"Existing"},{"id":"museum","name":"Old"},{"id":"lunch","name":"Lunch"}]}',
      '{"planned_by_day":{"1":{"total":100},"2":{"total":200},"3":{"total":300}},"actual_expenses":{"total":80},"expense_logs":[{"day_number":2,"amount":30},{"day_number":3,"amount":50}]}')
    RETURNING id INTO trip_id;
  INSERT INTO public.trip_collaborators (trip_id, user_id, role) VALUES (trip_id, viewer_id, 'viewer');
  INSERT INTO public.itinerary_days (trip_id, day_number, date)
    VALUES (trip_id, 1, '2026-12-01') RETURNING id INTO first_id;
  INSERT INTO public.itinerary_days (trip_id, day_number, date)
    VALUES (trip_id, 2, '2026-12-02') RETURNING id INTO removed_id;
  INSERT INTO public.itinerary_days (trip_id, day_number, date)
    VALUES (trip_id, 3, '2026-12-03') RETURNING id INTO later_id;
  INSERT INTO public.itinerary_days (trip_id, day_number, date) VALUES (trip_id, 4, '2026-12-04');
  INSERT INTO public.itinerary_items (id, day_id, item_type, title, status) VALUES
    (manual_id, removed_id, 'attraction', 'Manual stop', 'planned'),
    (gen_random_uuid(), removed_id, 'attraction', 'Skipped stop', 'skipped');
  INSERT INTO public.itinerary_items (day_id, item_type, title, google_place_id)
    VALUES (later_id, 'dining', 'Lunch', 'lunch');
  INSERT INTO public.itinerary_items (day_id, item_type, title, google_place_id, start_time, end_time, estimated_cost, i18n)
    VALUES (removed_id, 'attraction', 'Museum', 'museum', '09:00', '10:15', 50, '{"original_price":80}');

  BEGIN
    PERFORM public.delete_trip_calendar_day(trip_id, viewer_id, false, removed_id, true);
    RAISE EXCEPTION 'Viewer could delete an itinerary day';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'CALENDAR_FORBIDDEN' THEN RAISE; END IF;
  END;

  PERFORM public.delete_trip_calendar_day(trip_id, owner_id, false, removed_id, true);
  SELECT * INTO STRICT saved FROM public.trips WHERE id = trip_id;
  ASSERT saved.preferences->'standby_places' @> jsonb_build_array(
    jsonb_build_object('id', manual_id, 'name', 'Manual stop'),
    '{"id":"museum","name":"Museum","cost":50,"suggestedDuration":75,"original_price":80}'::jsonb,
    '{"id":"existing"}'::jsonb, '{"id":"lunch"}'::jsonb) AND jsonb_array_length(saved.preferences->'standby_places') = 4;
  ASSERT saved.budget_breakdown->'planned_by_day' = '{"1":{"total":100},"2":{"total":300}}';
  ASSERT saved.budget_breakdown->'expense_logs' = '[{"day_number":0,"amount":30},{"day_number":2,"amount":50}]';
  ASSERT saved.budget_breakdown->'actual_expenses' = '{"total":80}';
  ASSERT saved.end_date = '2026-12-03';
  ASSERT EXISTS (SELECT 1 FROM public.itinerary_days day JOIN public.itinerary_items item ON item.day_id = day.id
    WHERE day.id = later_id AND day.day_number = 2 AND day.date = '2026-12-02' AND item.title = 'Lunch');
  ASSERT NOT EXISTS (SELECT 1 FROM public.itinerary_items WHERE day_id = removed_id);
  ASSERT NOT public.delete_trip_calendar_day(trip_id, owner_id, false, removed_id, true);

  PERFORM public.delete_trip_calendar_day(trip_id, owner_id, false, later_id, false);
  SELECT * INTO STRICT saved FROM public.trips WHERE id = trip_id;
  ASSERT saved.preferences->'deleted_calendar_titles' @> '["Lunch"]';
  ASSERT saved.preferences->'standby_places' @> '[{"id":"existing"}]'
    AND NOT saved.preferences->'standby_places' @> '[{"id":"lunch"}]'
    AND jsonb_array_length(saved.preferences->'standby_places') = 3;
  PERFORM public.delete_trip_calendar_day(trip_id, owner_id, false, first_id, false);
  ASSERT NOT public.delete_trip_calendar_day(trip_id, owner_id, false,
    (SELECT id FROM public.itinerary_days WHERE itinerary_days.trip_id = saved.id), true);
END;
$$;

ROLLBACK;
