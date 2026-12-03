import { timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { getSupabaseServerEnv } from '@/lib/env'
import { POST as confirmPayment } from '@/app/api/payment/callback/route'
import { reconcilePendingPayments } from '@/lib/payment-reconciliation'
import { flushPurchaseEmails } from '@/lib/purchase-mail-queue'

export const maxDuration = 60
export async function GET(request: NextRequest) {
  const secret = process.env.PURCHASE_RETRY_SECRET
  const actual = Buffer.from(request.headers.get('authorization') ?? '')
  const expected = Buffer.from(`Bearer ${secret}`)
  if (!secret || actual.length !== expected.length || !timingSafeEqual(actual, expected)) return new NextResponse(null, { status: 401 })
  const { url, key } = getSupabaseServerEnv()
  if (!url || !key) return new NextResponse(null, { status: 503 })
  const { createClient } = await import('@supabase/supabase-js')
  const sb = createClient(url, key)
  const [result, payments] = await Promise.all([
    flushPurchaseEmails(sb),
    reconcilePendingPayments(sb, async purchaseId => {
      const response = await confirmPayment(new NextRequest('https://www.rwnak.net/api/payment/callback?gateway=myfatoorah', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ CustomerReference: purchaseId }),
      }))
      if (!response.ok) throw new Error('verification_unavailable')
      const body = await response.json()
      if (!['completed','failed','pending'].includes(body.status)) throw new Error('verification_invalid')
      return body.status
    }),
  ])
  return NextResponse.json({ ...result, payments }, { status: result.error || payments.error ? 503 : 200 })
}
