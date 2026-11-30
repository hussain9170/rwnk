-- ═══════════════════════════════════════════════════════════
-- رَوْنَق — Supabase Database Schema  (Digital Product Flow)
-- ═══════════════════════════════════════════════════════════

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ─────────────────────────────────────
-- 1. PROFILES
-- ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.profiles (
  id          UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name   TEXT,
  phone       TEXT,
  country     TEXT DEFAULT 'KW',
  avatar_url  TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name)
  VALUES (NEW.id, COALESCE(NEW.raw_user_meta_data->>'full_name', ''))
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ─────────────────────────────────────
-- 2. PRODUCTS
-- ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.products (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name        TEXT NOT NULL,
  description TEXT,
  price       NUMERIC(10,3) NOT NULL,
  currency    TEXT DEFAULT 'KWD',
  file_path   TEXT NOT NULL,
  is_active   BOOLEAN DEFAULT TRUE,
  version     TEXT DEFAULT '1.0',
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO public.products (id, name, description, price, file_path, version)
VALUES (
  'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
  'كتاب رَوْنَق — دليل التنظيف الاحترافي',
  'دليل تدريبي احترافي يحوّل عاملتك المنزلية إلى خبيرة تنظيف بمعايير خمس نجوم',
  5.000, 'books/rwnk-guide-v1.pdf', '1.0'
) ON CONFLICT DO NOTHING;

-- ─────────────────────────────────────
-- 3. PURCHASES  (supports guest checkout)
-- ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.purchases (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id          UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  product_id       UUID REFERENCES public.products(id),
  email            TEXT NOT NULL,
  guest_email      TEXT,           -- email used at checkout (before account creation)
  amount           NUMERIC(10,3) NOT NULL,
  currency         TEXT DEFAULT 'KWD',
  status           TEXT DEFAULT 'pending'
                   CHECK (status IN ('pending','completed','refunded','failed')),
  payment_method   TEXT,
  payment_ref      TEXT,
  invoice_number   TEXT UNIQUE,
  downloads_limit  INTEGER DEFAULT 5,
  downloads_used   INTEGER DEFAULT 0,
  account_created  BOOLEAN DEFAULT FALSE,
  paid_at             TIMESTAMPTZ,      -- set only when the gateway confirms InvoiceStatus/charge = paid
  transaction_details JSONB,            -- raw GetPaymentStatus/charge response, kept for support/audit
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);

-- Backfill for databases created before paid_at/transaction_details existed.
ALTER TABLE public.purchases ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
ALTER TABLE public.purchases ADD COLUMN IF NOT EXISTS transaction_details JSONB;

-- 15.1 purchases.book_language — captured at checkout, persisted through the
-- entire payment lifecycle, read at download/email time to pick the right
-- file. Defaults new rows to 'ar'; existing rows are explicitly backfilled
-- to 'ar' below so no purchase is ever left without a value. Defined HERE
-- (immediately after the table, not down in section 15 where the bilingual
-- feature is otherwise documented) because the user_library VIEW in section
-- 9 references this column, and CREATE VIEW resolves column references at
-- creation time — this must exist before ANYTHING later in the file can
-- reference it, on a completely fresh database as much as an existing one.
ALTER TABLE public.purchases ADD COLUMN IF NOT EXISTS book_language TEXT DEFAULT 'ar';
ALTER TABLE public.purchases DROP CONSTRAINT IF EXISTS purchases_book_language_check;
ALTER TABLE public.purchases ADD CONSTRAINT purchases_book_language_check CHECK (book_language IN ('ar','en'));
UPDATE public.purchases SET book_language = 'ar' WHERE book_language IS NULL;

-- Auto invoice number
CREATE OR REPLACE FUNCTION public.generate_invoice_number()
RETURNS TRIGGER AS $$
DECLARE seq_num INTEGER;
BEGIN
  SELECT COUNT(*) + 1 INTO seq_num FROM public.purchases;
  NEW.invoice_number := 'RWN-' || TO_CHAR(NOW(), 'YYYY') || '-' || LPAD(seq_num::TEXT, 4, '0');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS set_invoice_number ON public.purchases;
CREATE TRIGGER set_invoice_number
  BEFORE INSERT ON public.purchases
  FOR EACH ROW EXECUTE FUNCTION public.generate_invoice_number();

-- ─────────────────────────────────────
-- 4. DOWNLOAD TOKENS  (15-min secure links)
-- ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.download_tokens (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  purchase_id UUID REFERENCES public.purchases(id) ON DELETE CASCADE,
  user_id     UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  token       TEXT UNIQUE NOT NULL DEFAULT encode(gen_random_bytes(32), 'hex'),
  expires_at  TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '15 minutes',
  used_at     TIMESTAMPTZ,
  ip_address  TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ─────────────────────────────────────
-- 5. DOWNLOADS LOG  (every download tracked)
-- ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.downloads (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  purchase_id   UUID REFERENCES public.purchases(id) ON DELETE CASCADE,
  user_id       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ip_address    TEXT,
  user_agent    TEXT,
  downloaded_at TIMESTAMPTZ DEFAULT NOW()
);

-- ─────────────────────────────────────
-- 6. ROW LEVEL SECURITY
-- ─────────────────────────────────────
ALTER TABLE public.profiles        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchases       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.download_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.downloads       ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "profiles_own"  ON public.profiles;
CREATE POLICY "profiles_own"    ON public.profiles        FOR ALL    USING (auth.uid() = id);
DROP POLICY IF EXISTS "products_read" ON public.products;
CREATE POLICY "products_read"   ON public.products        FOR SELECT USING (is_active = TRUE);
DROP POLICY IF EXISTS "purchases_own" ON public.purchases;
CREATE POLICY "purchases_own"   ON public.purchases       FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "tokens_own"    ON public.download_tokens;
CREATE POLICY "tokens_own"      ON public.download_tokens FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "downloads_own" ON public.downloads;
CREATE POLICY "downloads_own"   ON public.downloads       FOR SELECT USING (auth.uid() = user_id);

-- Deliberately NO client-writable INSERT/UPDATE policy on purchases.
-- Every write (create pending purchase, mark completed after gateway
-- verification, link to an account) happens server-side through the
-- service-role key, which bypasses RLS entirely. A previous
-- `purchases_insert ... WITH CHECK (TRUE)` policy let anyone using the
-- anon key insert a row with status='completed' directly from the
-- browser — a full payment bypass. If this ran on a database that
-- already has that policy, drop it explicitly:
DROP POLICY IF EXISTS "purchases_insert" ON public.purchases;

-- ─────────────────────────────────────
-- 7. FUNCTION: record download + enforce limit
-- ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.record_download(
  p_purchase_id UUID,
  p_user_id     UUID,
  p_ip          TEXT DEFAULT NULL,
  p_ua          TEXT DEFAULT NULL
)
RETURNS BOOLEAN AS $$
DECLARE
  v_limit INTEGER;
  v_used  INTEGER;
BEGIN
  SELECT downloads_limit, downloads_used
  INTO   v_limit, v_used
  FROM   public.purchases
  WHERE  id = p_purchase_id
  FOR UPDATE;

  IF v_used >= v_limit THEN RETURN FALSE; END IF;

  UPDATE public.purchases
  SET    downloads_used = downloads_used + 1
  WHERE  id = p_purchase_id;

  INSERT INTO public.downloads (purchase_id, user_id, ip_address, user_agent)
  VALUES (p_purchase_id, p_user_id, p_ip, p_ua);

  RETURN TRUE;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ─────────────────────────────────────
-- 8. FUNCTION: guest purchase lookup (for success page)
-- ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_purchase_by_email(
  p_email       TEXT,
  p_purchase_id UUID
)
RETURNS TABLE (
  id               UUID,
  invoice_number   TEXT,
  amount           NUMERIC,
  status           TEXT,
  downloads_limit  INT,
  downloads_used   INT,
  account_created  BOOLEAN
) AS $$
BEGIN
  RETURN QUERY
  SELECT pu.id, pu.invoice_number, pu.amount, pu.status,
         pu.downloads_limit, pu.downloads_used, pu.account_created
  FROM   public.purchases pu
  WHERE  pu.id = p_purchase_id
    AND  (pu.guest_email = p_email OR pu.email = p_email)
    AND  pu.status = 'completed';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ─────────────────────────────────────
-- 9. VIEWS
-- ─────────────────────────────────────

-- CREATE OR REPLACE VIEW cannot rename/reorder/insert-before existing
-- columns — Postgres only allows appending new columns at the END of an
-- existing view's column list (42P16 "cannot change name of view column").
-- An earlier revision of this file added p.book_language in the MIDDLE of
-- user_library's SELECT list (before product_id/product_name/...), which on
-- a database that already had the pre-bilingual version of this view shifts
-- every column after it by one position — exactly what CREATE OR REPLACE
-- VIEW refuses to do. DROP + CREATE has no such restriction and is what
-- every view below now uses; it's just as idempotent (DROP VIEW IF EXISTS
-- is a no-op when the view doesn't exist yet, e.g. a fresh database) and
-- additionally correct for a column-list/order change, not just a body
-- change. CASCADE is required here specifically because user_purchases
-- depends on user_library (SELECT * FROM it) — dropping user_library alone
-- without CASCADE would fail with "cannot drop ... because other objects
-- depend on it". Both views are recreated immediately after, so nothing is
-- left missing. If any OTHER database object outside this file has come to
-- depend on user_library/user_purchases, CASCADE will drop that too; it is
-- not recreated automatically and would need to be added back manually —
-- but nothing in this codebase creates such a dependency.
DROP VIEW IF EXISTS public.user_purchases CASCADE;
DROP VIEW IF EXISTS public.user_library CASCADE;

-- User library (authenticated users)
CREATE VIEW public.user_library AS
SELECT
  p.id,
  p.invoice_number,
  p.amount,
  p.currency,
  p.status,
  p.payment_method,
  p.downloads_limit,
  p.downloads_used,
  (p.downloads_limit - p.downloads_used) AS downloads_remaining,
  p.created_at,
  p.book_language,
  pr.id         AS product_id,
  pr.name       AS product_name,
  pr.version    AS product_version,
  pr.file_path,
  pr.updated_at AS product_updated_at
FROM   public.purchases p
JOIN   public.products  pr ON pr.id = p.product_id
WHERE  p.user_id = auth.uid()
  AND  p.status  = 'completed';

-- Legacy view (backward compat)
CREATE VIEW public.user_purchases AS
SELECT * FROM public.user_library;

-- ─────────────────────────────────────
-- 10. updated_at triggers
-- ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS profiles_updated_at  ON public.profiles;
CREATE TRIGGER profiles_updated_at  BEFORE UPDATE ON public.profiles  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
DROP TRIGGER IF EXISTS purchases_updated_at ON public.purchases;
CREATE TRIGGER purchases_updated_at BEFORE UPDATE ON public.purchases FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
DROP TRIGGER IF EXISTS products_updated_at  ON public.products;
CREATE TRIGGER products_updated_at  BEFORE UPDATE ON public.products  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


-- ─────────────────────────────────────
-- 11. STORE SETTINGS
-- ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.store_settings (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  store_name       TEXT DEFAULT 'رَوْنَق',
  store_tagline    TEXT DEFAULT 'دليل التنظيف الاحترافي',
  product_name     TEXT DEFAULT 'كتاب رَوْنَق — دليل التنظيف الاحترافي',
  product_price    NUMERIC(10,3) DEFAULT 5.000,
  product_original_price NUMERIC(10,3) DEFAULT 7.000,
  product_currency TEXT DEFAULT 'KWD',
  product_id       UUID DEFAULT 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
  whatsapp         TEXT DEFAULT '+96500000000',
  email            TEXT DEFAULT 'info@rwnak.net',
  instagram        TEXT DEFAULT '@rwnak.official',
  twitter          TEXT DEFAULT '@rwnk',
  primary_color    TEXT DEFAULT '#6747B2',
  downloads_limit  INTEGER DEFAULT 5,
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);

-- Only admins can edit (use service role key in admin panel)
ALTER TABLE public.store_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "settings_public_read" ON public.store_settings;
CREATE POLICY "settings_public_read" ON public.store_settings FOR SELECT USING (TRUE);

-- Insert default settings — exactly once, ever. `id` is a fresh random UUID
-- on every INSERT and nothing else on this table is UNIQUE, so `ON CONFLICT
-- DO NOTHING` (the previous version of this statement) had no actual
-- conflict target to match against — it silently inserted a brand new row
-- on every single re-run of this file instead of skipping. This is exactly
-- what happened in production: a second store_settings row appeared after
-- a routine re-run, which made every `.single()` read/write against this
-- table start failing with PostgREST's "Cannot coerce the result to a
-- single JSON object" — breaking checkout, every admin save, and the
-- public site's getStoreSettings() (which silently fell back to hardcoded
-- defaults, site-wide, with no visible error). WHERE NOT EXISTS is the
-- correct guard: only inserts if the table is currently completely empty,
-- true on every subsequent run once one row exists, regardless of how many
-- times this file is executed.
INSERT INTO public.store_settings (id)
SELECT uuid_generate_v4()
WHERE NOT EXISTS (SELECT 1 FROM public.store_settings);

-- ─────────────────────────────────────
-- 12. DISCOUNT CODES
-- ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.discount_codes (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  code           TEXT UNIQUE NOT NULL,
  discount_type  TEXT NOT NULL CHECK (discount_type IN ('percent','fixed')),
  discount_value NUMERIC(10,3) NOT NULL,
  max_uses       INTEGER DEFAULT NULL,        -- NULL = unlimited
  used_count     INTEGER DEFAULT 0,
  expires_at     TIMESTAMPTZ DEFAULT NULL,    -- NULL = no expiry
  is_active      BOOLEAN DEFAULT TRUE,
  created_at     TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.discount_codes ENABLE ROW LEVEL SECURITY;
-- Codes are verified server-side only (no direct client access to all codes)
DROP POLICY IF EXISTS "codes_admin_only" ON public.discount_codes;
CREATE POLICY "codes_admin_only" ON public.discount_codes FOR ALL USING (FALSE);

-- Function: validate and apply discount code
CREATE OR REPLACE FUNCTION public.apply_discount_code(
  p_code    TEXT,
  p_amount  NUMERIC
)
RETURNS TABLE (
  valid          BOOLEAN,
  discount_type  TEXT,
  discount_value NUMERIC,
  final_amount   NUMERIC,
  message        TEXT
) AS $$
DECLARE
  v_code public.discount_codes%ROWTYPE;
BEGIN
  SELECT * INTO v_code FROM public.discount_codes
  WHERE UPPER(code) = UPPER(p_code) AND is_active = TRUE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, NULL::TEXT, NULL::NUMERIC, p_amount, 'كود الخصم غير صحيح'::TEXT;
    RETURN;
  END IF;

  IF v_code.expires_at IS NOT NULL AND v_code.expires_at < NOW() THEN
    RETURN QUERY SELECT FALSE, NULL::TEXT, NULL::NUMERIC, p_amount, 'كود الخصم منتهي الصلاحية'::TEXT;
    RETURN;
  END IF;

  IF v_code.max_uses IS NOT NULL AND v_code.used_count >= v_code.max_uses THEN
    RETURN QUERY SELECT FALSE, NULL::TEXT, NULL::NUMERIC, p_amount, 'تم استخدام كود الخصم بالكامل'::TEXT;
    RETURN;
  END IF;

  DECLARE
    v_final NUMERIC;
  BEGIN
    IF v_code.discount_type = 'percent' THEN
      v_final := p_amount * (1 - v_code.discount_value / 100);
    ELSE
      v_final := GREATEST(0, p_amount - v_code.discount_value);
    END IF;

    RETURN QUERY SELECT TRUE, v_code.discount_type, v_code.discount_value, v_final,
      CASE WHEN v_code.discount_type = 'percent'
        THEN 'خصم ' || v_code.discount_value || '%'
        ELSE 'خصم ' || v_code.discount_value || ' د.ك'
      END;
  END;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Function: increment discount code usage
CREATE OR REPLACE FUNCTION public.use_discount_code(p_code TEXT)
RETURNS VOID AS $$
BEGIN
  UPDATE public.discount_codes
  SET used_count = used_count + 1
  WHERE UPPER(code) = UPPER(p_code) AND is_active = TRUE;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ═══════════════════════════════════════════════════════════
-- 13. CMS — site content, editable from /admin
-- Public SELECT only. All writes go through the server
-- (service-role key), same pattern as discount_codes above.
-- ═══════════════════════════════════════════════════════════

-- 13.1 store_settings — extra editable copy/config
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS product_original_price NUMERIC(10,3) DEFAULT 7.000;
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS product_description   TEXT DEFAULT 'دليل تدريبي احترافي يحوّل عاملتك المنزلية إلى خبيرة تنظيف — بمعايير خمس نجوم.';
-- Launch pricing: was a flat 15 KWD, now 5 KWD (compare-at 7 KWD). Only backfills
-- rows still at the old default — never overwrites a price an admin already changed.
UPDATE public.store_settings SET product_price = 5.000 WHERE product_price = 15.000;
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS product_image_url     TEXT;
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS hero_badge            TEXT DEFAULT 'الإصدار الأول — متاح الآن';
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS hero_title            TEXT DEFAULT 'منزلك يستحق *مستوى* الفنادق الراقية';
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS hero_subtitle         TEXT DEFAULT 'دليل تدريبي احترافي يحوّل عاملتك المنزلية إلى خبيرة تنظيف — بمعايير خمس نجوم.';
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS hero_cta_text         TEXT DEFAULT 'اشترِ الآن';
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS pricing_cta_text      TEXT DEFAULT 'اشترِ الآن وحمّلي فوراً';
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS final_cta_title       TEXT DEFAULT 'ابدئي رحلتك نحو منزل بمستوى الفنادق اليوم';
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS final_cta_subtitle    TEXT DEFAULT 'ابدئي رحلتك نحو منزل بمستوى الفنادق مع رَوْنَق';
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS final_cta_button_text TEXT DEFAULT 'اشترِ الآن';
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS footer_cta_title      TEXT DEFAULT 'ابدئي بتحويل منزلك اليوم';
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS footer_cta_subtitle   TEXT DEFAULT 'دليل تنظيف احترافي بمعايير 5 نجوم — تحميل فوري';
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS stats_visible         BOOLEAN DEFAULT FALSE;
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS stats                 JSONB DEFAULT '[
  {"value":"٥","label":"فصول تدريبية"},
  {"value":"PDF","label":"تحميل فوري"},
  {"value":"KWD","label":"دفعة واحدة"},
  {"value":"٢٤/٧","label":"وصول دائم للدليل"}
]'::jsonb;
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS testimonials_visible  BOOLEAN DEFAULT FALSE;

-- 13.1b Branding + SEO — admin ▸ Website Settings ▸ Branding/SEO
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS logo_url         TEXT;
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS favicon_url      TEXT;
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS meta_title       TEXT DEFAULT 'رَوْنَق — دليل التنظيف الاحترافي';
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS meta_description TEXT DEFAULT 'دليل تدريبي احترافي يحوّل عاملتك المنزلية إلى خبيرة تنظيف بمعايير الفنادق الخمس نجوم. تحميل فوري بعد الدفع.';
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS meta_keywords    TEXT DEFAULT 'تنظيف منزلي, تدريب عاملات, دليل تنظيف, تنظيف احترافي, رونق, الكويت';
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS og_image_url     TEXT;
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS hero_image_url   TEXT;

-- 13.2 testimonials
CREATE TABLE IF NOT EXISTS public.testimonials (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name        TEXT NOT NULL,
  location    TEXT,
  image_url   TEXT,
  rating      INTEGER NOT NULL DEFAULT 5 CHECK (rating BETWEEN 1 AND 5),
  review_text TEXT NOT NULL,
  sort_order  INTEGER DEFAULT 0,
  is_active   BOOLEAN DEFAULT TRUE,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.testimonials ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "testimonials_read" ON public.testimonials;
CREATE POLICY "testimonials_read" ON public.testimonials FOR SELECT USING (is_active = TRUE);

-- WHERE NOT EXISTS, not ON CONFLICT DO NOTHING: id is a fresh random UUID
-- per row and nothing else here is UNIQUE, so there is no real conflict
-- target for ON CONFLICT to match — see the store_settings seed INSERT
-- above for the production incident this exact pattern caused. This only
-- seeds when the table is completely empty, safe on any number of re-runs.
INSERT INTO public.testimonials (name, location, rating, review_text, sort_order)
SELECT * FROM (VALUES
  ('أم ماجد',      'الكويت',  5, 'اشتريت الكتاب وأعطيته للعاملة. الأسبوع الأول كان فرقاً واضحاً.',            1),
  ('نورة العنزي',  'الرياض',  5, 'استخدمناه في تدريب موظفاتنا. وفّر وقت التدريب ورفع مستوى الخدمة.',          2),
  ('سارة الدوسري', 'البحرين', 4, 'القوائم الجاهزة للطباعة هي الأفضل — علّقتها في المطبخ والحمام.',            3)
) AS seed(name, location, rating, review_text, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM public.testimonials);

-- 13.3 faqs
CREATE TABLE IF NOT EXISTS public.faqs (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  question    TEXT NOT NULL,
  answer      TEXT NOT NULL,
  sort_order  INTEGER DEFAULT 0,
  is_active   BOOLEAN DEFAULT TRUE,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.faqs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "faqs_read" ON public.faqs;
CREATE POLICY "faqs_read" ON public.faqs FOR SELECT USING (is_active = TRUE);

-- WHERE NOT EXISTS — same reasoning as testimonials above.
INSERT INTO public.faqs (question, answer, sort_order)
SELECT * FROM (VALUES
  ('كيف أستلم الكتاب بعد الشراء؟',    'تحميل فوري — بعد الدفع تصلك رسالة برابط التحميل المباشر.',            1),
  ('هل يمكنني طباعة الكتاب؟',         'نعم، مصمم للطباعة. القوائم والجداول بتنسيق A4 جاهز.',                  2),
  ('هل يناسب كل أنواع المنازل؟',      'نعم، ليناسب الشقق والفلل بمختلف أحجامها في منطقة الخليج.',             3),
  ('هل هناك تحديثات مستقبلية؟',       'نعم، جميع التحديثات مجانية لمن اشترى النسخة الأولى.',                  4)
) AS seed(question, answer, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM public.faqs);

-- 13.4 features (solution / benefits grid)
CREATE TABLE IF NOT EXISTS public.features (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  icon        TEXT NOT NULL DEFAULT 'IconCircleCheck',
  title       TEXT NOT NULL,
  description TEXT NOT NULL,
  sort_order  INTEGER DEFAULT 0,
  is_active   BOOLEAN DEFAULT TRUE,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.features ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "features_read" ON public.features;
CREATE POLICY "features_read" ON public.features FOR SELECT USING (is_active = TRUE);

-- "تعليمات مصورة" (Illustrated Instructions) intentionally omitted — product doesn't include it
-- WHERE NOT EXISTS — same reasoning as testimonials above.
INSERT INTO public.features (icon, title, description, sort_order)
SELECT * FROM (VALUES
  ('IconStarFilled', 'معايير 5 نجوم',      'أسس التنظيف المستوحاة من الفنادق الراقية مُطبَّقة على بيئة المنزل', 1),
  ('IconCheck',      'قوائم تفتيش جاهزة',  'لكل غرفة قائمة منفصلة — لا شيء يُنسى، لا شيء يُهمل',                2),
  ('IconCalendar',   'جداول منظمة',        'يومية · أسبوعية · شهرية — جاهزة للطباعة والتطبيق فوراً',            3)
) AS seed(icon, title, description, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM public.features);

-- 13.5 comparison_rows
CREATE TABLE IF NOT EXISTS public.comparison_rows (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  label       TEXT NOT NULL,
  rwnk_has    BOOLEAN DEFAULT TRUE,
  others_has  BOOLEAN DEFAULT FALSE,
  sort_order  INTEGER DEFAULT 0,
  is_active   BOOLEAN DEFAULT TRUE,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.comparison_rows ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "comparison_rows_read" ON public.comparison_rows;
CREATE POLICY "comparison_rows_read" ON public.comparison_rows FOR SELECT USING (is_active = TRUE);

-- WHERE NOT EXISTS — same reasoning as testimonials above.
INSERT INTO public.comparison_rows (label, rwnk_has, others_has, sort_order)
SELECT * FROM (VALUES
  ('باللغة العربية',           TRUE, FALSE, 1),
  ('مستوى الفنادق',            TRUE, FALSE, 2),
  ('قوائم جاهزة للطباعة',      TRUE, FALSE, 3),
  ('تحديثات مجانية',           TRUE, FALSE, 4),
  ('دفعة واحدة',               TRUE, FALSE, 5)
) AS seed(label, rwnk_has, others_has, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM public.comparison_rows);

-- 13.6 pages — About / Terms / Privacy / Refund
CREATE TABLE IF NOT EXISTS public.pages (
  slug              TEXT PRIMARY KEY CHECK (slug IN ('about','terms','privacy','refund')),
  title             TEXT NOT NULL,
  meta_description  TEXT,
  content           TEXT NOT NULL,
  updated_at        TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.pages ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "pages_read" ON public.pages;
CREATE POLICY "pages_read" ON public.pages FOR SELECT USING (TRUE);

INSERT INTO public.pages (slug, title, meta_description, content) VALUES
('about', 'من نحن',
 'تعرّفي على قصة رَوْنَق ورسالتنا في رفع مستوى التنظيف المنزلي.',
 'رَوْنَق دليل تدريبي رقمي يهدف إلى رفع مستوى التنظيف المنزلي إلى معايير الفنادق الخمس نجوم.

نؤمن أن كل منزل يستحق العناية والدقة نفسها التي تحصل عليها أفخم الفنادق، دون الحاجة إلى خبرة سابقة أو تدريب مكلف.

فريقنا صمّم هذا الدليل بالتعاون مع خبراء تنظيف محترفين، ليكون مرجعاً عملياً وسهل التطبيق لأي عاملة منزلية أو ربة بيت في منطقة الخليج.'),

('terms', 'شروط الاستخدام',
 'الشروط والأحكام الخاصة باستخدام موقع وخدمات رَوْنَق.',
 'باستخدامك لموقع رَوْنَق وشراء منتجاتنا الرقمية، فإنك توافقين على الشروط التالية:

المنتج رقمي بالكامل (ملف PDF) ويُسلَّم فور إتمام الدفع عبر رابط تحميل آمن.

يُمنع إعادة بيع أو توزيع أو نشر محتوى الدليل دون إذن كتابي مسبق.

نحتفظ بحقنا في تحديث محتوى الدليل وأسعاره في أي وقت دون إشعار مسبق للمشتريات المستقبلية.

جميع المشتريات الحالية تحصل على التحديثات مجانًا مدى الحياة.'),

('privacy', 'سياسة الخصوصية',
 'كيف نجمع ونستخدم ونحمي بياناتك الشخصية في رَوْنَق.',
 'نحترم خصوصيتك ونلتزم بحماية بياناتك الشخصية.

نجمع فقط المعلومات الضرورية لإتمام عملية الشراء والتحميل: الاسم، البريد الإلكتروني، ورقم الهاتف عند توفره.

لا نشارك بياناتك مع أي طرف ثالث لأغراض تسويقية دون موافقتك الصريحة.

تُستخدم بيانات الدفع فقط عبر بوابات دفع آمنة ومعتمدة، ولا يتم تخزين بيانات البطاقات لدينا.

يمكنك طلب حذف بياناتك في أي وقت عبر التواصل معنا.'),

('refund', 'سياسة الاسترجاع',
 'سياسة الاسترجاع الخاصة بمنتجات رَوْنَق الرقمية.',
 'كتاب رَوْنَق منتج رقمي (PDF) يُسلَّم فور إتمام الدفع عبر رابط تحميل فوري.

نظراً لطبيعة المنتج الرقمي القابلة للتحميل الفوري، لا يمكن استرجاع المبلغ بعد إتمام عملية الشراء والتحميل.

إذا واجهتِ مشكلة تقنية في التحميل، أو تم خصم المبلغ منك أكثر من مرة عن طريق الخطأ، تواصلي معنا فوراً عبر البريد الإلكتروني أو واتساب مع ذكر رقم الفاتورة وسنساعدك في حل المشكلة.')
ON CONFLICT (slug) DO NOTHING;

-- ─────────────────────────────────────
-- 14. AUTH — auto-create/update profile on signup
-- register()/signUp() passes full_name + phone in user metadata;
-- keep the profile row in sync with it (insert on new user, update
-- full_name/phone if the auth user record changes later).
-- ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, phone)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'full_name', ''),
    NULLIF(NEW.raw_user_meta_data->>'phone', '')
  )
  ON CONFLICT (id) DO UPDATE SET
    full_name  = COALESCE(NULLIF(EXCLUDED.full_name, ''), public.profiles.full_name),
    phone      = COALESCE(EXCLUDED.phone, public.profiles.phone),
    updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS on_auth_user_updated ON auth.users;
CREATE TRIGGER on_auth_user_updated
  AFTER UPDATE ON auth.users
  FOR EACH ROW
  WHEN (NEW.raw_user_meta_data IS DISTINCT FROM OLD.raw_user_meta_data)
  EXECUTE FUNCTION public.handle_new_user();

-- ═══════════════════════════════════════════════════════════
-- 15. BILINGUAL DIGITAL PRODUCT — per-purchase book language +
-- two PDF files per product (Arabic / English)
--
-- NOTE ON APPLYING THIS MIGRATION: a previous audit of this exact project's
-- LIVE database found that earlier ALTER TABLE statements in this file
-- (paid_at/transaction_details above) were declared here but never actually
-- executed against production — PostgREST's REST API cannot run DDL, so
-- adding a statement to this file does NOT apply it by itself. This section
-- (and every ALTER/UPDATE below) MUST be run manually via the Supabase SQL
-- Editor before the bilingual feature will work in production. All
-- statements are idempotent (IF NOT EXISTS / WHERE ... IS NULL) and safe to
-- run multiple times.
-- ═══════════════════════════════════════════════════════════

-- 15.1 purchases.book_language — MOVED to section 3 (right after the
-- purchases table is created), not defined here. The user_library VIEW in
-- section 9 references p.book_language, and CREATE VIEW resolves column
-- references at creation time — on a fresh database, running this file
-- top-to-bottom, the ALTER TABLE used to still be down here in section 15,
-- AFTER section 9 already tried (and failed, 42703 "column does not exist")
-- to build the view against it. Every column a later section depends on
-- must be added at or before the earliest point it's referenced; see the
-- 15.1 block now living directly under the CREATE TABLE public.purchases
-- statement above for the actual ALTER TABLE / CONSTRAINT / backfill.

-- 15.2 products — one row supports both language files. Existing single-file
-- products keep working unmodified: file_path/version are untouched, and
-- file_path_ar is backfilled FROM the existing file_path so an old purchase
-- (book_language defaulted to 'ar' above) resolves to the exact same file it
-- always downloaded. file_path_en starts NULL until an admin uploads the
-- English PDF — the download route falls back to the Arabic file rather than
-- erroring if English is requested but not yet uploaded.
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS file_path_ar TEXT;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS file_path_en TEXT;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS version_ar   TEXT DEFAULT '1.0';
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS version_en   TEXT DEFAULT '1.0';
UPDATE public.products SET file_path_ar = file_path WHERE file_path_ar IS NULL AND file_path IS NOT NULL;
UPDATE public.products SET version_ar   = version   WHERE version_ar IS NULL   AND version   IS NOT NULL;

-- 15.3 Both language PDFs already uploaded directly to Storage (confirmed
-- live: products/books/rwnk-guide-ar.pdf and products/books/rwnk-guide-en.pdf
-- both exist, 4300099 and 3800606 bytes respectively) — but a direct Storage
-- upload does NOT go through /api/admin/product-file, so the products row
-- never learned these paths. This backfill wires them up in the same
-- migration run instead of requiring a redundant re-upload through the admin
-- panel purely to persist a path string. WHERE file_path_ar IS NULL / a
-- specific legacy value means an admin who has ALREADY used the upload UI to
-- set a different file (including replacing the one below with a newer
-- version) is never overwritten by this backfill.
UPDATE public.products SET file_path_ar = 'books/rwnk-guide-ar.pdf'
  WHERE file_path_ar IS NULL OR file_path_ar = 'books/rwnk-guide-v1.pdf';
UPDATE public.products SET file_path_en = 'books/rwnk-guide-en.pdf'
  WHERE file_path_en IS NULL;

-- 15.4 The legacy single-file column (file_path) still exists purely as the
-- pre-bilingual fallback for a database that predates this feature or a
-- request whose book_language couldn't be resolved. Repoint it at the
-- current Arabic file too — books/rwnk-guide-v1.pdf was removed from
-- Storage when the new files were uploaded (confirmed live: signing it
-- returns 404 Object Not Found), so leaving file_path pointed at it would
-- make every download fail with a storage error for any request that ever
-- falls through to this legacy column. This exact UPDATE was already applied
-- directly via the REST API during this audit (bypassing the need for DDL,
-- since it's a plain data write) — included here too so a fresh database
-- restored from this schema file ends up in the same correct state.
UPDATE public.products SET file_path = 'books/rwnk-guide-ar.pdf'
  WHERE file_path = 'books/rwnk-guide-v1.pdf';

-- ═══════════════════════════════════════════════════════════
-- 16. purchases.customer_name — optional, collected at checkout, shown
-- in the admin new-order notification email alongside email/amount/
-- language/date. Nullable and never required: this store has always been
-- guest-checkout-by-email-only, and gating checkout on a new required field
-- would be a bigger behavior change than "send a better admin email."
-- ═══════════════════════════════════════════════════════════
ALTER TABLE public.purchases ADD COLUMN IF NOT EXISTS customer_name TEXT;

-- ═══════════════════════════════════════════════════════════
-- 17. store_settings.email — support/contact address shown in the purchase
-- confirmation email and used as the admin new-order notification
-- recipient. Moved off the retired hello@rwnk.co to the verified
-- info@rwnak.net address (same domain EMAIL_FROM already sends from). WHERE
-- email = the old address only: an admin who already customized this field
-- to something else is never overwritten. Also applied directly to the live
-- row via the REST API during this change, same as the file_path_ar/en
-- backfill above — included here too so a fresh database restored from this
-- schema file ends up in the same correct state.
-- ═══════════════════════════════════════════════════════════
UPDATE public.store_settings SET email = 'info@rwnak.net' WHERE email = 'hello@rwnk.co';

-- ═══════════════════════════════════════════════════════════
-- 18. BOOK LANGUAGES — dynamic, admin-managed replacement for the
-- hardcoded ar/en pair above. The admin can add/disable/remove languages
-- (French, Spanish, Turkish, ...) from the dashboard with no code change.
-- book_languages.language_code is the single source of truth every other
-- layer (checkout, download, email) resolves against; products.file_path_ar
-- /file_path_en from §15 are NOT removed — they remain the pre-bilingual /
-- pre-this-migration fallback for 'ar'/'en' specifically (see
-- resolveBookLanguageFile in src/lib/download-resolver.ts), exactly as §15
-- itself preserved the original single-file_path column as ITS fallback.
-- ═══════════════════════════════════════════════════════════

-- 18.1 Table. language_code is constrained to lowercase ascii (2-10 chars)
-- since it is used verbatim as a Storage path segment (books/{code}/...) —
-- this rules out path traversal ('..', '/') and accidental whitespace/case
-- duplicates ('EN' vs 'en') at the database level, not just in the admin API.
CREATE TABLE IF NOT EXISTS public.book_languages (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  language_code TEXT NOT NULL UNIQUE CHECK (language_code ~ '^[a-z]{2,10}$'),
  name_ar     TEXT NOT NULL,
  name_en     TEXT NOT NULL,
  file_path   TEXT,
  file_name   TEXT,
  file_size   BIGINT,
  mime_type   TEXT DEFAULT 'application/pdf',
  is_active   BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_book_languages_active ON public.book_languages(is_active);

ALTER TABLE public.book_languages ENABLE ROW LEVEL SECURITY;
-- Public can read only active languages (checkout's language picker) — same
-- pattern as testimonials/faqs/features above. All writes (admin create/
-- update/delete/upload) go through the service-role client, same as
-- discount_codes, bypassing RLS entirely — there is no client-writable path.
DROP POLICY IF EXISTS "book_languages_read" ON public.book_languages;
CREATE POLICY "book_languages_read" ON public.book_languages FOR SELECT USING (is_active = TRUE);

DROP TRIGGER IF EXISTS book_languages_updated_at ON public.book_languages;
CREATE TRIGGER book_languages_updated_at BEFORE UPDATE ON public.book_languages FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 18.2 Backfill 'ar'/'en' from the existing bilingual product columns (§15)
-- so this migration never breaks a single existing purchase: every purchase
-- row already has book_language IN ('ar','en') (enforced by the CHECK this
-- section is about to replace), and both codes must already exist in
-- book_languages before the FK below is added. ON CONFLICT (language_code)
-- DO NOTHING is safe here (unlike the store_settings seed elsewhere in this
-- file) because language_code has a REAL unique constraint to conflict
-- against — re-running this is a true no-op once the row exists, it will
-- never duplicate.
INSERT INTO public.book_languages (language_code, name_ar, name_en, file_path, file_name, mime_type, is_active, sort_order)
SELECT 'ar', 'العربية', 'Arabic',
       COALESCE(pr.file_path_ar, pr.file_path),
       CASE WHEN COALESCE(pr.file_path_ar, pr.file_path) IS NOT NULL
            THEN split_part(COALESCE(pr.file_path_ar, pr.file_path), '/', -1) END,
       'application/pdf', TRUE, 1
FROM public.products pr
ORDER BY pr.created_at ASC LIMIT 1
ON CONFLICT (language_code) DO NOTHING;

INSERT INTO public.book_languages (language_code, name_ar, name_en, file_path, file_name, mime_type, is_active, sort_order)
SELECT 'en', 'الإنجليزية', 'English',
       pr.file_path_en,
       CASE WHEN pr.file_path_en IS NOT NULL THEN split_part(pr.file_path_en, '/', -1) END,
       'application/pdf', (pr.file_path_en IS NOT NULL), 2
FROM public.products pr
ORDER BY pr.created_at ASC LIMIT 1
ON CONFLICT (language_code) DO NOTHING;

-- Defensive: if public.products has no rows at all (should never happen —
-- it's seeded in §2 — but this migration must not silently skip creating
-- 'ar'/'en' if it somehow does), fall back to inserting them with no file yet.
INSERT INTO public.book_languages (language_code, name_ar, name_en, is_active, sort_order)
VALUES ('ar', 'العربية', 'Arabic', TRUE, 1)
ON CONFLICT (language_code) DO NOTHING;
INSERT INTO public.book_languages (language_code, name_ar, name_en, is_active, sort_order)
VALUES ('en', 'الإنجليزية', 'English', FALSE, 2)
ON CONFLICT (language_code) DO NOTHING;

-- 18.3 purchases.book_language: replace the hardcoded CHECK (ar,en) — which
-- is exactly the hardcoding this feature exists to remove — with a FOREIGN
-- KEY against book_languages(language_code). This is deliberately not just
-- "remove the check": a FK gives two things a bare CHECK never could —
-- (a) any new language the admin adds in the dashboard is immediately a
-- valid book_language with zero migration, and (b) ON DELETE RESTRICT makes
-- "a language with existing purchases cannot be deleted" (§12 of the spec)
-- an actual database guarantee, not just an API-layer check that a future
-- code change could accidentally bypass.
ALTER TABLE public.purchases DROP CONSTRAINT IF EXISTS purchases_book_language_check;
ALTER TABLE public.purchases DROP CONSTRAINT IF EXISTS purchases_book_language_fkey;
ALTER TABLE public.purchases ADD CONSTRAINT purchases_book_language_fkey
  FOREIGN KEY (book_language) REFERENCES public.book_languages(language_code) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_purchases_book_language ON public.purchases(book_language);

-- ═══════════════════════════════════════════════════════════
-- 19. ADMIN STAFF — role-based admin access + email invitations.
--
-- Replaces trusting Supabase Auth user_metadata/app_metadata.role (what
-- requireAdmin()/src/proxy.ts checked before this table existed) with a
-- dedicated, service-role-only table as the actual single source of truth
-- for "who is an admin and what can they do." This is a real security fix,
-- not just a feature add: the user_metadata half of that old check is
-- CLIENT-WRITABLE — any signed-in customer could call
-- supabase.auth.updateUser({ data: { role: 'admin' } }) from their own
-- browser and pass it. A live audit of this project (via the Supabase Auth
-- admin API) found nobody has actually done this — exactly one account has
-- any admin-ish signal at all, and it's the legitimate owner — but the
-- check is removed regardless; it was never a legitimate access grant.
-- ═══════════════════════════════════════════════════════════

-- 19.1 admin_users — one row per Supabase Auth user who has dashboard
-- access. role is checked server-side on every /api/admin/* request
-- (src/lib/admin-roles.ts) — never inferred from anything the client sends.
CREATE TABLE IF NOT EXISTS public.admin_users (
  id          UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email       TEXT NOT NULL,
  full_name   TEXT,
  role        TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('super_admin','admin','staff')),
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  invited_by  UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
-- No client access at all, in either direction — every read/write goes
-- through /api/admin/staff/* using the service-role client (same pattern as
-- discount_codes in §12). RLS enabled with zero permissive policies already
-- denies anon/authenticated by default; this explicit FALSE policy just
-- makes that intent unmistakable on inspection, same as discount_codes'
-- own "codes_admin_only" policy.
DROP POLICY IF EXISTS "admin_users_no_access" ON public.admin_users;
CREATE POLICY "admin_users_no_access" ON public.admin_users FOR ALL USING (FALSE);

DROP TRIGGER IF EXISTS admin_users_updated_at ON public.admin_users;
CREATE TRIGGER admin_users_updated_at BEFORE UPDATE ON public.admin_users FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 19.2 admin_invitations — a pending, single-use, time-limited invite to
-- become an admin_users row. Only 'admin'/'staff' are invitable — there is
-- exactly one super_admin (the store owner, bootstrapped in §19.3) and this
-- flow never creates a second one. token_hash stores SHA-256 of the raw
-- token the invitee actually receives by email; the raw token itself is
-- never persisted anywhere.
CREATE TABLE IF NOT EXISTS public.admin_invitations (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  email       TEXT NOT NULL,
  name        TEXT,
  role        TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('admin','staff')),
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  revoked_at  TIMESTAMPTZ,
  invited_by  UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_invitations_email ON public.admin_invitations(email);

ALTER TABLE public.admin_invitations ENABLE ROW LEVEL SECURITY;
-- Same reasoning as admin_users — token hashes must never be reachable
-- through a client-side query. Acceptance works by the CLIENT holding the
-- unguessable raw token (received only via the invitation email) and
-- POSTing it to /api/admin/invite/accept, which hashes and looks it up with
-- the service-role key — never a direct table read of any kind.
DROP POLICY IF EXISTS "admin_invitations_no_access" ON public.admin_invitations;
CREATE POLICY "admin_invitations_no_access" ON public.admin_invitations FOR ALL USING (FALSE);

-- 19.3 Bootstrap: preserve the CURRENT admin as super_admin, identified by
-- this project's existing, already-deployed ADMIN_EMAIL env var — the exact
-- same email requireAdmin()/src/proxy.ts have trusted since before this
-- table existed. Confirmed during this audit that exactly one account in
-- this project has any admin-ish signal at all, and it is this one.
-- ON CONFLICT means this is safe to re-run, and this NEVER demotes a
-- different super_admin that a later admin might promote by hand — it only
-- ever (re-)grants super_admin to this one specific, already-trusted email.
INSERT INTO public.admin_users (id, email, full_name, role, is_active)
SELECT u.id, u.email, COALESCE(u.raw_user_meta_data->>'full_name', ''), 'super_admin', TRUE
FROM auth.users u
WHERE u.email = 'm0osa.des00@gmail.com'
ON CONFLICT (id) DO UPDATE SET role = 'super_admin', is_active = TRUE;
-- 20. Server-only download and discount hardening (see migrations).
-- Server-only RPCs: preserve the trusted server path, deny direct client calls.
REVOKE EXECUTE ON FUNCTION public.record_download(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.use_discount_code(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_download(uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.use_discount_code(text) TO service_role;
ALTER FUNCTION public.record_download(uuid, uuid, text, text) SECURITY INVOKER;
ALTER FUNCTION public.use_discount_code(text) SECURITY INVOKER;

-- All references in these existing functions are schema-qualified.
ALTER FUNCTION public.record_download(uuid, uuid, text, text) SET search_path = '';
ALTER FUNCTION public.use_discount_code(text) SET search_path = '';
ALTER FUNCTION public.get_purchase_by_email(text, uuid) SET search_path = '';
ALTER FUNCTION public.apply_discount_code(text, numeric) SET search_path = '';
ALTER FUNCTION public.handle_new_user() SET search_path = '';
ALTER FUNCTION public.generate_invoice_number() SET search_path = '';
ALTER FUNCTION public.set_updated_at() SET search_path = '';
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

-- Storage signing happens first in the server route. This single transaction
-- then consumes the token and quota together; no customer rows are backfilled.
CREATE OR REPLACE FUNCTION public.consume_download_token(p_token text)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_token public.download_tokens%ROWTYPE;
  v_purchase public.purchases%ROWTYPE;
BEGIN
  SELECT * INTO v_token FROM public.download_tokens WHERE token = p_token FOR UPDATE;
  IF NOT FOUND OR v_token.used_at IS NOT NULL OR v_token.expires_at IS NULL
     OR v_token.expires_at <= clock_timestamp() THEN
    RETURN 'invalid_token';
  END IF;
  SELECT * INTO v_purchase FROM public.purchases WHERE id = v_token.purchase_id FOR UPDATE;
  IF NOT FOUND OR v_purchase.status IS DISTINCT FROM 'completed' THEN
    RETURN 'invalid_token';
  END IF;
  IF v_purchase.downloads_limit IS NULL OR v_purchase.downloads_used IS NULL
     OR v_purchase.downloads_used >= v_purchase.downloads_limit THEN
    RETURN 'limit_reached';
  END IF;
  UPDATE public.purchases SET downloads_used = downloads_used + 1 WHERE id = v_purchase.id;
  UPDATE public.download_tokens SET used_at = clock_timestamp() WHERE id = v_token.id;
  INSERT INTO public.downloads(purchase_id, user_id, ip_address, user_agent)
  VALUES (v_purchase.id, v_token.user_id, NULL, NULL);
  RETURN 'ok';
END;
$$;
REVOKE EXECUTE ON FUNCTION public.consume_download_token(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_download_token(text) TO service_role;

DROP POLICY IF EXISTS products_purchased_read ON public.products;
-- Read library views as the caller, so purchases' ownership RLS applies.
-- Keep past buyers able to see their product even if it is later disabled.
CREATE POLICY products_purchased_read ON public.products FOR SELECT TO authenticated
USING (EXISTS (
  SELECT 1 FROM public.purchases p
  WHERE p.product_id = products.id AND p.user_id = (SELECT auth.uid()) AND p.status = 'completed'
));
ALTER VIEW public.user_library SET (security_invoker = true);
ALTER VIEW public.user_purchases SET (security_invoker = true);
REVOKE ALL ON public.user_library, public.user_purchases FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.user_library, public.user_purchases FROM authenticated;
GRANT SELECT ON public.user_library, public.user_purchases TO authenticated;
-- Only the trusted server queries a guest purchase or calculates discounts.
REVOKE EXECUTE ON FUNCTION public.get_purchase_by_email(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.apply_discount_code(text, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_purchase_by_email(text, uuid), public.apply_discount_code(text, numeric) TO service_role;
ALTER FUNCTION public.get_purchase_by_email(text, uuid) SECURITY INVOKER;
ALTER FUNCTION public.apply_discount_code(text, numeric) SECURITY INVOKER;

-- §25: Explicit policy acknowledgement and verified newsletter capture (2026-10-19).
-- Do not backfill historical customers or import purchase emails into marketing.
alter table public.purchases add column if not exists policy_version text;
alter table public.purchases add column if not exists policy_accepted_at timestamptz;
create table if not exists public.policy_consents (
  id uuid primary key default gen_random_uuid(),
  email text,
  source text not null check (source in ('register','google_register')),
  policy_version text not null,
  accepted_at timestamptz not null default now(),
  user_id uuid,
  verified_at timestamptz
);
alter table public.policy_consents enable row level security;
revoke all on public.policy_consents from public, anon, authenticated;
grant select, insert, update on public.policy_consents to service_role;
create table if not exists public.newsletter_signups (
  id uuid primary key default gen_random_uuid(),
  email text not null check (length(email) <= 254),
  token_hash text not null unique,
  status text not null default 'pending' check (status in ('pending','confirming','confirmed','send_failed')),
  consent_version text not null,
  consent_text text not null,
  source text not null,
  requested_at timestamptz not null default now(),
  expires_at timestamptz not null,
  confirmed_at timestamptz
);
alter table public.newsletter_signups enable row level security;
revoke all on public.newsletter_signups from public, anon, authenticated;
grant select, insert, update on public.newsletter_signups to service_role;
create index if not exists newsletter_signups_requested_at_idx on public.newsletter_signups (requested_at);

alter table public.newsletter_signups add column if not exists confirmation_started_at timestamptz;

-- §26: Mailing list managed inside Rwnak; no provider contact-management credential.
alter table public.newsletter_signups add column if not exists unsubscribed_at timestamptz;
create table if not exists public.newsletter_members (
  email text primary key,
  signup_id uuid not null references public.newsletter_signups(id),
  confirmed_at timestamptz not null,
  unsubscribed_at timestamptz
);
alter table public.newsletter_members enable row level security;
revoke all on public.newsletter_members from public, anon, authenticated;
grant select, insert, update on public.newsletter_members to service_role;
create index if not exists newsletter_members_active_date_idx on public.newsletter_members (confirmed_at desc) where unsubscribed_at is null;

create or replace function public.confirm_newsletter_signup(p_hash text)
returns boolean language plpgsql security invoker set search_path = public, pg_temp as $$
declare r public.newsletter_signups%rowtype;
begin
  select * into r from public.newsletter_signups where token_hash = p_hash;
  if not found then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(r.email, 74219));
  select * into r from public.newsletter_signups where token_hash = p_hash for update;
  if r.unsubscribed_at is not null then return false; end if;
  if r.status = 'confirmed' then return true; end if;
  if r.status not in ('pending','confirming') or r.expires_at <= now() then return false; end if;
  insert into public.newsletter_members(email, signup_id, confirmed_at, unsubscribed_at)
    values (r.email, r.id, now(), null)
    on conflict (email) do update set signup_id = excluded.signup_id, confirmed_at = excluded.confirmed_at, unsubscribed_at = null;
  update public.newsletter_signups set status = 'confirmed', confirmed_at = now() where id = r.id;
  return true;
end;
$$;
revoke all on function public.confirm_newsletter_signup(text) from public, anon, authenticated;
grant execute on function public.confirm_newsletter_signup(text) to service_role;

create or replace function public.unsubscribe_newsletter(p_id uuid)
returns boolean language plpgsql security invoker set search_path = public, pg_temp as $$
declare target_email text;
begin
  select email into target_email from public.newsletter_signups where id = p_id;
  if not found then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(target_email, 74219));
  update public.newsletter_members set unsubscribed_at = now() where email = target_email;
  update public.newsletter_signups set unsubscribed_at = now() where email = target_email and unsubscribed_at is null;
  return true;
end;
$$;
revoke all on function public.unsubscribe_newsletter(uuid) from public, anon, authenticated;
grant execute on function public.unsubscribe_newsletter(uuid) to service_role;

-- Requested checkout method, owned by the reserved attempt on this row.
-- Separate from payment_method, which the callback updates from the gateway.
ALTER TABLE public.purchases ADD COLUMN IF NOT EXISTS method TEXT
  CONSTRAINT purchases_method_check CHECK (method IN ('kn', 'vm', 'ap'));
