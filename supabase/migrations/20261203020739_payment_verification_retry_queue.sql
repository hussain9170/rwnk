-- Additive, service-only queue. Existing five-minute protected retry clock
-- invokes the compatible application worker after deployment.
SET LOCAL lock_timeout = '3s';
CREATE TABLE public.payment_verification_retries (
  purchase_id uuid PRIMARY KEY REFERENCES public.purchases(id) ON DELETE CASCADE,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 12),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  checked_at timestamptz,
  stopped_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.payment_verification_retries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_verification_retries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payment_verification_retries TO service_role;
CREATE INDEX payment_verification_retry_due ON public.payment_verification_retries(next_attempt_at) WHERE stopped_at IS NULL;
CREATE OR REPLACE FUNCTION public.claim_payment_verifications()
RETURNS SETOF public.payment_verification_retries
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $function$
BEGIN
  INSERT INTO public.payment_verification_retries(purchase_id)
    SELECT p.id FROM public.purchases p
    WHERE p.status='pending' AND p.payment_ref ~ '^[0-9]+$'
      AND p.created_at > now()-interval '24 hours'
    ON CONFLICT (purchase_id) DO NOTHING;
  UPDATE public.payment_verification_retries q
    SET stopped_at=now(),last_error=coalesce(q.last_error,'verification_expired')
    FROM public.purchases p
    WHERE p.id=q.purchase_id AND p.status='pending' AND q.stopped_at IS NULL
      AND (q.lease_until IS NULL OR q.lease_until<now())
      AND (q.attempts>=12 OR p.created_at<=now()-interval '24 hours');
  RETURN QUERY
    UPDATE public.payment_verification_retries q
    SET attempts=q.attempts+1,lease_until=now()+interval '2 minutes',
        next_attempt_at=now()+make_interval(secs=>least(3600,300*power(2,q.attempts)::integer))
    WHERE q.purchase_id IN (
      SELECT r.purchase_id FROM public.payment_verification_retries r
      JOIN public.purchases p ON p.id=r.purchase_id
      WHERE p.status='pending' AND p.payment_ref ~ '^[0-9]+$'
        AND p.created_at>now()-interval '24 hours' AND r.attempts<12
        AND r.stopped_at IS NULL AND r.next_attempt_at<=now()
        AND (r.lease_until IS NULL OR r.lease_until<now())
      ORDER BY r.next_attempt_at,r.created_at,r.purchase_id
      LIMIT 3 FOR UPDATE OF r SKIP LOCKED
    ) RETURNING q.*;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.claim_payment_verifications() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_payment_verifications() TO service_role;
