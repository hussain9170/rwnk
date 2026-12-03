'use client'
import { useEffect, useState } from 'react'
import { C } from '@/lib/theme'
import { IconSearch, IconX } from '@tabler/icons-react'
import { card, inp, focus, blur, PageHeader, LoadingBlock, EmptyState } from './adminUi'

const STATUS: Record<string, { bg: string; color: string; label: string }> = {
  completed: { bg: C.secondaryBg, color: '#085041', label: 'مكتمل' },
  pending:   { bg: C.primaryLight, color: C.primaryText, label: 'قيد التنفيذ' },
  refunded:  { bg: C.errorBg, color: C.error, label: 'ملغى' },
  failed:    { bg: C.errorBg, color: C.error, label: 'فشل' },
}
const STATUS_FILTERS = [
  { value: 'all', label: 'الكل' },
  { value: 'completed', label: 'مكتمل' },
  { value: 'pending', label: 'قيد التنفيذ' },
  { value: 'failed', label: 'فشل' },
  { value: 'refunded', label: 'ملغى' },
]

export function OrdersTab() {
  const [orders, setOrders] = useState<any[]>([])
  const [total, setTotal] = useState(0)
  const [paymentAttention, setPaymentAttention] = useState(0)
  const [emailAttention, setEmailAttention] = useState(0)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<any | null>(null)
  const pageSize = 20

  useEffect(() => {
    let cancelled = false
    const t = setTimeout(async () => {
      setLoading(true)
      try {
        const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize), status })
        if (search) params.set('search', search)
        const res = await fetch(`/api/admin/orders?${params}`)
        const json = await res.json()
        if (!cancelled && res.ok) { setOrders(json.data ?? []); setTotal(json.total ?? 0); setEmailAttention(json.emailAttentionCount ?? 0); setPaymentAttention(json.paymentAttentionCount ?? 0) }
      } catch {}
      if (!cancelled) setLoading(false)
    }, 300) // debounce search typing
    return () => { cancelled = true; clearTimeout(t) }
  }, [page, search, status])

  const pageCount = Math.max(1, Math.ceil(total / pageSize))

  return (
    <div>
      <PageHeader title="الطلبات" subtitle={`${total} طلب`} />
      {paymentAttention > 0 && <p role="status" style={{padding:14,background:C.errorBg,color:C.error,fontSize:15,lineHeight:1.8,borderRadius:12,marginBottom:16}}>فيه {paymentAttention} طلب ما تأكد دفعه بعد المحاولات التلقائية ويحتاج مراجعة فاتورته في ماي فاتورة. لا تطلبين من العميلة دفع جديد قبل التحقق.</p>}
      {emailAttention > 0 && <p role="status" style={{padding:14,background:C.errorBg,color:C.error,fontSize:15,lineHeight:1.8,borderRadius:12,marginBottom:16}}>فيه {emailAttention} رسالة استلام فشل إرسالها وتحتاج متابعة. افتحي تفاصيل الطلب لمراجعة حالة البريد؛ لا تعيدي تحصيل المبلغ من العميلة.</p>}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
        <div style={{ position: 'relative', flex: '1 1 220px', minWidth: 200 }}>
          <IconSearch size={15} color={C.text4} style={{ position: 'absolute', right: 13, top: '50%', transform: 'translateY(-50%)' }} />
          <input
            value={search} onChange={e => { setSearch(e.target.value); setPage(1) }}
            placeholder="بحث بالبريد أو رقم الفاتورة..." onFocus={focus} onBlur={blur}
            style={{ ...inp, paddingRight: 36 }}
          />
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {STATUS_FILTERS.map(f => (
            <button key={f.value} onClick={() => { setStatus(f.value); setPage(1) }} style={{
              height: 44, padding: '0 14px', borderRadius: 10, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
              background: status === f.value ? C.primary : '#fff', color: status === f.value ? '#fff' : C.text2,
              border: `1px solid ${status === f.value ? C.primary : C.border}`,
            }}>{f.label}</button>
          ))}
        </div>
      </div>

      <div style={{ ...card, padding: '6px 22px' }}>
        {loading ? <LoadingBlock /> : orders.length === 0 ? <EmptyState text="لا توجد طلبات مطابقة" /> : (
          <div className="admin-table-wrap">
            <div className="admin-table-min">
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.6fr 1fr 0.8fr 0.7fr 0.6fr', gap: 8, padding: '10px 12px' }}>
                {['الفاتورة', 'العميل', 'التاريخ', 'طريقة الدفع', 'الحالة', 'المبلغ'].map(h => <div key={h} style={{ fontSize: 10, fontWeight: 700, color: C.text3, textTransform: 'uppercase' }}>{h}</div>)}
              </div>
              {orders.map(o => {
                const st = STATUS[o.status] ?? STATUS.pending
                return (
                  <button key={o.id} onClick={() => setSelected(o)} style={{
                    display: 'grid', gridTemplateColumns: '1fr 1.6fr 1fr 0.8fr 0.7fr 0.6fr', gap: 8, padding: '13px 12px',
                    borderTop: `1px solid ${C.border}`, alignItems: 'center', background: 'none', border: 'none', width: '100%',
                    textAlign: 'right', cursor: 'pointer', fontFamily: 'inherit',
                  }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: C.primary }}>{o.invoice_number ?? '—'}</div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: C.text1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.customer_name ?? o.email}</div>
                      {o.status === 'completed' && o.email_delivery && !o.email_delivery.sent_at && <div style={{fontSize:13,color:C.error,whiteSpace:'normal',marginTop:4}}>{deliveryLabel(o.email_delivery)}</div>}
                      {o.status === 'pending' && o.payment_verification && <div style={{fontSize:13,color:o.payment_verification.stopped_at ? C.error : C.text3,whiteSpace:'normal',marginTop:4}}>{o.payment_verification.stopped_at ? 'التحقق التلقائي يحتاج مراجعة الإدارة' : 'إعادة التحقق من الدفع تلقائياً'}</div>}
                      {o.customer_name && <div style={{ fontSize: 10, color: C.text3 }}>{o.email}</div>}
                    </div>
                    <div style={{ fontSize: 10, color: C.text3 }}>{new Date(o.created_at).toLocaleDateString('ar-KW')}</div>
                    <div style={{ fontSize: 11, color: C.text2 }}>{o.payment_method ?? '—'}</div>
                    <div><span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: st.bg, color: st.color }}>{st.label}</span></div>
                    <div style={{ fontSize: 12, fontWeight: 900, color: C.text1 }}>{o.amount} {o.currency === 'KWD' ? 'د.ك' : o.currency}</div>
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {pageCount > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', gap: 6, marginTop: 16 }}>
          <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} style={{ height: 36, padding: '0 14px', borderRadius: 9, border: `1px solid ${C.border}`, background: '#fff', color: C.text2, fontSize: 12, cursor: page === 1 ? 'default' : 'pointer', opacity: page === 1 ? 0.4 : 1, fontFamily: 'inherit' }}>السابق</button>
          <span style={{ display: 'flex', alignItems: 'center', fontSize: 12, color: C.text3, padding: '0 8px' }}>{page} / {pageCount}</span>
          <button onClick={() => setPage(p => Math.min(pageCount, p + 1))} disabled={page === pageCount} style={{ height: 36, padding: '0 14px', borderRadius: 9, border: `1px solid ${C.border}`, background: '#fff', color: C.text2, fontSize: 12, cursor: page === pageCount ? 'default' : 'pointer', opacity: page === pageCount ? 0.4 : 1, fontFamily: 'inherit' }}>التالي</button>
        </div>
      )}

      {selected && <OrderDetailModal order={selected} onClose={() => setSelected(null)} />}
    </div>
  )
}

