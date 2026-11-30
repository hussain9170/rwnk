-- The purchase row already owns the reserved payment attempt/reference.
-- Keep the requested method separate from payment_method (gateway-confirmed).
-- Nullable, no default/backfill: existing and legacy attempts remain NULL.
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.purchases ADD COLUMN IF NOT EXISTS method TEXT
  CONSTRAINT purchases_method_check CHECK (method IN ('kn', 'vm', 'ap'));
