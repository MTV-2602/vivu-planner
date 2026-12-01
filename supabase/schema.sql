-- =============================================================================
--  ViVu Planner — Production Standard Database Schema
--  Version: 2.2.0 (Strict Linear Dependency Order — 100% Clean Execution)
--  Authors: Senior Database Architect Team
--
--  Execution Order (Strict Topological Hierarchy):
--  1. Optional Idempotent Cleanup (Commented out by default for safety)
--  2. Extensions (pgcrypto, pg_trgm)
--  3. Custom Types & Enums
--  4. Tables DDL (Strict top-to-bottom Foreign Key dependency order)
--  5. Incremental Schema Sync Columns
--  6. Security & Helper Functions (can_edit_trip, can_view_trip, is_admin)
--  7. Row Level Security (RLS) & Policies (Tables & Functions already exist)
--  8. Trigger Functions & Triggers
--  9. High-Performance Indexes
--  10. Supabase Auth Custom Claims Hook & Permissions
--  11. Admin Dashboard Views
--  12. Seed Data
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. OPTIONAL IDEMPOTENT CLEANUP (CHỈ DÙNG KHI CẦN RESET TOÀN BỘ DB DEV/TEST)
-- CẢNH BÁO: MẶC ĐỊNH ĐÃ ĐƯỢC COMMENT ĐỂ BẢO VỆ AN TOÀN TUYỆT ĐỐI CHO DỮ LIỆU THẬT TRÊN PRODUCTION.
-- ---------------------------------------------------------------------------
/*
DROP VIEW IF EXISTS public.admin_stats_view CASCADE;
DROP VIEW IF EXISTS public.admin_users_view CASCADE;
DROP TABLE IF EXISTS public.place_suggestions CASCADE;
DROP TABLE IF EXISTS public.trip_tickets CASCADE;
DROP TABLE IF EXISTS public.trip_cart_items CASCADE;
DROP TABLE IF EXISTS public.payment_webhook_logs CASCADE;
DROP TABLE IF EXISTS public.pricing_plan_history CASCADE;
DROP TABLE IF EXISTS public.place_reviews CASCADE;
DROP TABLE IF EXISTS public.trip_collaborators CASCADE;
DROP TABLE IF EXISTS public.bookings CASCADE;
DROP TABLE IF EXISTS public.pricing_plans CASCADE;
DROP TABLE IF EXISTS public.gemini_api_keys CASCADE;
DROP TABLE IF EXISTS public.places_cache CASCADE;
DROP TABLE IF EXISTS public.partner_analytics CASCADE;
DROP TABLE IF EXISTS public.itinerary_revisions CASCADE;
DROP TABLE IF EXISTS public.disruption_events CASCADE;
DROP TABLE IF EXISTS public.itinerary_items CASCADE;
DROP TABLE IF EXISTS public.itinerary_days CASCADE;
DROP TABLE IF EXISTS public.trip_chat_messages CASCADE;
DROP TABLE IF EXISTS public.payment_orders CASCADE;
DROP TABLE IF EXISTS public.trips CASCADE;
DROP TABLE IF EXISTS public.partners CASCADE;
DROP TABLE IF EXISTS public.profiles CASCADE;
DROP TYPE IF EXISTS public.payment_provider CASCADE;
DROP TYPE IF EXISTS public.collaborator_role CASCADE;
DROP TYPE IF EXISTS public.partner_event_type CASCADE;
DROP TYPE IF EXISTS public.booking_status CASCADE;
DROP TYPE IF EXISTS public.chat_role CASCADE;
DROP TYPE IF EXISTS public.partner_category CASCADE;
DROP TYPE IF EXISTS public.api_key_status CASCADE;
DROP TYPE IF EXISTS public.payment_status CASCADE;
DROP TYPE IF EXISTS public.disruption_type CASCADE;
DROP TYPE IF EXISTS public.item_status CASCADE;
DROP TYPE IF EXISTS public.item_type CASCADE;
DROP TYPE IF EXISTS public.trip_status CASCADE;
DROP TYPE IF EXISTS public.traveler_type CASCADE;
DROP TYPE IF EXISTS public.user_role CASCADE;
*/

-- ---------------------------------------------------------------------------
-- 2. EXTENSIONS
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- ---------------------------------------------------------------------------
-- 3. CUSTOM TYPES & ENUMS (Centralized, No duplicates)
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE public.user_role AS ENUM ('user', 'admin');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.traveler_type AS ENUM ('solo', 'couple', 'family', 'friends', 'other');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.trip_status AS ENUM ('draft', 'active', 'completed', 'archived');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.item_type AS ENUM ('accommodation', 'transport', 'dining', 'attraction', 'rental', 'experience');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.item_status AS ENUM ('planned', 'confirmed', 'skipped', 'replaced');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.disruption_type AS ENUM ('delay', 'budget_shortage', 'health_issue', 'weather_change', 'other');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.payment_status AS ENUM ('pending', 'completed', 'cancelled', 'refunded');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.api_key_status AS ENUM ('active', 'rate_limited', 'quota_exceeded', 'invalid', 'disabled');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.partner_category AS ENUM ('hotel', 'homestay', 'resort', 'restaurant', 'cafe', 'attraction', 'transport', 'experience');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.chat_role AS ENUM ('user', 'assistant', 'model');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.booking_status AS ENUM ('pending', 'confirmed', 'cancelled');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.partner_event_type AS ENUM ('impression', 'click', 'booking', 'skip');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.collaborator_role AS ENUM ('editor', 'viewer');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.payment_provider AS ENUM ('payos', 'momo', 'other');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- 4. BASE TABLES DDL (Order: Parent Tables -> Child Tables)
-- ---------------------------------------------------------------------------

-- ── 4.1 profiles ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.profiles (
  id            uuid        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email         text,
  full_name     text        NOT NULL DEFAULT '',
  avatar_url    text,
  phone         text,
  role          public.user_role NOT NULL DEFAULT 'user',
  -- Goi dich vu & Han muc
  is_premium      boolean     NOT NULL DEFAULT false,
  premium_until   timestamptz,
  pro_credits     int         NOT NULL DEFAULT 0 CHECK (pro_credits >= 0),
  pro_trial_granted boolean NOT NULL DEFAULT false,
  monthly_credits int         NOT NULL DEFAULT 0 CHECK (monthly_credits >= 0),
  quota_total     int         NOT NULL DEFAULT 3 CHECK (quota_total >= 0),
  quota_used      int         NOT NULL DEFAULT 0 CHECK (quota_used >= 0),
  -- Cot sinh tu dong ho tro tuong thich nguoc (v1 fallback)
  custom_quota    int         GENERATED ALWAYS AS (quota_total) STORED,
  trips_used      int         GENERATED ALWAYS AS (quota_used) STORED,
  -- Timestamps
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.profiles IS 'Ho so nguoi dung, phan quyen he thong va han muc su dung AI';
COMMENT ON COLUMN public.profiles.id IS 'Khoa ngoai lien ket 1-1 voi auth.users cua Supabase';
COMMENT ON COLUMN public.profiles.quota_total IS 'Tong so luot tao chuyen di duoc phep (Free mac dinh: 3)';
COMMENT ON COLUMN public.profiles.quota_used IS 'So luot tao chuyen di da su dung thuc te';

-- ── 4.2 partners ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.partners (
  id               uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text    NOT NULL,
  category         public.partner_category NOT NULL,
  city             text    NOT NULL,
  district         text,
  address          text    NOT NULL,
  lat              double precision,
  lng              double precision,
  contact_phone    text,
  contact_email    text,
  website_url      text,
  booking_url      text,
  description      text,
  image_urls       text[]  NOT NULL DEFAULT '{}',
  price_level      int     NOT NULL DEFAULT 2 CHECK (price_level BETWEEN 1 AND 4),
  tags             text[]  NOT NULL DEFAULT '{}',
  cuisine_tags     text[]  NOT NULL DEFAULT '{}',
  amenity_tags     text[]  NOT NULL DEFAULT '{}',
  dietary_safe     text[]  NOT NULL DEFAULT '{}',
  admin_rating     int     NOT NULL DEFAULT 3 CHECK (admin_rating BETWEEN 1 AND 5),
  admin_notes      text,
  priority         int     NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 10),
  partner_priority int     NOT NULL DEFAULT 0 CHECK (partner_priority BETWEEN 0 AND 10),
  active_status    boolean NOT NULL DEFAULT true,
  is_active        boolean GENERATED ALWAYS AS (active_status) STORED,
  opening_hours    text    DEFAULT '07:00 - 22:00',
  avg_duration_minutes int DEFAULT 60,
  social_review_quote text,
  social_review_url   text,
  impression_count int     NOT NULL DEFAULT 0 CHECK (impression_count >= 0),
  click_count      int     NOT NULL DEFAULT 0 CHECK (click_count >= 0),
  booking_count    int     NOT NULL DEFAULT 0 CHECK (booking_count >= 0),
  i18n             jsonb   NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT partners_active_location_verified CHECK (
    NOT active_status OR (
      lat IS NOT NULL AND lng IS NOT NULL AND lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180
      AND (lat <> 0 OR lng <> 0)
      AND COALESCE(i18n->>'location_verified', 'false') = 'true' AND COALESCE(i18n->>'coordinate_source', '') = 'google_maps_pin'
    )
  )
);

COMMENT ON TABLE public.partners IS 'Danh ba doi tac du lich duoc admin quan ly va tich hop vao AI itinerary';
COMMENT ON COLUMN public.partners.active_status IS 'Trang thai bat/tat doi tac tren he thong';
COMMENT ON COLUMN public.partners.i18n IS 'Ho tro da ngon ngu (ten, mo ta) cho mo rong tuong lai';