function deliveryLabel(delivery: any): string {
  if (!delivery) return 'لا يوجد سجل إرسال'
  if (delivery.sent_at) return 'تم قبول الرسالة من مزود البريد'
  if (delivery.last_error === 'invalid_email') return 'بريد غير صالح — يلزم تأكيد البريد الصحيح من العميلة'
  if (delivery.stopped_at || delivery.attempts >= 5 || (delivery.first_attempt_at && Date.now() - new Date(delivery.first_attempt_at).getTime() >= 23 * 3600000)) return 'تحتاج مراجعة — إعادة الإرسال التلقائي متوقفة'
  return 'بانتظار إعادة الإرسال التلقائي'
}

function OrderDetailModal({ order, onClose }: { order: any; onClose: () => void }) {
  const st = STATUS[order.status] ?? STATUS.pending
  const [invoiceId, setInvoiceId] = useState('')
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  const [recoveryResult, setRecoveryResult] = useState('')
  async function recover() {
    setRecoveryBusy(true); setRecoveryResult('')
    try {
      const res = await fetch(`/api/admin/orders/${encodeURIComponent(order.id)}/payment-recovery`, { method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({invoiceId}) })
      const result = await res.json()
      setRecoveryResult(res.ok ? 'تمت استعادة مرجع الفاتورة. حدّثي قائمة الطلبات لمراجعة التأكيد.' : result.error ?? 'تعذّرت الاستعادة')
    } catch { setRecoveryResult('تعذّر الاتصال، حاولي لاحقاً') }
    finally { setRecoveryBusy(false) }
  }
  const rows: [string, string][] = [
    ['رقم الفاتورة', order.invoice_number ?? '—'],
    ['البريد الإلكتروني', order.email],
    ['اسم العميل', order.customer_name ?? '— (زائر)'],
    ['المبلغ', `${order.amount} ${order.currency === 'KWD' ? 'د.ك' : order.currency}`],
    ['طريقة الدفع', order.payment_method ?? '—'],
    ['مرجع المعاملة', order.payment_ref ?? '—'],
    ['تاريخ الشراء', new Date(order.created_at).toLocaleString('ar-KW')],
    ['التحميلات', `${order.downloads_used ?? 0} / ${order.downloads_limit ?? 0}`],
    ['التحقق من الدفع', order.payment_verification ? `${order.payment_verification.attempts} محاولة — ${order.status !== 'pending' ? 'انتهت المتابعة' : order.payment_verification.stopped_at ? 'تحتاج مراجعة الإدارة' : 'متابعة تلقائية'}` : 'لا توجد متابعة معلّقة'],
    ['رسالة الاستلام', deliveryLabel(order.email_delivery)],
    ['حساب مُنشأ', order.account_created ? 'نعم' : 'لا'],
  ]
  return (
    <div role="dialog" aria-modal="true" onClick={onClose} style={{
      position: 'fixed', inset: 0, background: 'rgba(26,18,40,.45)', zIndex: 1001,
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
    }}>
      <div onClick={e => e.stopPropagation()} style={{
        background: '#fff', borderRadius: 20, padding: '26px 28px', maxWidth: 440, width: '100%',
        maxHeight: '85vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,.25)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
          <div style={{ fontSize: 15, fontWeight: 900, color: C.text1 }}>تفاصيل الطلب</div>
          <button onClick={onClose} aria-label="إغلاق" style={{ background: 'none', border: 'none', cursor: 'pointer', color: C.text3 }}><IconX size={20} /></button>
        </div>
        <div style={{ marginBottom: 14 }}>
          <span style={{ fontSize: 11, fontWeight: 700, padding: '4px 12px', borderRadius: 999, background: st.bg, color: st.color }}>{st.label}</span>
        </div>
        {order.status === 'pending' && order.payment_ref?.startsWith('creating:') && <section style={{marginBottom:18,padding:12,border:`1px solid ${C.border}`,borderRadius:12}}>
          <p style={{fontSize:14,lineHeight:1.8}}>محاولة تجهيز معلّقة. راجعي ماي فاتورة أولاً، ثم أدخلي رقم الفاتورة المدفوعة المرتبطة بهذا الطلب لاستعادة التأكيد. الفاتورة غير المدفوعة تبقى للمراجعة.</p>
          <label style={{display:'block',marginTop:10}}>رقم فاتورة ماي فاتورة<input value={invoiceId} onChange={e=>setInvoiceId(e.target.value)} dir="ltr" inputMode="numeric" style={{...inp,marginTop:6}} /></label>
          <button disabled={recoveryBusy || !invoiceId} onClick={recover} style={{marginTop:12,minHeight:44,padding:10,border:0,borderRadius:8,background:C.primary,color:'#fff',font:'inherit'}}>تحقق واستعادة الفاتورة</button>
          {recoveryResult && <p role="status" style={{fontSize:14,marginTop:10}}>{recoveryResult}</p>}
        </section>}
        {rows.map(([k, v]) => (
          <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '9px 0', borderBottom: `1px solid ${C.border}`, fontSize: 12 }}>
            <span style={{ color: C.text3, flexShrink: 0 }}>{k}</span>
            <span style={{ color: C.text1, fontWeight: 700, textAlign: 'left', wordBreak: 'break-word' }}>{v}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
