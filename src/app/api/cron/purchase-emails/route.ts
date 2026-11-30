import { timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { getSupabaseServerEnv } from '@/lib/env'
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
  const result = await flushPurchaseEmails(createClient(url, key))
  return NextResponse.json(result, { status: result.error ? 503 : 200 })
}
