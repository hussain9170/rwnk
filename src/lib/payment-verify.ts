// Pure decision logic for payment verification/finalization — no network or
// database I/O in this file on purpose, so the exact branching used in
// /api/payment/callback can be unit tested without mocking fetch/Supabase.
// See scripts/test-payment-verify.mjs.

export type GatewayStatus = 'completed' | 'failed' | 'pending'

export interface MyFatoorahTransaction {
  TransactionDate: string
  TransactionStatus: string
  PaymentGateway?: string
}

export interface MyFatoorahVerdict {
  status: GatewayStatus
  reference: string | null
  paymentMethod: string | null
}

// MyFatoorah's InvoiceStatus is only ever 'Paid' or 'Pending' — a failed or
// cancelled attempt still reports 'Pending' at the invoice level. The real
// outcome has to be read off the most recent entry in InvoiceTransactions.
//
// Status strings are compared case-insensitively on purpose: MyFatoorah's
// own documentation is inconsistent about casing between API surfaces (the
// v2 GetPaymentStatus REST endpoint used here documents PascalCase — "Paid",
// "Failed", "Canceled" — while their newer Webhook V2 payloads and v3 API
// use UPPERCASE — "PAID", "FAILED", "CANCELED"). A strict, case-sensitive
// '===' against one exact casing is exactly the kind of thing that silently
// turns a genuinely successful payment into "not completed" the moment
// MyFatoorah changes casing on either surface — so normalize before
// comparing instead of trusting one fixed casing to never drift.
export function deriveMyFatoorahVerdict(data: {
  CustomerReference?: string | null
  UserDefinedField?: string | null
  InvoiceStatus?: string
  InvoiceTransactions?: MyFatoorahTransaction[]
} | null | undefined): MyFatoorahVerdict {
  const reference = data?.CustomerReference ?? data?.UserDefinedField ?? null
  const invoiceStatus = (data?.InvoiceStatus ?? '').toLowerCase()
  const transactions = data?.InvoiceTransactions ?? []
  const latest = [...transactions].sort(
    (a, b) => new Date(b.TransactionDate).getTime() - new Date(a.TransactionDate).getTime()
  )[0]
  const latestStatus = (latest?.TransactionStatus ?? '').toLowerCase()

  let status: GatewayStatus = 'pending'
  if (invoiceStatus === 'paid') status = 'completed'
  else if (latest && ['failed', 'canceled', 'cancelled', 'declined'].includes(latestStatus)) status = 'failed'

  return { status, reference, paymentMethod: latest?.PaymentGateway ?? null }
}

export interface FinalizeUpdate {
  status: GatewayStatus
  paid_at?: string
  payment_method?: string
  transaction_details?: any
}

export interface FinalizeDecision {
  action: 'skip_already_final' | 'reject_mismatch' | 'wait_pending' | 'apply_update'
  resultStatus: GatewayStatus
  update?: FinalizeUpdate
}

// Given the purchase's CURRENT status (as last read from the DB) and the
// gateway's live verdict, decide what — if anything — should happen. Kept
// separate from the DB write so retries/duplicate callbacks/webhooks are
// provably idempotent: once a purchase is 'completed'/'failed'/'refunded',
// every subsequent call for it is a no-op here, regardless of how many
// times the gateway calls back. Final safety against a race between two
// concurrent calls that both read 'pending' is the `.eq('status','pending')`
// compare-and-swap on the actual UPDATE statement in the route — only one of
// them can ever actually flip the row.
export function decideFinalize(
  currentPurchaseStatus: string,
  gateway: { status: GatewayStatus; matchesPurchase: boolean; paymentMethod: string | null; raw: any },
  now: () => string = () => new Date().toISOString()
): FinalizeDecision {
  if (currentPurchaseStatus === 'completed') return { action: 'skip_already_final', resultStatus: 'completed' }

  if (currentPurchaseStatus === 'refunded')  return { action: 'skip_already_final', resultStatus: 'completed' }

  if (!gateway.matchesPurchase) return { action: 'reject_mismatch', resultStatus: 'pending' }
  if (gateway.status === 'pending') return { action: 'wait_pending', resultStatus: 'pending' }

  const update: FinalizeUpdate = { status: gateway.status }
  if (gateway.status === 'completed') {
    update.paid_at = now()
    if (gateway.paymentMethod) update.payment_method = gateway.paymentMethod
    update.transaction_details = gateway.raw ?? null
  }
  return { action: 'apply_update', resultStatus: gateway.status, update }
}

