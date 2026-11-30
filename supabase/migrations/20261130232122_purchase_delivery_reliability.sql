-- Additive queue diagnostics; old payloads and idempotency keys stay intact.
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.purchase_email_outbox ADD COLUMN IF NOT EXISTS stopped_at timestamptz;
ALTER TABLE public.purchase_email_outbox ADD COLUMN IF NOT EXISTS provider_id text;
CREATE OR REPLACE FUNCTION public.claim_purchase_emails(p_purchase_id uuid DEFAULT NULL)
RETURNS SETOF public.purchase_email_outbox
LANGUAGE sql SET search_path = '' AS $function$
  UPDATE public.purchase_email_outbox o SET lease_until=now()+interval '2 minutes',
    attempts=attempts+1, first_attempt_at=coalesce(first_attempt_at,now())
  WHERE o.purchase_id IN (
    SELECT q.purchase_id FROM public.purchase_email_outbox q
    JOIN public.purchases p ON p.id=q.purchase_id AND p.status='completed'
    WHERE q.sent_at IS NULL AND q.stopped_at IS NULL AND q.attempts<5
      AND q.next_attempt_at<=now()
      AND (q.first_attempt_at IS NULL OR q.first_attempt_at>now()-interval '23 hours')
      AND (q.lease_until IS NULL OR q.lease_until<now())
      AND (p_purchase_id IS NULL OR q.purchase_id=p_purchase_id)
    ORDER BY q.created_at LIMIT 3 FOR UPDATE OF q SKIP LOCKED
  ) RETURNING o.*;
$function$;
REVOKE EXECUTE ON FUNCTION public.claim_purchase_emails(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_purchase_emails(uuid) TO service_role;

-- Independent retry clock, with a dedicated credential provisioned in Vault
-- and Vercel before activation. No gateway/payment creation runs on this job.
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
CREATE SCHEMA IF NOT EXISTS rwnak_internal;
REVOKE ALL ON SCHEMA rwnak_internal FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION rwnak_internal.queue_purchase_email_retry()
RETURNS bigint LANGUAGE plpgsql SET search_path = '' AS $function$
DECLARE retry_secret text; request_id bigint;
BEGIN
  SELECT decrypted_secret INTO retry_secret FROM vault.decrypted_secrets
    WHERE name='rwnak_purchase_retry' LIMIT 1;
  IF retry_secret IS NULL THEN RAISE EXCEPTION 'purchase retry credential missing'; END IF;
  SELECT net.http_get(
    url:='https://www.rwnak.net/api/cron/purchase-emails',
    headers:=jsonb_build_object('Authorization','Bearer '||retry_secret),
    timeout_milliseconds:=55000
  ) INTO request_id;
  RETURN request_id;
END;
$function$;
REVOKE ALL ON FUNCTION rwnak_internal.queue_purchase_email_retry() FROM PUBLIC, anon, authenticated;
SELECT cron.schedule('rwnak-purchase-email-retry','*/5 * * * *','SELECT rwnak_internal.queue_purchase_email_retry();');
-- Activate only after the compatible application deployment is READY.
SELECT cron.alter_job((SELECT jobid FROM cron.job WHERE jobname='rwnak-purchase-email-retry'), active:=false);

-- Match the advertised PDF limit on direct Storage uploads as well.
UPDATE storage.buckets SET file_size_limit=52428800, allowed_mime_types=ARRAY['application/pdf'] WHERE id='products';
CREATE OR REPLACE FUNCTION public.replace_product_pdf(p_product_id uuid, p_language text, p_path text, p_version text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $function$
DECLARE file_meta jsonb;
BEGIN
  IF p_language NOT IN ('ar','en') OR p_path NOT LIKE 'books/'||p_language||'/%.pdf' THEN
    RAISE EXCEPTION 'invalid_language_file';
  END IF;
  SELECT metadata INTO file_meta FROM storage.objects WHERE bucket_id='products' AND name=p_path;
  IF file_meta IS NULL OR coalesce((file_meta->>'size')::bigint,0)<=0 OR (file_meta->>'size')::bigint>52428800
    OR coalesce(file_meta->>'mimetype','')<>'application/pdf' THEN RAISE EXCEPTION 'file_not_ready'; END IF;
  UPDATE public.book_languages SET file_path=p_path, file_name=split_part(p_path,'/',3),
    file_size=(file_meta->>'size')::bigint, mime_type='application/pdf'
    WHERE language_code=p_language;
  IF NOT FOUND THEN RAISE EXCEPTION 'language_missing'; END IF;
  IF p_language='ar' THEN UPDATE public.products SET file_path_ar=p_path,version_ar=p_version WHERE id=p_product_id;
  ELSE UPDATE public.products SET file_path_en=p_path,version_en=p_version WHERE id=p_product_id; END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'product_missing'; END IF;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.replace_product_pdf(uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.replace_product_pdf(uuid,text,text,text) TO service_role;
