// Only checks existing invoices through the normal authenticated callback.
// A DB lease coordinates workers; the claim stores backoff before network I/O
// so process crashes do not cause a tight retry loop. Never create/pay invoices.
export async function reconcilePendingPayments(
  sb: any,
  confirm: (purchaseId: string) => Promise<'completed' | 'failed' | 'pending'>,
) {
  if ((process.env.PAYMENT_GATEWAY ?? 'myfatoorah') !== 'myfatoorah') return { checked: 0, completed: 0, error: false, available: true }
  const { data: jobs, error } = await sb.rpc('claim_payment_verifications')
  if (error) return { checked: 0, completed: 0, error: true, available: error.code !== 'PGRST202' }
  let completed = 0, failed = false
  await Promise.all((jobs ?? []).map(async (job: any) => {
    let status: 'completed' | 'failed' | 'pending' = 'pending'
    let reason: string | null = null
    try {
      status = await confirm(job.purchase_id)
      if (status === 'pending') reason = 'payment_unconfirmed'
    } catch {
      reason = 'verification_unavailable'
    }
    const { error: ackError } = await sb.from('payment_verification_retries').update({
      lease_until: null, checked_at: new Date().toISOString(), last_error: reason,
      stopped_at: status === 'pending' && job.attempts >= 12 ? new Date().toISOString() : null,
    }).eq('purchase_id', job.purchase_id).eq('attempts', job.attempts)
    if (ackError) failed = true
    if (status === 'completed') completed++
  }))
  return { checked: jobs?.length ?? 0, completed, error: failed, available: true }
}