export type CallbackDestination = 'success' | 'pending' | 'failed'

// Single source of truth for "where does the customer's browser go after
// the gateway redirect" — used by /api/payment/callback's GET handler so
// this mapping is exercised by the same unit tests that cover
// deriveMyFatoorahVerdict/decideFinalize, instead of living only as inline
// if/else in the route (where a future edit could silently reintroduce the
// exact bug this fixes: collapsing 'pending' into the same "failed, bounce
// to checkout" branch as a genuinely declined/cancelled payment). A
// 'pending' result — settlement not yet confirmed, NOT a decline — must
// never be indistinguishable from 'failed' at this layer.
//
// 'success' → /success, the delivery page (order summary, cover, instant
// download button, works fully for a signed-out guest). It is NOT /library
// directly — auto-login is attempted on top of this so the customer often
// lands already authenticated, but /success never depends on that
// succeeding. /library remains the permanent archive the customer can
// return to any time after this first delivery.
export function resultStatusToDestination(status: GatewayStatus): CallbackDestination {
  if (status === 'completed') return 'success'
  if (status === 'pending') return 'pending'
  return 'failed'
}

// Extracts the purchaseId (the value we set as CustomerReference/
// UserDefinedField at SendPayment time) from a MyFatoorah Webhook V2
// payload: { Event: {...}, Data: { Invoice: { Id, Status, Reference,
// UserDefinedField, ExternalIdentifier, MetaData:{...} }, ... } }.
//
// Data.Invoice.ExternalIdentifier is checked FIRST — confirmed against the
// official docs' own raw example payload
// (docs.myfatoorah.com/docs/webhook-v2-payment-status-data-model): in that
// example, ExternalIdentifier carries the merchant reference while
// UserDefinedField is an EMPTY STRING on the very same invoice. An earlier
// version of this code read UserDefinedField first — which resolves to ""
// (falsy, but NOT null/undefined, so `??` does not fall through to the next
// field) for every real Webhook V2 delivery, meaning every real webhook
// 400'd as "missing reference" and was silently dropped. The remaining
// fields are kept purely as a fallback chain for older/legacy or
// differently-shaped payloads — they are not the primary, confirmed path.
export function extractMyFatoorahWebhookPurchaseId(body: any): string | undefined {
  return (
    body?.Data?.Invoice?.ExternalIdentifier ||
    body?.Data?.Invoice?.UserDefinedField ||
    body?.Data?.Invoice?.CustomerReference ||
    body?.UserDefinedField ||
    body?.CustomerReference ||
    undefined
  )
}

// v2 GetPaymentStatus: InvoiceValue is in the merchant account's base
// currency; InvoiceDisplayValue is e.g. "5.000 KD". This storefront creates
// KWD invoices only. Require BOTH amounts to match the stored order in fils.
// Never compare PaidCurrencyValue or DueDeposit: FX/fees can change them.
// https://docs.myfatoorah.com/docs/get-payment-status
export function matchesMyFatoorahInvoiceAmount(
  data: { InvoiceValue?: unknown; InvoiceDisplayValue?: unknown } | null | undefined,
  purchase: { amount?: unknown; currency?: unknown },
): boolean {
  const currency = typeof purchase.currency === 'string' ? purchase.currency.trim().toUpperCase() : ''
  if (currency !== 'KWD') return false
  const fils = (value: unknown): number | null => {
    if (typeof value !== 'number' && typeof value !== 'string') return null
    const text = String(value).trim()
    if (!/^\d+(?:\.\d{1,3})?$/.test(text)) return null
    const [whole, fraction = ''] = text.split('.')
    const result = Number(whole) * 1000 + Number(fraction.padEnd(3, '0'))
    return Number.isSafeInteger(result) && result > 0 ? result : null
  }
  const expected = fils(purchase.amount)
  if (expected === null || fils(data?.InvoiceValue) !== expected) return false
  if (typeof data?.InvoiceDisplayValue !== 'string') return false
  const display = data.InvoiceDisplayValue.trim().match(/^(\d+(?:\.\d{1,3})?)\s+(KD|KWD)$/i)
  return !!display && fils(display[1]) === expected
}