-- ── 4.3 trips ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.trips (
  id                    uuid       PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               uuid       NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title                 text       NOT NULL,
  destination_city      text       NOT NULL,
  destination_province  text,
  destination_lat       double precision,
  destination_lng       double precision,
  start_date            date       NOT NULL,
  end_date              date       NOT NULL,
  budget_total          numeric    NOT NULL CHECK (budget_total >= 0),
  budget_currency       text       NOT NULL DEFAULT 'VND',
  budget_breakdown      jsonb      NOT NULL DEFAULT '{"transport": 0, "hotel": 0, "food": 0, "cafe": 0, "entertainment": 0}'::jsonb,
  traveler_count        int        NOT NULL DEFAULT 1 CHECK (traveler_count > 0),
  traveler_type         public.traveler_type NOT NULL DEFAULT 'solo',
  preferences           jsonb      NOT NULL DEFAULT '[]'::jsonb,
  health_conditions     text,
  special_requirements  text,
  status                public.trip_status NOT NULL DEFAULT 'draft',
  is_public             boolean    NOT NULL DEFAULT false,
  share_token           text       UNIQUE,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.trips IS 'Luu thong tin chuyen di goc do nguoi dung tao lap';

-- ── 4.4 itinerary_days ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.itinerary_days (
  id              uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id         uuid  NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  day_number      int   NOT NULL CHECK (day_number > 0),
  date            date  NOT NULL,
  weather_summary jsonb,
  notes           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (trip_id, day_number)
);

COMMENT ON TABLE public.itinerary_days IS 'Chi tiet tung ngay trong hanh trinh cua chuyen di';

-- ── 4.5 itinerary_items ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.itinerary_items (
  id              uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  day_id          uuid  NOT NULL REFERENCES public.itinerary_days(id) ON DELETE CASCADE,
  partner_id      uuid  REFERENCES public.partners(id) ON DELETE SET NULL,
  item_type       public.item_type NOT NULL,
  title           text  NOT NULL,
  description     text,
  start_time      time,
  end_time        time,
  location_name   text,
  location_lat    double precision,
  location_lng    double precision,
  google_place_id text,
  estimated_cost  numeric CHECK (estimated_cost IS NULL OR estimated_cost >= 0),
  booking_url     text,
  order_index     int   NOT NULL DEFAULT 0,
  status          public.item_status NOT NULL DEFAULT 'planned',
  i18n            jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.itinerary_items IS 'Hoat dong cu the (dia diem, gio giac, chi phi) trong tung ngay';

-- ── 4.6 disruption_events ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.disruption_events (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id            uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  day_id             uuid REFERENCES public.itinerary_days(id) ON DELETE SET NULL,
  disruption_type    public.disruption_type NOT NULL,
  description        text,
  detected_at        timestamptz NOT NULL DEFAULT now(),
  resolved           boolean NOT NULL DEFAULT false,
  resolved_at        timestamptz,
  resolution_summary text
);

COMMENT ON TABLE public.disruption_events IS 'Cac su co thoi tiet hoac lich trinh duoc he thong AI phat hien';

-- ── 4.7 itinerary_revisions ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.itinerary_revisions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id              uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  disruption_event_id  uuid REFERENCES public.disruption_events(id) ON DELETE SET NULL,
  revision_type        text NOT NULL DEFAULT 'ai_disruption',
  previous_snapshot    jsonb NOT NULL,
  new_snapshot         jsonb NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.itinerary_revisions IS 'Snapshot lich su thay doi lich trinh cho phep hoan tac (undo)';

-- ── 4.8 trip_chat_messages ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.trip_chat_messages (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id            uuid REFERENCES public.trips(id) ON DELETE CASCADE,
  user_id            uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role               public.chat_role NOT NULL,
  content            text NOT NULL,
  adapted_itinerary  jsonb,
  diff               text,
  previous_snapshot  jsonb,
  is_create_trip     boolean NOT NULL DEFAULT false,
  create_trip_params jsonb,
  metadata           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.trip_chat_messages IS 'Tin nhan hoi thoai chatbot AI ho tro de xuat lich trinh';

-- ── 4.9 payment_orders ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.payment_orders (
  id            text  PRIMARY KEY,
  user_id       uuid  NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  method        text  NOT NULL,
  plan          text  NOT NULL,
  amount        numeric NOT NULL CHECK (amount > 0),
  status        public.payment_status NOT NULL DEFAULT 'pending',
  order_code    text  NOT NULL,
  quota_granted int   NOT NULL DEFAULT 0,
  completed_at  timestamptz,
  cancelled_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.payment_orders IS 'Don hang thanh toan dich vu nang cap tai khoan';

-- ── 4.10 bookings ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bookings (
  id            text PRIMARY KEY,
  user_id       uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  trip_id       uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  token         text UNIQUE NOT NULL,
  guest_name    text NOT NULL,
  guest_email   text NOT NULL,
  guest_phone   text,
  guest_count   int NOT NULL DEFAULT 1 CHECK (guest_count > 0),
  items         jsonb NOT NULL DEFAULT '[]'::jsonb,
  total_cost    numeric NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
  status        public.booking_status NOT NULL DEFAULT 'pending',
  confirmed_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.bookings IS 'Don dat dich vu 1-click duoc tao tu wizard lich trinh';

-- ── 4.11 partner_analytics ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.partner_analytics (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id  uuid NOT NULL REFERENCES public.partners(id) ON DELETE CASCADE,
  event_type  public.partner_event_type NOT NULL,
  trip_id     uuid REFERENCES public.trips(id) ON DELETE SET NULL,
  user_id     uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.partner_analytics IS 'Nhat ky su kien phan tich hieu qua tiep thi cua doi tac';

-- ── 4.12 places_cache ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.places_cache (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  google_place_id text UNIQUE NOT NULL,
  name            text,
  category        text,
  lat             double precision NOT NULL,
  lng             double precision NOT NULL,
  rating          numeric,
  price_level     int,
  address         text,
  raw_data        jsonb,
  cached_at       timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT (now() + interval '30 days')
);

COMMENT ON TABLE public.places_cache IS 'Bo dem dia diem giup giam thieu truy van API ngoai';

-- ── 4.13 gemini_api_keys ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.gemini_api_keys (
  id            uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  key_value     text  UNIQUE NOT NULL,
  is_active     boolean NOT NULL DEFAULT true,
  status        public.api_key_status NOT NULL DEFAULT 'active',
  usage_count   int   NOT NULL DEFAULT 0 CHECK (usage_count >= 0),
  daily_usage   int   NOT NULL DEFAULT 0 CHECK (daily_usage >= 0),
  last_used_at  timestamptz,
  last_reset_at timestamptz DEFAULT now(),
  notes         text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.gemini_api_keys IS 'Be chua key AI Gemini voi co che cooldown va xoay vong tu dong';

-- ── 4.14 pricing_plans ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.pricing_plans (
  id                text PRIMARY KEY,
  amount            integer NOT NULL CHECK (amount > 0),
  price             integer,
  label             text NOT NULL,
  name              text,
  duration_days     integer NOT NULL DEFAULT 0 CHECK (duration_days >= 0),
  quota_total_grant integer NOT NULL DEFAULT 1,
  is_unlimited      boolean NOT NULL DEFAULT false,
  features          text[] NOT NULL DEFAULT '{}',
  description       text,
  sort_order        integer NOT NULL DEFAULT 0,
  is_active         boolean NOT NULL DEFAULT true
);

COMMENT ON TABLE public.pricing_plans IS 'Bang gia cac goi cuoc dich vu nang cap';

-- ── 4.15 trip_collaborators ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.trip_collaborators (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id    uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role       public.collaborator_role NOT NULL DEFAULT 'editor',
  invited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (trip_id, user_id)
);

COMMENT ON TABLE public.trip_collaborators IS 'Danh sach thanh vien cung tham gia len ke hoach chuyen di';

-- ── 4.16b trip_activity_log ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.trip_activity_log (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id      uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  user_id      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action_type  text NOT NULL,  -- 'drag_item','edit_item','add_item','delete_item','join_trip','leave_trip','save_schedule','apply_ai'
  item_title   text,           -- tên địa điểm/hoạt động bị tác động
  item_id      text,           -- ID của itinerary_item nếu có
  detail       jsonb,          -- chi tiết thêm: { from_time, to_time, day_number, ... }
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_activity_log_trip ON public.trip_activity_log(trip_id, created_at DESC);

-- Bảng expense log dùng chung cho cả nhóm
CREATE TABLE IF NOT EXISTS public.trip_expense_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id UUID NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  place_id TEXT,
  place_name TEXT NOT NULL DEFAULT 'Chi phí khác',
  category TEXT NOT NULL DEFAULT 'other',
  amount BIGINT NOT NULL DEFAULT 0,
  note TEXT DEFAULT '',
  day_number INTEGER DEFAULT 1,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_trip_expense_logs_trip_id ON public.trip_expense_logs(trip_id);

-- ── 4.16 place_reviews ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.place_reviews (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  trip_id           uuid REFERENCES public.trips(id) ON DELETE SET NULL,
  itinerary_item_id uuid REFERENCES public.itinerary_items(id) ON DELETE SET NULL,
  google_place_id   text,
  partner_id        uuid REFERENCES public.partners(id) ON DELETE SET NULL,
  rating            int NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment           text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.place_reviews IS 'Danh gia va phan hoi cua khach ve cac dia diem du lich';

-- ── 4.17 pricing_plan_history ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.pricing_plan_history (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id       text NOT NULL REFERENCES public.pricing_plans(id) ON DELETE CASCADE,
  old_amount    integer,
  new_amount    integer NOT NULL,
  changed_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.pricing_plan_history IS 'Nhat ky lich su bien dong gia cac goi cuoc theo thoi gian';

-- ── 4.18 payment_webhook_logs ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.payment_webhook_logs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider         public.payment_provider NOT NULL,
  order_code       text,
  order_id         text REFERENCES public.payment_orders(id) ON DELETE SET NULL,
  raw_payload      jsonb NOT NULL,
  signature        text,
  is_verified      boolean NOT NULL DEFAULT false,
  processed_status text NOT NULL DEFAULT 'pending',
  error_message    text,
  ip_address       text,
  created_at       timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.payment_webhook_logs IS 'Nhat ky webhook thanh toan tu PayOS va MoMo phuc vu doi soat va audit';

-- ── 4.19 trip_cart_items ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.trip_cart_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id         uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  partner_id      uuid REFERENCES public.partners(id) ON DELETE CASCADE,
  custom_cost     numeric NOT NULL DEFAULT 0 CHECK (custom_cost >= 0),
  pricing_option  text NOT NULL DEFAULT 'auto',
  notes           text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.trip_cart_items IS 'Gio chuyen di luu tru cac dia diem da chon truoc khi AI xep lich';

-- ── 4.20 trip_tickets ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.trip_tickets (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id          uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  transport_type   text NOT NULL DEFAULT 'flight',
  booking_code     text,
  seat_number      text,
  departure_time   timestamptz,
  arrival_time     timestamptz,
  departure_place  text,
  arrival_place    text,
  ticket_cost      numeric NOT NULL DEFAULT 0 CHECK (ticket_cost >= 0),
  ticket_image_url text,
  metadata         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.trip_tickets IS 'Thong tin ve di chuyen boc tach bang AI Vision tu anh chup hoac PDF';

-- ── 4.21 place_suggestions ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.place_suggestions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  name            text NOT NULL,
  category        text NOT NULL,
  city            text NOT NULL,
  address         text NOT NULL,
  estimated_cost  numeric DEFAULT 0 CHECK (estimated_cost >= 0),
  opening_hours   text,
  user_review     text,
  image_url       text,
  status          text NOT NULL DEFAULT 'pending',
  admin_notes     text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.place_suggestions IS 'Dia diem do nguoi dung dong gop (UGC) cho admin phe duyet';

-- ---------------------------------------------------------------------------
-- 5. INCREMENTAL SCHEMA SYNC (Dam bao cot moi ton tai tren DB cu ma khong loi)
-- ---------------------------------------------------------------------------
ALTER TABLE public.partners
  ADD COLUMN IF NOT EXISTS opening_hours text DEFAULT '07:00 - 22:00',
  ADD COLUMN IF NOT EXISTS avg_duration_minutes int DEFAULT 60,
  ADD COLUMN IF NOT EXISTS social_review_quote text,
  ADD COLUMN IF NOT EXISTS social_review_url text;

ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS budget_breakdown jsonb DEFAULT '{"transport": 0, "hotel": 0, "food": 0, "cafe": 0, "entertainment": 0}'::jsonb;
ALTER TABLE public.pricing_plans 
  ADD COLUMN IF NOT EXISTS amount integer,
  ADD COLUMN IF NOT EXISTS label text,
  ADD COLUMN IF NOT EXISTS price integer,
  ADD COLUMN IF NOT EXISTS name text,
  ADD COLUMN IF NOT EXISTS duration_days integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS quota_total_grant integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS is_unlimited boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS features text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

ALTER TABLE public.itinerary_items 
  ADD COLUMN IF NOT EXISTS partner_id uuid REFERENCES public.partners(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- 6. SECURITY & RLS HELPER FUNCTIONS
-- (Tat ca cac bang public.trips, public.trip_collaborators da ton tai hop le)
-- ---------------------------------------------------------------------------

-- Kiem tra xem user hien tai co claim user_role = 'admin' tu Supabase JWT hay khong
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT COALESCE(
    (auth.jwt() ->> 'user_role')::text = 'admin',
    false
  );
$$;

-- Kiem tra xem user co quyen edit trip (chu so huu, collaborator editor, hoac admin)
CREATE OR REPLACE FUNCTION public.can_edit_trip(check_trip_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.trips t WHERE t.id = check_trip_id AND t.user_id = auth.uid()
  )
  OR EXISTS (
    SELECT 1 FROM public.trip_collaborators c 
    WHERE c.trip_id = check_trip_id AND c.user_id = auth.uid() AND c.role = 'editor'
  )
  OR public.is_admin();
$$;

-- Kiem tra quyen xem trip (chu so huu, collaborator, admin, hoac trip che do cong khai)
CREATE OR REPLACE FUNCTION public.can_view_trip(check_trip_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.trips t WHERE t.id = check_trip_id AND (t.user_id = auth.uid() OR t.is_public = true)
  )
  OR EXISTS (
    SELECT 1 FROM public.trip_collaborators c WHERE c.trip_id = check_trip_id AND c.user_id = auth.uid()
  )
  OR public.is_admin();
$$;

-- ---------------------------------------------------------------------------
-- 7. ROW LEVEL SECURITY (RLS) POLICIES
-- (Tat ca cac bang va helper functions da san sang)
-- ---------------------------------------------------------------------------

-- 7.1 profiles
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "profiles_select" ON public.profiles;
CREATE POLICY "profiles_select"     ON public.profiles FOR SELECT USING (auth.uid() = id OR public.is_admin());
DROP POLICY IF EXISTS "profiles_insert_own" ON public.profiles;
CREATE POLICY "profiles_insert_own" ON public.profiles FOR INSERT WITH CHECK (auth.uid() = id);
DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own" ON public.profiles FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);
DROP POLICY IF EXISTS "profiles_admin_all" ON public.profiles;
CREATE POLICY "profiles_admin_all"  ON public.profiles FOR ALL    USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 7.2 partners
ALTER TABLE public.partners ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "partners_public_select" ON public.partners;
DROP POLICY IF EXISTS "partners_pro_select" ON public.partners;
CREATE POLICY "partners_pro_select" ON public.partners FOR SELECT TO authenticated USING (
  public.is_admin() OR (active_status = true AND EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = auth.uid()
      AND (p.pro_credits > 0 OR (p.monthly_credits > 0 AND p.premium_until > now()))
  ))
);
DROP POLICY IF EXISTS "partners_admin_all" ON public.partners;
CREATE POLICY "partners_admin_all"     ON public.partners FOR ALL    USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 7.3 trips
ALTER TABLE public.trips ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "trips_select" ON public.trips;
CREATE POLICY "trips_select" ON public.trips FOR SELECT USING (public.can_view_trip(id));
DROP POLICY IF EXISTS "trips_insert" ON public.trips;
CREATE POLICY "trips_insert" ON public.trips FOR INSERT WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "trips_update" ON public.trips;
CREATE POLICY "trips_update" ON public.trips FOR UPDATE USING (public.can_edit_trip(id)) WITH CHECK (public.can_edit_trip(id));
DROP POLICY IF EXISTS "trips_delete" ON public.trips;
CREATE POLICY "trips_delete" ON public.trips FOR DELETE USING (auth.uid() = user_id OR public.is_admin());

-- 7.4 itinerary_days
ALTER TABLE public.itinerary_days ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "days_select" ON public.itinerary_days;
CREATE POLICY "days_select" ON public.itinerary_days FOR SELECT USING (public.can_view_trip(trip_id));
DROP POLICY IF EXISTS "days_modify" ON public.itinerary_days;
CREATE POLICY "days_modify" ON public.itinerary_days FOR ALL    USING (public.can_edit_trip(trip_id)) WITH CHECK (public.can_edit_trip(trip_id));

-- 7.5 itinerary_items
ALTER TABLE public.itinerary_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "items_select" ON public.itinerary_items;
CREATE POLICY "items_select" ON public.itinerary_items
  FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.itinerary_days d WHERE d.id = day_id AND public.can_view_trip(d.trip_id)));
DROP POLICY IF EXISTS "items_modify" ON public.itinerary_items;
CREATE POLICY "items_modify" ON public.itinerary_items
  FOR ALL
  USING (EXISTS (SELECT 1 FROM public.itinerary_days d WHERE d.id = day_id AND public.can_edit_trip(d.trip_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.itinerary_days d WHERE d.id = day_id AND public.can_edit_trip(d.trip_id)));

-- 7.6 disruption_events
ALTER TABLE public.disruption_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "disruptions_select" ON public.disruption_events;
CREATE POLICY "disruptions_select" ON public.disruption_events FOR SELECT USING (public.can_view_trip(trip_id));
DROP POLICY IF EXISTS "disruptions_modify" ON public.disruption_events;
CREATE POLICY "disruptions_modify" ON public.disruption_events FOR ALL    USING (public.can_edit_trip(trip_id)) WITH CHECK (public.can_edit_trip(trip_id));

-- 7.7 itinerary_revisions
ALTER TABLE public.itinerary_revisions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "revisions_select" ON public.itinerary_revisions;
CREATE POLICY "revisions_select" ON public.itinerary_revisions FOR SELECT USING (public.can_view_trip(trip_id));
DROP POLICY IF EXISTS "revisions_modify" ON public.itinerary_revisions;
CREATE POLICY "revisions_modify" ON public.itinerary_revisions FOR ALL    USING (public.can_edit_trip(trip_id)) WITH CHECK (public.can_edit_trip(trip_id));

-- 7.8 trip_chat_messages
ALTER TABLE public.trip_chat_messages ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "chat_owner_all" ON public.trip_chat_messages;
CREATE POLICY "chat_owner_all" ON public.trip_chat_messages FOR ALL USING (auth.uid() = user_id OR public.is_admin()) WITH CHECK (auth.uid() = user_id OR public.is_admin());

-- 7.9 payment_orders
ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "payments_owner_all" ON public.payment_orders;
CREATE POLICY "payments_owner_all" ON public.payment_orders FOR ALL USING (auth.uid() = user_id OR public.is_admin()) WITH CHECK (auth.uid() = user_id OR public.is_admin());

-- 7.10 bookings
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bookings_select" ON public.bookings;
CREATE POLICY "bookings_select" ON public.bookings FOR SELECT USING (auth.uid() = user_id OR public.is_admin());
DROP POLICY IF EXISTS "bookings_insert" ON public.bookings;
CREATE POLICY "bookings_insert" ON public.bookings FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "bookings_update" ON public.bookings;
CREATE POLICY "bookings_update" ON public.bookings FOR UPDATE USING (auth.uid() = user_id OR public.is_admin());

-- 7.11 partner_analytics
ALTER TABLE public.partner_analytics ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "analytics_user_insert" ON public.partner_analytics;
CREATE POLICY "analytics_user_insert" ON public.partner_analytics FOR INSERT WITH CHECK (auth.uid() = user_id OR user_id IS NULL);
DROP POLICY IF EXISTS "analytics_admin_all" ON public.partner_analytics;
CREATE POLICY "analytics_admin_all"   ON public.partner_analytics FOR ALL    USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 7.12 places_cache
ALTER TABLE public.places_cache ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "places_auth_select" ON public.places_cache;
CREATE POLICY "places_auth_select" ON public.places_cache FOR SELECT USING (true);
DROP POLICY IF EXISTS "places_admin_all" ON public.places_cache;
CREATE POLICY "places_admin_all"   ON public.places_cache FOR ALL    USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 7.13 gemini_api_keys
ALTER TABLE public.gemini_api_keys ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "api_keys_admin_all" ON public.gemini_api_keys;
CREATE POLICY "api_keys_admin_all" ON public.gemini_api_keys FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 7.14 pricing_plans
ALTER TABLE public.pricing_plans ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "pricing_plans_select" ON public.pricing_plans;
CREATE POLICY "pricing_plans_select"    ON public.pricing_plans FOR SELECT USING (true);
DROP POLICY IF EXISTS "pricing_plans_admin_all" ON public.pricing_plans;
CREATE POLICY "pricing_plans_admin_all" ON public.pricing_plans FOR ALL    USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 7.15 trip_collaborators
ALTER TABLE public.trip_collaborators ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "collaborators_select" ON public.trip_collaborators;
CREATE POLICY "collaborators_select" ON public.trip_collaborators FOR SELECT USING (public.can_view_trip(trip_id));
DROP POLICY IF EXISTS "collaborators_manage" ON public.trip_collaborators;
CREATE POLICY "collaborators_manage" ON public.trip_collaborators FOR ALL    USING (EXISTS (SELECT 1 FROM public.trips t WHERE t.id = trip_id AND t.user_id = auth.uid()) OR public.is_admin());

-- 7.16 place_reviews
ALTER TABLE public.place_reviews ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "reviews_select" ON public.place_reviews;
CREATE POLICY "reviews_select" ON public.place_reviews FOR SELECT USING (true);
DROP POLICY IF EXISTS "reviews_insert" ON public.place_reviews;
CREATE POLICY "reviews_insert" ON public.place_reviews FOR INSERT WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "reviews_update" ON public.place_reviews;
CREATE POLICY "reviews_update" ON public.place_reviews FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "reviews_delete" ON public.place_reviews;
CREATE POLICY "reviews_delete" ON public.place_reviews FOR DELETE USING (auth.uid() = user_id OR public.is_admin());

-- 7.17 pricing_plan_history
ALTER TABLE public.pricing_plan_history ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "plan_history_select" ON public.pricing_plan_history;
CREATE POLICY "plan_history_select" ON public.pricing_plan_history FOR SELECT USING (public.is_admin());
DROP POLICY IF EXISTS "plan_history_modify" ON public.pricing_plan_history;
CREATE POLICY "plan_history_modify" ON public.pricing_plan_history FOR ALL    USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 7.18 payment_webhook_logs
ALTER TABLE public.payment_webhook_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "webhook_logs_admin_all" ON public.payment_webhook_logs;
CREATE POLICY "webhook_logs_admin_all" ON public.payment_webhook_logs FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 7.19 trip_cart_items
ALTER TABLE public.trip_cart_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cart_items_manage" ON public.trip_cart_items;
CREATE POLICY "cart_items_manage" ON public.trip_cart_items FOR ALL USING (public.can_edit_trip(trip_id)) WITH CHECK (public.can_edit_trip(trip_id));
DROP POLICY IF EXISTS "cart_items_select" ON public.trip_cart_items;
CREATE POLICY "cart_items_select" ON public.trip_cart_items FOR SELECT USING (public.can_view_trip(trip_id));

-- 7.20 trip_tickets
ALTER TABLE public.trip_tickets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tickets_manage" ON public.trip_tickets;
CREATE POLICY "tickets_manage" ON public.trip_tickets FOR ALL USING (public.can_edit_trip(trip_id)) WITH CHECK (public.can_edit_trip(trip_id));
DROP POLICY IF EXISTS "tickets_select" ON public.trip_tickets;
CREATE POLICY "tickets_select" ON public.trip_tickets FOR SELECT USING (public.can_view_trip(trip_id));

-- 7.21 place_suggestions
ALTER TABLE public.place_suggestions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "suggestions_insert" ON public.place_suggestions;
CREATE POLICY "suggestions_insert" ON public.place_suggestions FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "suggestions_select" ON public.place_suggestions;
CREATE POLICY "suggestions_select" ON public.place_suggestions FOR SELECT USING (true);
DROP POLICY IF EXISTS "suggestions_admin_all" ON public.place_suggestions;
CREATE POLICY "suggestions_admin_all" ON public.place_suggestions FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Nhật ký hoạt động và chi tiêu của chuyến đi
ALTER TABLE public.trip_activity_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "activity_log_select" ON public.trip_activity_log;
CREATE POLICY "activity_log_select" ON public.trip_activity_log
  FOR SELECT USING (public.can_view_trip(trip_id));
DROP POLICY IF EXISTS "activity_log_insert" ON public.trip_activity_log;
CREATE POLICY "activity_log_insert" ON public.trip_activity_log
  FOR INSERT WITH CHECK (public.can_view_trip(trip_id) AND auth.uid() = user_id);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_publication WHERE pubname = 'supabase_realtime' AND NOT puballtables)
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'trip_activity_log'
    ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.trip_activity_log;
  END IF;
END;
$$;

ALTER TABLE public.trip_expense_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "trip_expense_logs_access" ON public.trip_expense_logs;
CREATE POLICY "trip_expense_logs_access" ON public.trip_expense_logs
  FOR ALL USING (
    trip_id IN (
      SELECT id FROM public.trips WHERE user_id = auth.uid()
      UNION
      SELECT trip_id FROM public.trip_collaborators WHERE user_id = auth.uid()
    )
  );

-- ---------------------------------------------------------------------------
-- 8. TRIGGERS & SECURITY FUNCTIONS
-- ---------------------------------------------------------------------------

-- 8.1 CHONG LEO QUYEN: Ngan chan nguoi dung tu sua role/is_premium/quota
CREATE OR REPLACE FUNCTION public.protect_profile_privilege_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  IF (auth.jwt() ->> 'role') = 'service_role'
     OR auth.role() = 'service_role'
     OR current_user IN ('postgres', 'service_role', 'supabase_admin')
     OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Tu choi: Nguoi dung khong co quyen thay doi vai tro (role)!';
  END IF;

  IF NEW.is_premium IS DISTINCT FROM OLD.is_premium THEN
    RAISE EXCEPTION 'Tu choi: Nguoi dung khong co quyen thay doi trang thai premium!';
  END IF;

  IF NEW.premium_until IS DISTINCT FROM OLD.premium_until THEN
    RAISE EXCEPTION 'Tu choi: Nguoi dung khong co quyen thay doi thoi han premium (premium_until)!';
  END IF;

  IF NEW.pro_credits IS DISTINCT FROM OLD.pro_credits THEN
    RAISE EXCEPTION 'Tu choi: Nguoi dung khong co quyen thay doi so luot Pro (pro_credits)!';
  END IF;

  IF NEW.monthly_credits IS DISTINCT FROM OLD.monthly_credits THEN
    RAISE EXCEPTION 'Tu choi: Nguoi dung khong co quyen thay doi so luot thang (monthly_credits)!';
  END IF;

  IF NEW.quota_total IS DISTINCT FROM OLD.quota_total THEN
    RAISE EXCEPTION 'Tu choi: Nguoi dung khong co quyen thay doi tong han muc (quota_total)!';
  END IF;

  IF NEW.quota_used < OLD.quota_used THEN
    RAISE EXCEPTION 'Tu choi: Khong the giam so luot da su dung (quota_used)!';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_privileges ON public.profiles;
CREATE TRIGGER trg_protect_profile_privileges BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_privilege_fields();

-- 8.2 Tu dong tao ho so khi nguoi dung dang ky tai khoan moi
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, avatar_url, email)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'full_name', ''),
    NEW.raw_user_meta_data->>'avatar_url',
    NEW.email
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    full_name = CASE WHEN profiles.full_name = '' THEN EXCLUDED.full_name ELSE profiles.full_name END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- 8.3 Tu dong cap nhat updated_at
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_trips_updated_at ON public.trips;
CREATE TRIGGER trg_trips_updated_at BEFORE UPDATE ON public.trips    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
DROP TRIGGER IF EXISTS trg_partners_updated_at ON public.partners;
CREATE TRIGGER trg_partners_updated_at BEFORE UPDATE ON public.partners FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
DROP TRIGGER IF EXISTS trg_reviews_updated_at ON public.place_reviews;
CREATE TRIGGER trg_reviews_updated_at BEFORE UPDATE ON public.place_reviews FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 8.4 Tu dong tang chi so thong ke cua doi tac (impressions / clicks / bookings)
CREATE OR REPLACE FUNCTION public.handle_partner_analytics_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  IF NEW.event_type = 'impression' THEN
    UPDATE public.partners SET impression_count = impression_count + 1 WHERE id = NEW.partner_id;
  ELSIF NEW.event_type = 'click' THEN
    UPDATE public.partners SET click_count = click_count + 1 WHERE id = NEW.partner_id;
  ELSIF NEW.event_type = 'booking' THEN
    UPDATE public.partners SET booking_count = booking_count + 1 WHERE id = NEW.partner_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_analytics_insert ON public.partner_analytics;
CREATE TRIGGER trg_analytics_insert AFTER INSERT ON public.partner_analytics
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_partner_analytics_insert();

-- 8.5 Tu dong tao share_token an toan khi bat is_public
CREATE OR REPLACE FUNCTION public.handle_trip_share_token()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.is_public = true AND (OLD.is_public = false OR OLD.share_token IS NULL) THEN
    NEW.share_token = encode(gen_random_bytes(16), 'hex');
  ELSIF NEW.is_public = false THEN
    NEW.share_token = NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_trip_share_toggle ON public.trips;
CREATE TRIGGER trg_trip_share_toggle BEFORE UPDATE ON public.trips
  FOR EACH ROW
  WHEN (NEW.is_public IS DISTINCT FROM OLD.is_public)
  EXECUTE FUNCTION public.handle_trip_share_token();

-- 8.6 Tu dong luu lich su thay doi gia goi cuoc
CREATE OR REPLACE FUNCTION public.log_pricing_plan_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  IF OLD.amount IS DISTINCT FROM NEW.amount THEN
    INSERT INTO public.pricing_plan_history (plan_id, old_amount, new_amount, changed_by)
    VALUES (NEW.id, OLD.amount, NEW.amount, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pricing_plan_audit ON public.pricing_plans;
CREATE TRIGGER trg_pricing_plan_audit AFTER UPDATE ON public.pricing_plans
  FOR EACH ROW
  EXECUTE FUNCTION public.log_pricing_plan_history();

-- 8.7 Tu dong don dep cache dia diem het han (qua 30 ngay)
CREATE OR REPLACE FUNCTION public.cleanup_expired_places_cache()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  deleted_count integer;
BEGIN
  DELETE FROM public.places_cache
  WHERE expires_at < now();
  
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

COMMENT ON FUNCTION public.cleanup_expired_places_cache IS 'Ham tu dong don dep cac dia diem OpenStreetMap da het han luu tru';

-- ---------------------------------------------------------------------------
-- 9. HIGH-PERFORMANCE INDEXES
-- ---------------------------------------------------------------------------
-- Profiles
CREATE INDEX IF NOT EXISTS idx_profiles_role            ON public.profiles(role);
CREATE INDEX IF NOT EXISTS idx_profiles_email           ON public.profiles(email);
CREATE INDEX IF NOT EXISTS idx_profiles_quota           ON public.profiles(quota_used, quota_total);

-- Trips
CREATE INDEX IF NOT EXISTS idx_trips_user_id           ON public.trips(user_id);
CREATE INDEX IF NOT EXISTS idx_trips_status            ON public.trips(status);
CREATE INDEX IF NOT EXISTS idx_trips_destination       ON public.trips(destination_city);
CREATE INDEX IF NOT EXISTS idx_trips_created_at        ON public.trips(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_trips_share_token       ON public.trips(share_token) WHERE share_token IS NOT NULL;

-- Itinerary Days & Items
CREATE INDEX IF NOT EXISTS idx_days_trip_day           ON public.itinerary_days(trip_id, day_number);
CREATE INDEX IF NOT EXISTS idx_items_day_order         ON public.itinerary_items(day_id, order_index);
CREATE INDEX IF NOT EXISTS idx_items_partner_id        ON public.itinerary_items(partner_id) WHERE partner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_items_google_place_id   ON public.itinerary_items(google_place_id) WHERE google_place_id IS NOT NULL;

-- Disruptions & Revisions
CREATE INDEX IF NOT EXISTS idx_disruptions_trip_id     ON public.disruption_events(trip_id);
CREATE INDEX IF NOT EXISTS idx_revisions_trip_created  ON public.itinerary_revisions(trip_id, created_at DESC);

-- Chat Messages
CREATE INDEX IF NOT EXISTS idx_chat_trip_created       ON public.trip_chat_messages(trip_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_chat_user_general       ON public.trip_chat_messages(user_id, created_at ASC) WHERE trip_id IS NULL;

-- Partners & Geo Search
CREATE INDEX IF NOT EXISTS idx_partners_city_cat       ON public.partners(city, category);
CREATE INDEX IF NOT EXISTS idx_partners_active_prio    ON public.partners(active_status, priority DESC);
CREATE INDEX IF NOT EXISTS idx_analytics_partner_event ON public.partner_analytics(partner_id, event_type);

-- Places Cache (Bounding box search index + GIN Trigram index)
CREATE INDEX IF NOT EXISTS idx_places_cache_geo        ON public.places_cache(lat, lng);
CREATE INDEX IF NOT EXISTS idx_places_cache_cat_geo    ON public.places_cache(category, lat, lng);
CREATE INDEX IF NOT EXISTS idx_places_cache_name       ON public.places_cache USING gin (name gin_trgm_ops);

-- Payments & Bookings
CREATE INDEX IF NOT EXISTS idx_payments_user_status    ON public.payment_orders(user_id, status);
CREATE INDEX IF NOT EXISTS idx_payments_order_code     ON public.payment_orders(order_code);
CREATE INDEX IF NOT EXISTS idx_payments_created_at     ON public.payment_orders(created_at);
CREATE INDEX IF NOT EXISTS idx_bookings_user_id        ON public.bookings(user_id);

-- Cart, Tickets & Suggestions
CREATE INDEX IF NOT EXISTS idx_cart_trip_id            ON public.trip_cart_items(trip_id);
CREATE INDEX IF NOT EXISTS idx_tickets_trip_id         ON public.trip_tickets(trip_id);
CREATE INDEX IF NOT EXISTS idx_suggestions_status      ON public.place_suggestions(status);
CREATE INDEX IF NOT EXISTS idx_bookings_trip_id        ON public.bookings(trip_id);
CREATE INDEX IF NOT EXISTS idx_bookings_token          ON public.bookings(token);
CREATE INDEX IF NOT EXISTS idx_bookings_status         ON public.bookings(status);

-- Key Manager
CREATE INDEX IF NOT EXISTS idx_gemini_keys_rotation    ON public.gemini_api_keys(is_active, status, last_used_at ASC NULLS FIRST);

-- Collaborators & Reviews
CREATE INDEX IF NOT EXISTS idx_collaborators_lookup    ON public.trip_collaborators(trip_id, user_id);
CREATE INDEX IF NOT EXISTS idx_place_reviews_place     ON public.place_reviews(google_place_id);
CREATE INDEX IF NOT EXISTS idx_place_reviews_partner   ON public.place_reviews(partner_id);

-- ---------------------------------------------------------------------------
-- 10. SUPABASE AUTH CUSTOM CLAIMS HOOK
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.custom_access_token_hook(event jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  claims        jsonb;
  user_role_val text;
BEGIN
  SELECT role::text INTO user_role_val FROM public.profiles WHERE id = (event->>'user_id')::uuid;
  claims := event->'claims';
  claims := jsonb_set(claims, '{user_role}', to_jsonb(COALESCE(user_role_val, 'user')));
  RETURN jsonb_set(event, '{claims}', claims);
END;
$$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    GRANT USAGE ON SCHEMA public TO supabase_auth_admin;
    GRANT EXECUTE ON FUNCTION public.custom_access_token_hook TO supabase_auth_admin;
    REVOKE EXECUTE ON FUNCTION public.custom_access_token_hook FROM authenticated, anon, public;
    GRANT SELECT ON public.profiles TO supabase_auth_admin;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 11. ADMIN DASHBOARD VIEWS
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.admin_users_view AS
SELECT
  u.id,
  u.email,
  u.created_at       AS registered_at,
  u.last_sign_in_at,
  p.full_name,
  p.avatar_url,
  p.role,
  p.is_premium,
  p.premium_until,
  p.quota_total,
  p.quota_used,
  (p.quota_total - p.quota_used) AS quota_remaining,
  (SELECT COUNT(*) FROM public.trips t WHERE t.user_id = u.id) AS trip_count
FROM auth.users u
LEFT JOIN public.profiles p ON p.id = u.id;

CREATE OR REPLACE VIEW public.admin_stats_view AS
SELECT
  (SELECT COUNT(*) FROM auth.users)                                                     AS total_users,
  (SELECT COUNT(*) FROM public.profiles WHERE role = 'admin')                           AS total_admins,
  (SELECT COUNT(*) FROM public.profiles WHERE is_premium = true)                        AS premium_users,
  (SELECT COUNT(*) FROM public.trips)                                                   AS total_trips,
  (SELECT COUNT(*) FROM public.disruption_events WHERE resolved = false)                AS open_disruptions,
  (SELECT COUNT(*) FROM public.gemini_api_keys WHERE is_active = true)                  AS active_api_keys,
  (SELECT COUNT(*) FROM public.partners WHERE active_status = true)                     AS active_partners,
  (SELECT COALESCE(SUM(amount), 0) FROM public.payment_orders WHERE status = 'completed') AS total_revenue;

-- ---------------------------------------------------------------------------
-- 12. ATOMIC PRO CREDITS MANAGEMENT FUNCTIONS
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.consume_pro_credit(p_user_id uuid)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pro_credits int;
  v_monthly_credits int;
  v_premium_until timestamptz;
  v_remaining int;
BEGIN
  SELECT pro_credits, monthly_credits, premium_until
  INTO v_pro_credits, v_monthly_credits, v_premium_until
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'USER_NOT_FOUND';
  END IF;

  IF v_premium_until IS NOT NULL AND v_premium_until > now() AND v_monthly_credits > 0 THEN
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

  v_remaining := v_pro_credits + (CASE WHEN v_premium_until IS NOT NULL AND v_premium_until > now() THEN v_monthly_credits ELSE 0 END);

  IF v_remaining <= 0 THEN
    UPDATE public.profiles
    SET is_premium = false
    WHERE id = p_user_id AND role <> 'admin';
  END IF;

  RETURN v_remaining;
END;
$$;

CREATE OR REPLACE FUNCTION public.grant_plan_credits(
  p_user_id uuid,
  p_credits int,
  p_duration_days int
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pro_credits int;
  v_monthly_credits int;
  v_premium_until timestamptz;
  v_new_pro_credits int;
  v_new_monthly_credits int;
  v_new_premium_until timestamptz;
BEGIN
  IF p_credits <= 0 THEN
    RETURN;
  END IF;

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

  IF p_duration_days <= 0 THEN
    v_new_pro_credits := v_pro_credits + p_credits;
    v_new_monthly_credits := CASE WHEN v_premium_until IS NOT NULL AND v_premium_until > now() THEN v_monthly_credits ELSE 0 END;
    v_new_premium_until := CASE WHEN v_premium_until IS NOT NULL AND v_premium_until > now() THEN v_premium_until ELSE NULL END;
  ELSE
    v_new_pro_credits := v_pro_credits;
    IF v_premium_until IS NOT NULL AND v_premium_until > now() THEN
      v_new_monthly_credits := v_monthly_credits + p_credits;
      v_new_premium_until := v_premium_until + (p_duration_days || ' days')::interval;
    ELSE
      v_new_monthly_credits := p_credits;
      v_new_premium_until := now() + (p_duration_days || ' days')::interval;
    END IF;
  END IF;

  UPDATE public.profiles
  SET 
    pro_credits = v_new_pro_credits,
    monthly_credits = v_new_monthly_credits,
    premium_until = v_new_premium_until,
    is_premium = true,
    updated_at = now()
  WHERE id = p_user_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.consume_pro_credit(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_pro_credit(uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.grant_plan_credits(uuid, int, int) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_plan_credits(uuid, int, int) TO service_role;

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
  IF v_premium_until IS NOT NULL AND v_premium_until > now() AND v_monthly_credits > 0 THEN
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

CREATE OR REPLACE FUNCTION public.refund_pro_credit(
  p_user_id uuid,
  p_to_monthly boolean DEFAULT false
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pro_credits int;
  v_monthly_credits int;
  v_premium_until timestamptz;
  v_remaining int;
BEGIN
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

  IF p_to_monthly AND v_premium_until IS NOT NULL AND v_premium_until > now() THEN
    v_monthly_credits := v_monthly_credits + 1;
    UPDATE public.profiles
    SET monthly_credits = v_monthly_credits,
        is_premium = true,
        updated_at = now()
    WHERE id = p_user_id;
  ELSE
    v_pro_credits := v_pro_credits + 1;
    UPDATE public.profiles
    SET pro_credits = v_pro_credits,
        is_premium = true,
        updated_at = now()
    WHERE id = p_user_id;
  END IF;

  v_remaining := v_pro_credits + (CASE WHEN v_premium_until IS NOT NULL AND v_premium_until > now() THEN v_monthly_credits ELSE 0 END);
  RETURN v_remaining;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.upgrade_trip_to_pro(uuid, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upgrade_trip_to_pro(uuid, uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.refund_pro_credit(uuid, boolean) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_pro_credit(uuid, boolean) TO service_role;

-- ---------------------------------------------------------------------------
-- 13. SEED DATA (Bang gia mac dinh & Han muc tap trung)
-- ---------------------------------------------------------------------------
INSERT INTO public.pricing_plans (
  id, amount, price, label, name, duration_days, quota_total_grant, is_unlimited, features, is_active, description, sort_order
) VALUES
  ('single_trip', 19000, 19000, 'Gói Chuyến Đơn', 'Gói Chuyến Đơn', 0, 1, false,
   ARRAY['1 lượt nâng cấp hoặc tạo mới chuyến đi Pro', 'Lượt dùng vĩnh viễn không hết hạn', 'Đầy đủ tính năng AI Pro & Live Map Pro'],
   true, '1 lượt nâng cấp hoặc tạo mới chuyến đi Pro (không thời hạn)', 1),
  ('monthly',     49000, 49000, 'Gói 1 Tháng',    'Gói 1 Tháng',    30, 10, false,
   ARRAY['10 lượt sử dụng trong 30 ngày', 'Cộng dồn lượt và ngày khi gia hạn', 'Đầy đủ tính năng AI Pro & Live Map Pro'],
   true, '10 lượt sử dụng trong 30 ngày (hết tháng hết hạn)', 2)
ON CONFLICT (id) DO UPDATE SET
  duration_days = EXCLUDED.duration_days,
  quota_total_grant = EXCLUDED.quota_total_grant,
  is_active = true,
  sort_order = EXCLUDED.sort_order;

/*
-- =============================================================================
-- TRUY VẤN TIỆN ÍCH KIỂM TRA & BÙ ĐƠN THANH TOÁN BỊ KẸT (AUDIT & REMEDIATION)
-- =============================================================================

-- 1. KIỂM TRA: Tìm các đơn hàng đã thanh toán thành công nhưng chưa kích hoạt Premium
SELECT 
  o.id AS order_id,
  o.order_code,
  o.user_id,
  p.full_name,
  o.amount,
  o.plan,
  o.status AS order_status,
  o.created_at AS order_created_at,
  p.is_premium AS current_is_premium,
  p.premium_until,
  p.quota_total
FROM public.payment_orders o
JOIN public.profiles p ON o.user_id = p.id
WHERE o.status = 'completed'
  AND (p.is_premium = false OR p.premium_until IS NULL OR p.premium_until < now())
ORDER BY o.created_at DESC;

-- 2. BÙ TỰ ĐỘNG: Kích hoạt Premium 30 ngày & hạn mức 9999 cho các tài khoản bị kẹt trên
UPDATE public.profiles p
SET 
  is_premium = true,
  premium_until = now() + interval '30 days',
  quota_total = GREATEST(p.quota_total, 9999),
  updated_at = now()
FROM public.payment_orders o
WHERE p.id = o.user_id
  AND o.status = 'completed'
  AND (p.is_premium = false OR p.premium_until IS NULL OR p.premium_until < now());
*/

-- Three independent wallets and atomic trip refunds.
-- Non-destructive wallet operations on the existing profiles/trips tables.
-- NULL preserves existing orders whose original duration was not recorded.
ALTER TABLE public.payment_orders ADD COLUMN IF NOT EXISTS duration_days_granted integer CHECK (duration_days_granted >= 0);
CREATE OR REPLACE FUNCTION public.admin_update_wallets(p_user_id uuid, p_expected jsonb, p_values jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.profiles;
BEGIN
  SELECT * INTO p FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  IF p.role = 'admin' THEN RAISE EXCEPTION 'ADMIN_WALLET_PROTECTED'; END IF;
  IF p.quota_total IS DISTINCT FROM (p_expected->>'quota_total')::int
    OR p.quota_used IS DISTINCT FROM (p_expected->>'quota_used')::int
    OR p.pro_credits IS DISTINCT FROM (p_expected->>'pro_credits')::int
    OR p.monthly_credits IS DISTINCT FROM (p_expected->>'monthly_credits')::int
    OR p.premium_until IS DISTINCT FROM (p_expected->>'premium_until')::timestamptz THEN
    RAISE EXCEPTION 'WALLET_CONFLICT';
  END IF;
  UPDATE public.profiles SET quota_total = (p_values->>'quota_total')::int,
    pro_credits = (p_values->>'pro_credits')::int, monthly_credits = (p_values->>'monthly_credits')::int,
    premium_until = (p_values->>'premium_until')::timestamptz,
    is_premium = (p_values->>'is_premium')::boolean, updated_at = now()
  WHERE id = p_user_id RETURNING * INTO p;
  RETURN to_jsonb(p);
END; $$;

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
    IF p.premium_until > now() AND p.monthly_credits > 0 THEN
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
  IF source IS NULL OR source NOT IN ('free', 'monthly', 'permanent') THEN RETURN; END IF;
  flag := CASE WHEN source = 'free' THEN 'quota_consumed' ELSE 'pro_credit_consumed' END;
  IF NOT COALESCE((prefs->>flag)::boolean, false) THEN RETURN; END IF;
  SELECT * INTO p FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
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

-- The legacy refund must never convert an expired timed credit to permanent.
CREATE OR REPLACE FUNCTION public.refund_pro_credit(p_user_id uuid, p_to_monthly boolean DEFAULT false)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.profiles;
BEGIN
  SELECT * INTO p FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  IF p_to_monthly THEN
    IF p.premium_until > now() THEN p.monthly_credits := p.monthly_credits + 1; END IF;
  ELSE p.pro_credits := p.pro_credits + 1; END IF;
  UPDATE public.profiles SET pro_credits = p.pro_credits, monthly_credits = p.monthly_credits,
    is_premium = (p.role = 'admin' OR p.pro_credits + CASE WHEN p.premium_until > now() THEN p.monthly_credits ELSE 0 END > 0), updated_at = now()
  WHERE id = p_user_id;
  RETURN p.pro_credits + CASE WHEN p.premium_until > now() THEN p.monthly_credits ELSE 0 END;
END; $$;

REVOKE ALL ON FUNCTION public.admin_update_wallets(uuid,jsonb,jsonb) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_trip_wallet(uuid,uuid,boolean) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.refund_trip_wallet(uuid,uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.refund_pro_credit(uuid,boolean) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_wallets(uuid,jsonb,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.consume_trip_wallet(uuid,uuid,boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.refund_trip_wallet(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.refund_pro_credit(uuid,boolean) TO service_role;

-- 14. Lượt thử Pro, gói Gia Đình, giá ưu đãi và lịch tự lưu
-- Đồng bộ với migrations/20261128000005_pro_family_pricing_calendar.sql.

BEGIN;

-- 1. Lượt Pro dùng thử
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS pro_trial_granted boolean NOT NULL DEFAULT false;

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


NOTIFY pgrst, 'reload schema';

COMMIT;

-- 15. Quyền gói Gia Đình và lời mời theo mã

BEGIN;

ALTER TABLE public.payment_orders ADD COLUMN IF NOT EXISTS is_family_plan boolean NOT NULL DEFAULT false;
ALTER TABLE public.payment_orders ADD COLUMN IF NOT EXISTS replace_personal boolean NOT NULL DEFAULT false;
ALTER TABLE public.annual_pro_families ADD COLUMN IF NOT EXISTS plan_id text NOT NULL DEFAULT 'annual_family';
ALTER TABLE public.annual_pro_seats ALTER COLUMN email DROP NOT NULL;
ALTER TABLE public.annual_pro_seats ADD COLUMN IF NOT EXISTS invite_code text NOT NULL
  DEFAULT ('GD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)));
CREATE UNIQUE INDEX IF NOT EXISTS annual_pro_seats_invite_code ON public.annual_pro_seats(invite_code);

DROP POLICY IF EXISTS payments_owner_all ON public.payment_orders;
DROP POLICY IF EXISTS payments_owner_select ON public.payment_orders;
CREATE POLICY payments_owner_select ON public.payment_orders FOR SELECT USING (auth.uid() = user_id OR public.is_admin());
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.payment_orders FROM PUBLIC, anon, authenticated;

UPDATE public.payment_orders SET is_family_plan=true WHERE plan='annual_family' AND NOT is_family_plan;
UPDATE public.pricing_plans SET quota_total_grant=0 WHERE is_unlimited AND quota_total_grant<>0;

CREATE TABLE IF NOT EXISTS public.personal_pro_state (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  trial_available boolean NOT NULL DEFAULT false,
  wallet_generation integer NOT NULL DEFAULT 0
);
ALTER TABLE public.personal_pro_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.personal_pro_state FROM PUBLIC, anon, authenticated;
INSERT INTO public.personal_pro_state(user_id,trial_available)
SELECT p.id,p.pro_trial_granted AND p.pro_credits>0
  AND NOT EXISTS (SELECT 1 FROM public.trips t WHERE t.user_id=p.id AND t.preferences->>'wallet_source'='permanent' AND t.preferences->>'pro_credit_consumed'='true')
  AND (p.pro_credits>1 OR NOT EXISTS (
    SELECT 1 FROM public.payment_orders o WHERE o.user_id=p.id AND NOT o.is_family_plan AND o.status='completed'
      AND coalesce(o.duration_days_granted,0)=0 AND o.quota_granted>0
  ))
FROM public.profiles p ON CONFLICT(user_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.init_personal_pro_state()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO public.personal_pro_state(user_id,trial_available) VALUES(NEW.id,NEW.pro_trial_granted AND NEW.pro_credits>0)
  ON CONFLICT(user_id) DO NOTHING;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS init_personal_pro_state ON public.profiles;
CREATE TRIGGER init_personal_pro_state AFTER INSERT ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.init_personal_pro_state();

CREATE OR REPLACE FUNCTION public.has_individual_pro(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce((SELECT p.pro_credits>(CASE WHEN s.trial_available THEN 1 ELSE 0 END)
    OR (p.premium_until>now() AND p.monthly_credits>0)
    FROM public.profiles p LEFT JOIN public.personal_pro_state s ON s.user_id=p.id WHERE p.id=p_user_id),false)
$$;

CREATE OR REPLACE FUNCTION public.guard_annual_pro_checkout()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE config public.pricing_plans;
BEGIN
  IF NEW.status<>'pending' THEN
    IF NEW.plan='annual_family' OR NEW.is_family_plan THEN RAISE EXCEPTION 'FAMILY_REQUIRES_SETTLEMENT'; END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO config FROM public.pricing_plans WHERE id=NEW.plan FOR SHARE;
  IF NOT FOUND OR (NOT config.is_active AND NEW.method::text<>'admin') THEN RAISE EXCEPTION 'PLAN_NOT_AVAILABLE'; END IF;
  PERFORM 1 FROM public.profiles WHERE id=NEW.user_id AND role='user' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  IF NEW.method::text<>'admin' AND NEW.amount<>config.amount THEN RAISE EXCEPTION 'PLAN_PRICE_CHANGED'; END IF;
  IF NEW.method::text<>'admin' AND EXISTS (SELECT 1 FROM public.payment_orders o
    WHERE o.user_id=NEW.user_id AND o.status='pending' AND o.created_at>now()-interval '20 minutes') THEN
    RAISE EXCEPTION 'PRO_CHECKOUT_PENDING';
  END IF;
  NEW.is_family_plan := config.is_unlimited;
  NEW.quota_granted := CASE WHEN config.is_unlimited THEN 0 ELSE config.quota_total_grant END;
  NEW.duration_days_granted := config.duration_days;
  IF NEW.is_family_plan THEN
    IF NOT public.can_purchase_annual_pro(NEW.user_id) THEN RAISE EXCEPTION 'ALREADY_IN_FAMILY'; END IF;
    IF public.has_individual_pro(NEW.user_id) AND NOT NEW.replace_personal THEN RAISE EXCEPTION 'CONFIRM_REPLACE_PERSONAL'; END IF;
  ELSIF public.get_annual_pro_until(NEW.user_id) IS NOT NULL THEN RAISE EXCEPTION 'ACTIVE_FAMILY_PLAN';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.activate_annual_pro_order(p_order_id text,p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE entry public.payment_orders; effective_at timestamptz; term_days integer;
BEGIN
  SELECT * INTO entry FROM public.payment_orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR entry.user_id<>p_user_id OR NOT entry.is_family_plan OR entry.amount<=0
    OR entry.status NOT IN ('pending','cancelled','completed') THEN RAISE EXCEPTION 'INVALID_ANNUAL_ORDER'; END IF;
  PERFORM 1 FROM public.profiles WHERE id=p_user_id AND role='user' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM public.annual_pro_purchases WHERE order_id=p_order_id) THEN RETURN false; END IF;
  IF NOT public.can_purchase_annual_pro(p_user_id) THEN RAISE EXCEPTION 'ALREADY_IN_FAMILY'; END IF;
  IF entry.status<>'completed' AND NOT entry.replace_personal AND public.has_individual_pro(p_user_id) THEN
    RAISE EXCEPTION 'CONFIRM_REPLACE_PERSONAL';
  END IF;
  term_days := coalesce(nullif(entry.duration_days_granted,0),CASE WHEN entry.plan='annual_family' THEN 365 END);
  IF term_days IS NULL OR term_days<1 OR term_days>3650 THEN RAISE EXCEPTION 'INVALID_FAMILY_TERM'; END IF;
  effective_at := coalesce(entry.completed_at,CASE WHEN entry.status='completed' THEN entry.created_at END,now());
  IF effective_at+make_interval(days=>term_days)<=now() THEN RAISE EXCEPTION 'LEGACY_FAMILY_EXPIRED'; END IF;

  UPDATE public.profiles SET pro_credits=0,monthly_credits=0,premium_until=NULL,is_premium=false WHERE id=p_user_id;
  UPDATE public.personal_pro_state SET trial_available=false,wallet_generation=wallet_generation+1 WHERE user_id=p_user_id;
  DELETE FROM public.annual_pro_seats WHERE member_id=p_user_id;
  INSERT INTO public.annual_pro_families AS family(owner_id,expires_at,plan_id)
  VALUES(p_user_id,effective_at+make_interval(days=>term_days),entry.plan)
  ON CONFLICT(owner_id) DO UPDATE SET expires_at=greatest(family.expires_at,effective_at)+make_interval(days=>term_days),plan_id=entry.plan;
  INSERT INTO public.annual_pro_purchases(order_id,owner_id) VALUES(p_order_id,p_user_id);
  UPDATE public.payment_orders SET status='completed',completed_at=effective_at,quota_granted=0 WHERE id=p_order_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_individual_pro_order(p_order_id text,p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE entry public.payment_orders; term_days integer;
BEGIN
  SELECT * INTO entry FROM public.payment_orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR entry.user_id<>p_user_id OR entry.is_family_plan
    OR entry.status NOT IN ('pending','cancelled','completed') OR entry.quota_granted<=0 THEN RAISE EXCEPTION 'INVALID_INDIVIDUAL_ORDER'; END IF;
  IF entry.status='completed' THEN RETURN false; END IF;
  SELECT coalesce(entry.duration_days_granted,(SELECT duration_days FROM public.pricing_plans WHERE id=entry.plan AND NOT is_unlimited)) INTO term_days;
  IF term_days IS NULL THEN RAISE EXCEPTION 'PLAN_NOT_AVAILABLE'; END IF;
  PERFORM public.grant_plan_credits(p_user_id,entry.quota_granted,term_days);
  UPDATE public.payment_orders SET status='completed',completed_at=now() WHERE id=p_order_id;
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
    'planId', COALESCE(own_group.plan_id, member_group.plan_id),
    'hasIndividualPro', public.has_individual_pro(p_user_id),
    'needsActivation', EXISTS (
      SELECT 1 FROM public.payment_orders o WHERE o.user_id=p_user_id AND o.status='completed'
        AND o.is_family_plan AND o.method::text IN ('payos','momo')
        AND NOT EXISTS (SELECT 1 FROM public.annual_pro_purchases a WHERE a.order_id=o.id)
    ),
    'ownerName', (SELECT full_name FROM public.profiles WHERE id = member_group.owner_id),
    'seats', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', s.id, 'email', coalesce(s.email,(SELECT p.email FROM public.profiles p WHERE p.id=s.member_id)), 'code', CASE WHEN s.member_id IS NULL THEN s.invite_code END, 'accepted', s.member_id IS NOT NULL) ORDER BY s.email)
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
DECLARE seat public.annual_pro_seats; target text := nullif(lower(btrim(p_target_email)),''); seat_owner uuid;
BEGIN
  IF p_action = 'invite' THEN
    PERFORM 1 FROM public.annual_pro_families WHERE owner_id = p_user_id AND expires_at > now() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FAMILY_OWNER_REQUIRED'; END IF;
    IF target IS NOT NULL AND (target = lower(btrim(p_email)) OR length(target) > 254 OR target !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') THEN
      RAISE EXCEPTION 'INVALID_INVITE_EMAIL';
    END IF;
    IF EXISTS (SELECT 1 FROM public.annual_pro_seats WHERE owner_id = p_user_id AND email = target) THEN RETURN; END IF;
    IF (SELECT count(*) FROM public.annual_pro_seats WHERE owner_id = p_user_id) >= 3 THEN RAISE EXCEPTION 'FAMILY_FULL'; END IF;
    INSERT INTO public.annual_pro_seats (owner_id, email) VALUES (p_user_id, target);
  ELSIF p_action = 'remove' THEN
    DELETE FROM public.annual_pro_seats WHERE id = p_seat_id AND owner_id = p_user_id;
  ELSIF p_action IN ('accept','join_code') THEN
    PERFORM 1 FROM public.profiles WHERE id=p_user_id AND role='user' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
    IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_IN_FAMILY'; END IF;
    IF public.has_individual_pro(p_user_id) THEN RAISE EXCEPTION 'INDIVIDUAL_PRO_ACTIVE'; END IF;
    IF EXISTS (SELECT 1 FROM public.payment_orders WHERE user_id=p_user_id AND status='pending'
      AND created_at>now()-interval '20 minutes') THEN RAISE EXCEPTION 'FAMILY_CHECKOUT_PENDING'; END IF;
    SELECT owner_id INTO seat_owner FROM public.annual_pro_seats
    WHERE id=p_seat_id OR invite_code=upper(btrim(p_target_email));
    IF seat_owner IS NULL OR seat_owner=p_user_id THEN RAISE EXCEPTION 'INVITATION_UNAVAILABLE'; END IF;
    PERFORM 1 FROM public.annual_pro_families WHERE owner_id=seat_owner AND expires_at>now() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVITATION_UNAVAILABLE'; END IF;
    SELECT s.* INTO seat FROM public.annual_pro_seats s WHERE s.owner_id=seat_owner AND s.member_id IS NULL
      AND ((p_action='join_code' AND s.invite_code=upper(btrim(p_target_email))) OR (p_action='accept' AND s.id=p_seat_id AND s.email IS NOT NULL))
      AND (s.email IS NULL OR s.email=lower(btrim(p_email))) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVITATION_UNAVAILABLE'; END IF;
    DELETE FROM public.annual_pro_seats WHERE member_id=p_user_id;
    UPDATE public.annual_pro_seats SET member_id=p_user_id WHERE id=seat.id;
  ELSIF p_action = 'decline' THEN
    DELETE FROM public.annual_pro_seats WHERE id = p_seat_id AND email = lower(btrim(p_email)) AND member_id IS NULL;
  ELSIF p_action = 'leave' THEN
    PERFORM 1 FROM public.profiles WHERE id=p_user_id FOR UPDATE;
    DELETE FROM public.annual_pro_seats WHERE member_id = p_user_id;
  ELSE RAISE EXCEPTION 'INVALID_FAMILY_ACTION';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.grant_plan_credits(
  p_user_id uuid,
  p_credits int,
  p_duration_days int
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pro_credits int;
  v_monthly_credits int;
  v_premium_until timestamptz;
  v_new_pro_credits int;
  v_new_monthly_credits int;
  v_new_premium_until timestamptz;
BEGIN
  IF p_credits <= 0 THEN
    RETURN;
  END IF;

  SELECT pro_credits, monthly_credits, premium_until
  INTO v_pro_credits, v_monthly_credits, v_premium_until
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'USER_NOT_FOUND';
  END IF;

  IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN RAISE EXCEPTION 'ACTIVE_FAMILY_PLAN'; END IF;
  DELETE FROM public.annual_pro_seats WHERE member_id=p_user_id;
  v_pro_credits := COALESCE(v_pro_credits, 0);
  v_monthly_credits := COALESCE(v_monthly_credits, 0);

  IF p_duration_days <= 0 THEN
    v_new_pro_credits := v_pro_credits + p_credits;
    v_new_monthly_credits := CASE WHEN v_premium_until IS NOT NULL AND v_premium_until > now() THEN v_monthly_credits ELSE 0 END;
    v_new_premium_until := CASE WHEN v_premium_until IS NOT NULL AND v_premium_until > now() THEN v_premium_until ELSE NULL END;
  ELSE
    v_new_pro_credits := v_pro_credits;
    IF v_premium_until IS NOT NULL AND v_premium_until > now() THEN
      v_new_monthly_credits := v_monthly_credits + p_credits;
      v_new_premium_until := v_premium_until + (p_duration_days || ' days')::interval;
    ELSE
      v_new_monthly_credits := p_credits;
      v_new_premium_until := now() + (p_duration_days || ' days')::interval;
    END IF;
  END IF;

  UPDATE public.profiles
  SET
    pro_credits = v_new_pro_credits,
    monthly_credits = v_new_monthly_credits,
    premium_until = v_new_premium_until,
    is_premium = true,
    updated_at = now()
  WHERE id = p_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.consume_trip_wallet(p_user_id uuid, p_trip_id uuid, p_is_pro boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.profiles; t public.trips; prefs jsonb; source text; flag text; wallet public.personal_pro_state;
BEGIN
  SELECT * INTO t FROM public.trips WHERE id = p_trip_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TRIP_NOT_FOUND'; END IF;
  prefs := CASE WHEN jsonb_typeof(t.preferences) = 'object' THEN t.preferences ELSE '{}'::jsonb END;
  flag := CASE WHEN p_is_pro THEN 'pro_credit_consumed' ELSE 'quota_consumed' END;
  IF COALESCE((prefs->>flag)::boolean, false) THEN RETURN jsonb_build_object('deducted', false); END IF;
  IF COALESCE((prefs->>'wallet_pending')::boolean, false) OR COALESCE((prefs->>'wallet_refunding')::boolean, false) THEN RAISE EXCEPTION 'WALLET_CONFLICT'; END IF;
  SELECT * INTO p FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  SELECT * INTO wallet FROM public.personal_pro_state WHERE user_id=p_user_id;
  IF p_is_pro THEN
    IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN source := 'annual';
    ELSIF wallet.trial_available AND p.pro_credits>0 THEN
      source := 'trial'; p.pro_credits := p.pro_credits-1;
      UPDATE public.personal_pro_state SET trial_available=false WHERE user_id=p_user_id;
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
    'wallet_generation', coalesce(wallet.wallet_generation,0), 'wallet_monthly_until', CASE WHEN source = 'monthly' THEN p.premium_until ELSE NULL END);
  IF p_is_pro THEN prefs := prefs || '{"is_ai_pro":true,"ai_tier":"pro"}'::jsonb; END IF;
  UPDATE public.trips SET preferences = prefs WHERE id = p_trip_id;
  RETURN jsonb_build_object('deducted', true, 'source', source);
END; $$;

CREATE OR REPLACE FUNCTION public.refund_trip_wallet(p_user_id uuid, p_trip_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.profiles; t public.trips; prefs jsonb; source text; flag text; wallet public.personal_pro_state;
BEGIN
  SELECT * INTO t FROM public.trips WHERE id = p_trip_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  prefs := CASE WHEN jsonb_typeof(t.preferences) = 'object' THEN t.preferences ELSE '{}'::jsonb END; source := prefs->>'wallet_source';
  IF source IS NULL OR source NOT IN ('free', 'monthly', 'permanent', 'annual', 'trial') THEN RETURN; END IF;
  flag := CASE WHEN source = 'free' THEN 'quota_consumed' ELSE 'pro_credit_consumed' END;
  IF NOT COALESCE((prefs->>flag)::boolean, false) THEN RETURN; END IF;
  SELECT * INTO p FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  SELECT * INTO wallet FROM public.personal_pro_state WHERE user_id=p_user_id;
  IF source = 'annual' OR (source <> 'free' AND coalesce((prefs->>'wallet_generation')::int,0) <> coalesce(wallet.wallet_generation,0)) THEN
    UPDATE public.trips SET preferences = prefs || jsonb_build_object(flag, false) WHERE id = p_trip_id;
    RETURN;
  END IF;
  IF source = 'free' THEN p.quota_used := GREATEST(0, p.quota_used - 1);
  ELSIF source = 'trial' THEN
    IF NOT coalesce(wallet.trial_available,false) THEN
      UPDATE public.personal_pro_state SET trial_available=true WHERE user_id=p_user_id;
      p.pro_credits := p.pro_credits+1;
    END IF;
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

CREATE OR REPLACE FUNCTION public.admin_update_wallets(p_user_id uuid, p_expected jsonb, p_values jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.profiles;
BEGIN
  SELECT * INTO p FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  IF p.role = 'admin' THEN RAISE EXCEPTION 'ADMIN_WALLET_PROTECTED'; END IF;
  IF p.quota_total IS DISTINCT FROM (p_expected->>'quota_total')::int
    OR p.quota_used IS DISTINCT FROM (p_expected->>'quota_used')::int
    OR p.pro_credits IS DISTINCT FROM (p_expected->>'pro_credits')::int
    OR p.monthly_credits IS DISTINCT FROM (p_expected->>'monthly_credits')::int
    OR p.premium_until IS DISTINCT FROM (p_expected->>'premium_until')::timestamptz THEN
    RAISE EXCEPTION 'WALLET_CONFLICT';
  END IF;
  IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN RAISE EXCEPTION 'ACTIVE_FAMILY_PLAN'; END IF;
  IF (p_values->>'pro_credits')::int=0 THEN UPDATE public.personal_pro_state SET trial_available=false WHERE user_id=p_user_id; END IF;
  UPDATE public.profiles SET quota_total = (p_values->>'quota_total')::int,
    pro_credits = (p_values->>'pro_credits')::int, monthly_credits = (p_values->>'monthly_credits')::int,
    premium_until = (p_values->>'premium_until')::timestamptz,
    is_premium = (p_values->>'is_premium')::boolean, updated_at = now()
  WHERE id = p_user_id RETURNING * INTO p;
  RETURN to_jsonb(p);
END; $$;

CREATE OR REPLACE FUNCTION public.upgrade_trip_to_pro(p_trip_id uuid,p_user_id uuid)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t public.trips; p public.profiles;
BEGIN
  SELECT * INTO t FROM public.trips WHERE id=p_trip_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TRIP_NOT_FOUND'; END IF;
  IF t.user_id<>p_user_id THEN RAISE EXCEPTION 'NOT_OWNER'; END IF;
  IF t.preferences->>'is_ai_pro'='true' OR t.preferences->>'ai_tier'='pro' THEN RAISE EXCEPTION 'ALREADY_PRO'; END IF;
  PERFORM public.consume_trip_wallet(p_user_id,p_trip_id,true);
  IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN RETURN 0; END IF;
  SELECT * INTO p FROM public.profiles WHERE id=p_user_id;
  RETURN p.pro_credits+CASE WHEN p.premium_until>now() THEN p.monthly_credits ELSE 0 END;
END;
$$;

GRANT SELECT ON public.annual_pro_purchases TO service_role;
REVOKE ALL ON FUNCTION public.init_personal_pro_state(), public.has_individual_pro(uuid),
  public.settle_individual_pro_order(text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.has_individual_pro(uuid), public.settle_individual_pro_order(text,uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Số thành viên được mời của gói Gia Đình, chưa tính chủ nhóm.
BEGIN;

ALTER TABLE public.pricing_plans ADD COLUMN IF NOT EXISTS family_member_limit integer NOT NULL DEFAULT 3
  CHECK (family_member_limit >= 0);
ALTER TABLE public.payment_orders ADD COLUMN IF NOT EXISTS family_member_limit_granted integer
  CHECK (family_member_limit_granted >= 0);
ALTER TABLE public.annual_pro_families ADD COLUMN IF NOT EXISTS family_member_limit integer NOT NULL DEFAULT 3
  CHECK (family_member_limit >= 0);

UPDATE public.pricing_plans SET features=array_remove(features,'Chủ gói và tối đa 3 thành viên')
WHERE id='annual_family' AND features @> ARRAY['Chủ gói và tối đa 3 thành viên'];
UPDATE public.pricing_plans SET description='Lập chuyến Pro không giới hạn trong thời hạn gói.'
WHERE id='annual_family' AND description='Lập chuyến Pro không giới hạn trong một năm. Chia sẻ với tối đa 3 thành viên.';

CREATE OR REPLACE FUNCTION public.guard_annual_pro_checkout()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE config public.pricing_plans;
BEGIN
  IF NEW.status<>'pending' THEN
    IF NEW.plan='annual_family' OR NEW.is_family_plan THEN RAISE EXCEPTION 'FAMILY_REQUIRES_SETTLEMENT'; END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO config FROM public.pricing_plans WHERE id=NEW.plan FOR SHARE;
  IF NOT FOUND OR (NOT config.is_active AND NEW.method::text<>'admin') THEN RAISE EXCEPTION 'PLAN_NOT_AVAILABLE'; END IF;
  PERFORM 1 FROM public.profiles WHERE id=NEW.user_id AND role='user' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  IF NEW.method::text<>'admin' AND NEW.amount<>config.amount THEN RAISE EXCEPTION 'PLAN_PRICE_CHANGED'; END IF;
  IF NEW.method::text<>'admin' AND EXISTS (SELECT 1 FROM public.payment_orders o
    WHERE o.user_id=NEW.user_id AND o.status='pending' AND o.created_at>now()-interval '20 minutes') THEN
    RAISE EXCEPTION 'PRO_CHECKOUT_PENDING';
  END IF;
  NEW.is_family_plan := config.is_unlimited;
  NEW.quota_granted := CASE WHEN config.is_unlimited THEN 0 ELSE config.quota_total_grant END;
  NEW.duration_days_granted := config.duration_days;
  NEW.family_member_limit_granted := CASE WHEN config.is_unlimited THEN config.family_member_limit END;
  IF NEW.is_family_plan THEN
    IF NOT public.can_purchase_annual_pro(NEW.user_id) THEN RAISE EXCEPTION 'ALREADY_IN_FAMILY'; END IF;
    IF public.has_individual_pro(NEW.user_id) AND NOT NEW.replace_personal THEN RAISE EXCEPTION 'CONFIRM_REPLACE_PERSONAL'; END IF;
  ELSIF public.get_annual_pro_until(NEW.user_id) IS NOT NULL THEN RAISE EXCEPTION 'ACTIVE_FAMILY_PLAN';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.activate_annual_pro_order(p_order_id text,p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE entry public.payment_orders; effective_at timestamptz; term_days integer;
BEGIN
  SELECT * INTO entry FROM public.payment_orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR entry.user_id<>p_user_id OR NOT entry.is_family_plan OR entry.amount<=0
    OR entry.status NOT IN ('pending','cancelled','completed') THEN RAISE EXCEPTION 'INVALID_ANNUAL_ORDER'; END IF;
  PERFORM 1 FROM public.profiles WHERE id=p_user_id AND role='user' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM public.annual_pro_purchases WHERE order_id=p_order_id) THEN RETURN false; END IF;
  IF NOT public.can_purchase_annual_pro(p_user_id) THEN RAISE EXCEPTION 'ALREADY_IN_FAMILY'; END IF;
  IF entry.status<>'completed' AND NOT entry.replace_personal AND public.has_individual_pro(p_user_id) THEN
    RAISE EXCEPTION 'CONFIRM_REPLACE_PERSONAL';
  END IF;
  term_days := coalesce(nullif(entry.duration_days_granted,0),CASE WHEN entry.plan='annual_family' THEN 365 END);
  IF term_days IS NULL OR term_days<1 OR term_days>3650 THEN RAISE EXCEPTION 'INVALID_FAMILY_TERM'; END IF;
  effective_at := coalesce(entry.completed_at,CASE WHEN entry.status='completed' THEN entry.created_at END,now());
  IF effective_at+make_interval(days=>term_days)<=now() THEN RAISE EXCEPTION 'LEGACY_FAMILY_EXPIRED'; END IF;

  UPDATE public.profiles SET pro_credits=0,monthly_credits=0,premium_until=NULL,is_premium=false WHERE id=p_user_id;
  UPDATE public.personal_pro_state SET trial_available=false,wallet_generation=wallet_generation+1 WHERE user_id=p_user_id;
  DELETE FROM public.annual_pro_seats WHERE member_id=p_user_id;
  INSERT INTO public.annual_pro_families AS family(owner_id,expires_at,plan_id,family_member_limit)
  VALUES(p_user_id,effective_at+make_interval(days=>term_days),entry.plan,coalesce(entry.family_member_limit_granted,3))
  ON CONFLICT(owner_id) DO UPDATE SET expires_at=greatest(family.expires_at,effective_at)+make_interval(days=>term_days),
    plan_id=entry.plan,family_member_limit=EXCLUDED.family_member_limit;
  INSERT INTO public.annual_pro_purchases(order_id,owner_id) VALUES(p_order_id,p_user_id);
  UPDATE public.payment_orders SET status='completed',completed_at=effective_at,quota_granted=0 WHERE id=p_order_id;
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
    'planId', COALESCE(own_group.plan_id, member_group.plan_id),
    'memberLimit', COALESCE(own_group.family_member_limit, member_group.family_member_limit),
    'hasIndividualPro', public.has_individual_pro(p_user_id),
    'needsActivation', EXISTS (
      SELECT 1 FROM public.payment_orders o WHERE o.user_id=p_user_id AND o.status='completed'
        AND o.is_family_plan AND o.method::text IN ('payos','momo')
        AND NOT EXISTS (SELECT 1 FROM public.annual_pro_purchases a WHERE a.order_id=o.id)
    ),
    'ownerName', (SELECT full_name FROM public.profiles WHERE id = member_group.owner_id),
    'seats', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', s.id, 'email', coalesce(s.email,(SELECT p.email FROM public.profiles p WHERE p.id=s.member_id)), 'code', CASE WHEN s.member_id IS NULL THEN s.invite_code END, 'accepted', s.member_id IS NOT NULL) ORDER BY s.email)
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
DECLARE seat public.annual_pro_seats; target text := nullif(lower(btrim(p_target_email)),''); seat_owner uuid; member_limit integer;
DECLARE replace_personal boolean := p_action IN ('accept_replace_personal','join_code_replace_personal');
DECLARE has_personal boolean;
BEGIN
  IF replace_personal THEN p_action := replace(p_action, '_replace_personal', ''); END IF;
  IF p_action = 'invite' THEN
    SELECT family_member_limit INTO member_limit FROM public.annual_pro_families
    WHERE owner_id = p_user_id AND expires_at > now() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FAMILY_OWNER_REQUIRED'; END IF;
    IF target IS NOT NULL AND (target = lower(btrim(p_email)) OR length(target) > 254 OR target !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') THEN
      RAISE EXCEPTION 'INVALID_INVITE_EMAIL';
    END IF;
    IF EXISTS (SELECT 1 FROM public.annual_pro_seats WHERE owner_id = p_user_id AND email = target) THEN RETURN; END IF;
    IF (SELECT count(*) FROM public.annual_pro_seats WHERE owner_id = p_user_id) >= member_limit THEN RAISE EXCEPTION 'FAMILY_FULL'; END IF;
    INSERT INTO public.annual_pro_seats (owner_id, email) VALUES (p_user_id, target);
  ELSIF p_action = 'remove' THEN
    DELETE FROM public.annual_pro_seats WHERE id = p_seat_id AND owner_id = p_user_id;
  ELSIF p_action IN ('accept','join_code') THEN
    PERFORM 1 FROM public.profiles WHERE id=p_user_id AND role='user' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
    IF public.get_annual_pro_until(p_user_id) IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_IN_FAMILY'; END IF;
    has_personal := public.has_individual_pro(p_user_id);
    IF has_personal AND NOT replace_personal THEN RAISE EXCEPTION 'INDIVIDUAL_PRO_ACTIVE'; END IF;
    IF EXISTS (SELECT 1 FROM public.payment_orders WHERE user_id=p_user_id AND status='pending'
      AND created_at>now()-interval '20 minutes') THEN RAISE EXCEPTION 'FAMILY_CHECKOUT_PENDING'; END IF;
    SELECT owner_id INTO seat_owner FROM public.annual_pro_seats
    WHERE id=p_seat_id OR invite_code=upper(btrim(p_target_email));
    IF seat_owner IS NULL OR seat_owner=p_user_id THEN RAISE EXCEPTION 'INVITATION_UNAVAILABLE'; END IF;
    SELECT family_member_limit INTO member_limit FROM public.annual_pro_families
    WHERE owner_id=seat_owner AND expires_at>now() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVITATION_UNAVAILABLE'; END IF;
    SELECT s.* INTO seat FROM public.annual_pro_seats s WHERE s.owner_id=seat_owner AND s.member_id IS NULL
      AND ((p_action='join_code' AND s.invite_code=upper(btrim(p_target_email))) OR (p_action='accept' AND s.id=p_seat_id AND s.email IS NOT NULL))
      AND (s.email IS NULL OR s.email=lower(btrim(p_email))) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVITATION_UNAVAILABLE'; END IF;
    -- Khi gia hạn xuống ít chỗ hơn, giữ quyền thành viên đã tham gia và chặn nhận thêm.
    IF (SELECT count(*) FROM public.annual_pro_seats WHERE owner_id=seat_owner AND member_id IS NOT NULL) >= member_limit THEN
      RAISE EXCEPTION 'FAMILY_FULL';
    END IF;
    IF has_personal THEN
      UPDATE public.profiles SET pro_credits=0,monthly_credits=0,premium_until=NULL,is_premium=false WHERE id=p_user_id;
      UPDATE public.personal_pro_state SET trial_available=false,wallet_generation=wallet_generation+1 WHERE user_id=p_user_id;
    END IF;
    DELETE FROM public.annual_pro_seats WHERE member_id=p_user_id;
    UPDATE public.annual_pro_seats SET member_id=p_user_id WHERE id=seat.id;
  ELSIF p_action = 'decline' THEN
    DELETE FROM public.annual_pro_seats WHERE id = p_seat_id AND email = lower(btrim(p_email)) AND member_id IS NULL;
  ELSIF p_action = 'leave' THEN
    PERFORM 1 FROM public.profiles WHERE id=p_user_id FOR UPDATE;
    DELETE FROM public.annual_pro_seats WHERE member_id = p_user_id;
  ELSE RAISE EXCEPTION 'INVALID_FAMILY_ACTION';
  END IF;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Vị trí quảng cáo trên trang chuyến đi và bảng tin.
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

ALTER TABLE public.advertisements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.advertisements FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.advertisements TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;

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
  AND NOT jsonb_path_exists(targets, 'strict $.* ? (@.type() != "string" || (@ != "small" && @ != "medium" && @ != "large"))')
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

BEGIN;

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

-- Lượt Pro sau khi liên kết Google và thông báo trong ứng dụng.
BEGIN;

DROP TRIGGER IF EXISTS trg_profiles_pro_trial ON public.profiles;
DROP FUNCTION IF EXISTS public.grant_profile_pro_trial();

-- Client profile writes only cover fields the account may edit.
REVOKE INSERT, UPDATE ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT INSERT (id, full_name, avatar_url, phone) ON TABLE public.profiles TO authenticated;
GRANT UPDATE (full_name, avatar_url, phone, updated_at) ON TABLE public.profiles TO authenticated;

CREATE TABLE IF NOT EXISTS public.google_pro_trial_claims (
  google_fingerprint bytea PRIMARY KEY,
  user_id uuid UNIQUE REFERENCES public.profiles(id) ON DELETE SET NULL,
  claimed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.google_pro_trial_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.google_pro_trial_claims FROM PUBLIC, anon, authenticated;

-- Preserve rewards granted before this migration and reserve existing linked Google identities.
INSERT INTO public.google_pro_trial_claims(google_fingerprint, user_id)
SELECT sha256(convert_to(i.identity_data->>'sub','UTF8')), p.id
FROM public.profiles p
JOIN auth.users u ON u.id = p.id
JOIN auth.identities i ON i.user_id = u.id AND i.provider = 'google'
WHERE p.pro_trial_granted AND u.email_confirmed_at IS NOT NULL
  AND nullif(i.identity_data->>'sub','') IS NOT NULL
  AND i.identity_data->>'email_verified' = 'true'
  AND lower(i.identity_data->>'email') = lower(u.email)
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.app_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('announcement','pro_trial')),
  user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'announcement' AND user_id IS NULL) OR
         (kind = 'pro_trial' AND user_id IS NOT NULL AND published_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS app_notifications_pro_trial_once
  ON public.app_notifications(user_id) WHERE kind = 'pro_trial';
CREATE INDEX IF NOT EXISTS app_notifications_recipient_published_idx
  ON public.app_notifications (user_id, published_at DESC) WHERE published_at IS NOT NULL;
ALTER TABLE public.app_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.app_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.app_notifications TO service_role;

CREATE TABLE IF NOT EXISTS public.app_notification_reads (
  notification_id uuid NOT NULL REFERENCES public.app_notifications(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id, user_id)
);
ALTER TABLE public.app_notification_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.app_notification_reads FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.claim_google_pro_trial(p_user_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  previously_granted boolean;
  google_subject text;
BEGIN
  SELECT pro_trial_granted INTO previously_granted
  FROM public.profiles
  WHERE id = p_user_id AND role = 'user'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'ineligible'; END IF;

  SELECT i.identity_data->>'sub' INTO google_subject
  FROM auth.users u
  JOIN auth.identities i ON i.user_id = u.id AND i.provider = 'google'
  WHERE u.id = p_user_id AND u.email_confirmed_at IS NOT NULL
    AND nullif(i.identity_data->>'sub','') IS NOT NULL
    AND i.identity_data->>'email_verified' = 'true'
    AND lower(i.identity_data->>'email') = lower(u.email)
  ORDER BY i.created_at
  LIMIT 1;
  IF NOT FOUND THEN RETURN 'google_required'; END IF;

  INSERT INTO public.google_pro_trial_claims(google_fingerprint, user_id)
  VALUES (sha256(convert_to(google_subject,'UTF8')), p_user_id)
  ON CONFLICT DO NOTHING;
  IF previously_granted THEN RETURN 'already_granted'; END IF;
  IF NOT FOUND THEN RETURN 'google_used'; END IF;

  UPDATE public.profiles SET pro_credits = pro_credits + 1, pro_trial_granted = true WHERE id = p_user_id;
  INSERT INTO public.personal_pro_state(user_id, trial_available)
  VALUES (p_user_id, true)
  ON CONFLICT (user_id) DO UPDATE SET trial_available = true;

  INSERT INTO public.app_notifications(kind,user_id,title,body,published_at)
  VALUES ('pro_trial',p_user_id,'Bạn đã nhận 1 lượt ViVu Pro','Tài khoản đã liên kết Google thành công. Bạn có thể dùng lượt Pro này khi tạo chuyến đi.',now());
  RETURN 'granted';
END;
$$;

CREATE OR REPLACE FUNCTION public.get_app_notifications(p_user_id uuid, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH visible AS (
    SELECT n.id,n.kind,n.title,n.body,n.published_at,r.read_at
    FROM public.app_notifications n
    LEFT JOIN public.app_notification_reads r ON r.notification_id = n.id AND r.user_id = p_user_id
    WHERE (n.user_id IS NULL OR n.user_id = p_user_id) AND n.published_at <= now()
  ),
  page AS (
    SELECT * FROM visible ORDER BY published_at DESC, id DESC LIMIT 30 OFFSET greatest(0,p_offset)
  )
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(page ORDER BY published_at DESC,id DESC) FROM page),'[]'::jsonb),
    'unreadCount', (SELECT count(*) FROM visible WHERE read_at IS NULL),
    'hasMore', (SELECT count(*) FROM visible) > greatest(0,p_offset) + 30
  );
$$;

CREATE OR REPLACE FUNCTION public.read_app_notifications(p_user_id uuid, p_id uuid DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  INSERT INTO public.app_notification_reads(notification_id,user_id)
  SELECT id,p_user_id FROM public.app_notifications
  WHERE (user_id IS NULL OR user_id = p_user_id) AND published_at <= now() AND (p_id IS NULL OR id = p_id)
  ON CONFLICT DO NOTHING;
$$;

REVOKE ALL ON FUNCTION public.claim_google_pro_trial(uuid), public.get_app_notifications(uuid,integer),
  public.read_app_notifications(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_google_pro_trial(uuid), public.get_app_notifications(uuid,integer),
  public.read_app_notifications(uuid,uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

BEGIN;

ALTER TABLE public.app_notifications DROP CONSTRAINT IF EXISTS app_notifications_kind_check;
ALTER TABLE public.app_notifications ADD CONSTRAINT app_notifications_kind_check
  CHECK (kind IN ('announcement','welcome','pro_trial'));
ALTER TABLE public.app_notifications DROP CONSTRAINT IF EXISTS app_notifications_check;
ALTER TABLE public.app_notifications DROP CONSTRAINT IF EXISTS app_notifications_recipient_check;
ALTER TABLE public.app_notifications ADD CONSTRAINT app_notifications_recipient_check CHECK (
  (kind = 'announcement' AND user_id IS NULL) OR
  (kind IN ('welcome','pro_trial') AND user_id IS NOT NULL AND published_at IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS app_notifications_welcome_once
  ON public.app_notifications(user_id) WHERE kind = 'welcome';

CREATE OR REPLACE FUNCTION public.create_profile_welcome_notification()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = NEW.id AND role = 'user') THEN
    INSERT INTO public.app_notifications(kind,user_id,title,body,published_at)
    VALUES ('welcome',NEW.id,'Liên kết Google để nhận 1 lượt ViVu Pro',
      'Chào mừng bạn đến với ViVu Planner! Hãy liên kết tài khoản Google có cùng email đăng ký để nhận một lượt tạo chuyến đi Pro.',now())
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS create_profile_welcome_notification ON public.profiles;
DROP TRIGGER IF EXISTS zz_app_new_account_welcome ON auth.users;
-- Runs after on_auth_user_created has inserted the profile for this new account.
CREATE TRIGGER zz_app_new_account_welcome AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.create_profile_welcome_notification();

CREATE OR REPLACE FUNCTION public.confirm_pro_trial_notification(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  notice_id uuid;
  notice_title constant text := 'Bạn đã nhận 1 lượt ViVu Pro';
  notice_body constant text := 'Tài khoản đã liên kết Google thành công. Bạn có thể dùng lượt Pro này khi tạo chuyến đi.';
BEGIN
  UPDATE public.app_notifications SET kind = 'pro_trial', title = notice_title, body = notice_body, published_at = now()
  WHERE user_id = p_user_id AND kind = 'welcome' RETURNING id INTO notice_id;
  IF FOUND THEN
    DELETE FROM public.app_notification_reads WHERE notification_id = notice_id AND user_id = p_user_id;
  ELSE
    INSERT INTO public.app_notifications(kind,user_id,title,body,published_at)
    VALUES ('pro_trial',p_user_id,notice_title,notice_body,now());
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_google_pro_trial(p_user_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  previously_granted boolean;
  google_subject text;
BEGIN
  SELECT pro_trial_granted INTO previously_granted
  FROM public.profiles
  WHERE id = p_user_id AND role = 'user'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'ineligible'; END IF;

  SELECT i.identity_data->>'sub' INTO google_subject
  FROM auth.users u
  JOIN auth.identities i ON i.user_id = u.id AND i.provider = 'google'
  WHERE u.id = p_user_id AND u.email_confirmed_at IS NOT NULL
    AND nullif(i.identity_data->>'sub','') IS NOT NULL
    AND i.identity_data->>'email_verified' = 'true'
    AND lower(i.identity_data->>'email') = lower(u.email)
  ORDER BY i.created_at
  LIMIT 1;
  IF NOT FOUND THEN RETURN 'google_required'; END IF;

  INSERT INTO public.google_pro_trial_claims(google_fingerprint, user_id)
  VALUES (sha256(convert_to(google_subject,'UTF8')), p_user_id)
  ON CONFLICT DO NOTHING;
  IF previously_granted THEN RETURN 'already_granted'; END IF;
  IF NOT FOUND THEN RETURN 'google_used'; END IF;

  UPDATE public.profiles SET pro_credits = pro_credits + 1, pro_trial_granted = true WHERE id = p_user_id;
  INSERT INTO public.personal_pro_state(user_id, trial_available)
  VALUES (p_user_id, true)
  ON CONFLICT (user_id) DO UPDATE SET trial_available = true;

  PERFORM public.confirm_pro_trial_notification(p_user_id);
  RETURN 'granted';
END;
$$;

REVOKE ALL ON FUNCTION public.create_profile_welcome_notification(), public.confirm_pro_trial_notification(uuid),
  public.claim_google_pro_trial(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_google_pro_trial(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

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
