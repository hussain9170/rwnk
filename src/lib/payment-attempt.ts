import { randomUUID } from 'node:crypto'
import type { PaymentMethod } from './payment-method'

// Reserve the existing purchase row atomically before contacting the gateway.
// Never expire/reclaim an ambiguous attempt: that could create a second invoice.
export async function reservePaymentAttempt(sb: any, purchaseId: string, method: PaymentMethod | null = null) {
  const claim = `creating:${randomUUID()}`
  const { data, error } = await sb.from('purchases').update({ payment_ref: claim, method })
    .eq('id', purchaseId).eq('status', 'pending').is('payment_ref', null).select('id').maybeSingle()
  if (error) return { state: 'error' as const }
  if (data) return { state: 'claimed' as const, claim }
  const { data: existing, error: readError } = await sb.from('purchases').select('status,payment_ref,transaction_details,method').eq('id', purchaseId).single()
  if (readError) return { state: 'error' as const }
  if (existing?.status === 'pending' && (existing.method ?? null) !== method) return { state: 'method_mismatch' as const }
  const details = existing?.transaction_details
  if (existing?.status === 'pending' && details?.checkout_invoice_id === existing.payment_ref && typeof details?.checkout_payment_url === 'string') {
    return { state: 'ready' as const, url: details.checkout_payment_url, invoiceId: existing.payment_ref }
  }
  return { state: 'busy' as const }
}

export async function savePaymentAttempt(sb: any, purchaseId: string, claim: string, invoiceId: string, paymentUrl: string) {
  // A lost DB response may mean the first write already succeeded. Re-read
  // before reporting failure, and retry this same invoice, never the provider.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, error } = await sb.from('purchases').update({
      payment_ref: invoiceId,
      transaction_details: { checkout_invoice_id: invoiceId, checkout_payment_url: paymentUrl },
    }).eq('id', purchaseId).eq('payment_ref', claim).eq('status', 'pending').select('id').maybeSingle()
    if (!error && data) return true
    const { data: current } = await sb.from('purchases').select('payment_ref,transaction_details').eq('id', purchaseId).single()
    if (current?.payment_ref === invoiceId && current.transaction_details?.checkout_invoice_id === invoiceId) return true
    if (current?.payment_ref !== claim) return false
  }
  return false
}

// Only a positively rejected SendPayment request can be released. A timeout
// or unknown response may already have created an invoice: keep that locked.
export async function releaseRejectedPaymentAttempt(sb: any, purchaseId: string, claim: string) {
  const { data, error } = await sb.from('purchases').update({ payment_ref: null })
    .eq('id', purchaseId).eq('status', 'pending').eq('payment_ref', claim).select('id').maybeSingle()
  return !error && !!data
}
