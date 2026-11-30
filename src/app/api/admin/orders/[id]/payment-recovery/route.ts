import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { getAdminDb } from '@/lib/admin-db'
import { POST as confirmPayment } from '@/app/api/payment/callback/route'

export const maxDuration = 60
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { error } = await requireAdmin(request, ['super_admin', 'admin'])
  if (error) return error
  if ((process.env.PAYMENT_GATEWAY ?? 'myfatoorah') !== 'myfatoorah') return NextResponse.json({ error: 'استعادة هذه البوابة غير متاحة' }, { status: 409 })
  const { id } = await params
  const body = await request.json().catch(() => null)
  const invoiceId = typeof body?.invoiceId === 'string' ? body.invoiceId.trim() : ''
  if (!/^[0-9]+$/.test(invoiceId)) return NextResponse.json({ error: 'رقم فاتورة ماي فاتورة غير صالح' }, { status: 400 })
  const sb = getAdminDb()
  const { data: purchase } = await sb.from('purchases').select('id,status,payment_ref,amount').eq('id', id).single()
  if (!purchase || purchase.status !== 'pending' || !purchase.payment_ref?.startsWith('creating:')) return NextResponse.json({ error: 'الطلب غير مؤهل للاستعادة أو تمت معالجته' }, { status: 409 })
  try {
    const res = await fetch(`${process.env.MYFATOORAH_BASE_URL ?? 'https://apitest.myfatoorah.com'}/v2/GetPaymentStatus`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MYFATOORAH_API_KEY}` },
      body: JSON.stringify({ Key: invoiceId, KeyType: 'InvoiceId' }), signal: AbortSignal.timeout(10000),
    })
    const json = await res.json()
    const data = json?.Data
    if (!res.ok || json?.IsSuccess !== true || String(data?.InvoiceId) !== invoiceId ||
        (data.CustomerReference || data.UserDefinedField) !== id || !Number.isFinite(Number(data.InvoiceValue)) ||
        Math.abs(Number(data.InvoiceValue) - Number(purchase.amount)) > .0005) return NextResponse.json({ error: 'الفاتورة لا تطابق الطلب أو المبلغ؛ لم يتم تغيير الطلب' }, { status: 409 })
    const paid = String(data.InvoiceStatus).toLowerCase() === 'paid'
    if (!paid) return NextResponse.json({ error: 'الفاتورة لم تؤكَّد كمدفوعة. راجعيها في ماي فاتورة قبل أي محاولة أخرى؛ لم يتم تغيير الطلب.' }, { status: 409 })
    const { data: updated, error: updateError } = await sb.from('purchases').update({
      payment_ref: invoiceId,
      transaction_details: { checkout_invoice_id: invoiceId, recovered_at: new Date().toISOString() },
    }).eq('id', id).eq('status', 'pending').eq('payment_ref', purchase.payment_ref).select('id').maybeSingle()
    if (updateError || !updated) return NextResponse.json({ error: 'تعذّر حفظ الاستعادة أو تغيّرت حالة الطلب' }, { status: 409 })
    // Reuse normal verification/finalization, including delivery, even if the
    // customer is no longer on the site. Never trust the supplied invoice alone.
    const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://www.rwnak.net'
    const confirmation = await confirmPayment(new NextRequest(`${appUrl}/api/payment/callback?gateway=myfatoorah`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ CustomerReference: id }),
    }))
    return NextResponse.json({ ok: true, verified: confirmation.ok })
  } catch {
    return NextResponse.json({ error: 'تعذّر التحقق. تأكدي من رقم الفاتورة والرابط وحاولي لاحقاً؛ لا تنشئي فاتورة بديلة.' }, { status: 503 })
  }
}
