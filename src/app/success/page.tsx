'use client'
export const dynamic = 'force-dynamic'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import Navbar from '@/components/layout/Navbar'
import { startPurchasePolling } from '@/lib/purchase-poll'
import { WHATSAPP_SUPPORT_URL } from '@/lib/whatsapp'
import { C } from '@/lib/theme'
import { arabicNumber } from '@/lib/display'
import { getStoreSettings, DEFAULT_SETTINGS, type StoreSettings } from '@/lib/store-settings'
import {
  IconCircleCheck, IconDownload, IconArrowRight,
  IconFileText, IconLock, IconAlertTriangle,
} from '@tabler/icons-react'
import { trackMetaPurchase } from '@/lib/meta-client'
import { trackPurchase, trackDownloadBook, hasTrackedPurchase, markPurchaseTracked } from '@/lib/gtag'

interface PurchaseInfo {
  tracking_id: string
  id: string
  invoice_number: string | null
  email: string
  amount: number
  currency: string
  status: string
  downloads_limit: number
  downloads_used: number
  created_at: string
  book_language: string | null
  product_id: string | null
  language_name_ar: string | null
  language_name_en: string | null
}

// Pre-dynamic-languages fallback only — used if /api/purchase-status
// couldn't resolve a name from book_languages (table not migrated yet, or
// the row was somehow removed). Any language added from the dashboard
// always has its own name_ar/name_en coming back from the API directly.
const LEGACY_LANGUAGE_LABEL: Record<string, string> = { ar: 'العربية', en: 'English' }

function languageLabel(info: PurchaseInfo | null): string {
  if (!info) return LEGACY_LANGUAGE_LABEL.ar
  const code = info.book_language ?? 'ar'
  return info.language_name_ar ?? LEGACY_LANGUAGE_LABEL[code] ?? code
}

type Step = 'loading' | 'not_found' | 'pending' | 'success' | 'done'

export default function SuccessPage() {
  const [step, setStep]        = useState<Step>('loading')
  const [info, setInfo]        = useState<PurchaseInfo | null>(null)
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS)
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [pwLoading, setPwLoad] = useState(false)
  const [emailSent, setEmailSent] = useState(false)
  const [pwError, setPwError]  = useState('')
  const [dlLoad, setDlLoad]    = useState(false)
  const [dlError, setDlError]  = useState('')
  const [pollStopped, setPollStopped] = useState(false)
  const [pollRun, setPollRun] = useState(0)

  useEffect(() => {
    getStoreSettings().then(s => { setSettings(s); setSettingsLoaded(true) })
    async function load() {
      const purchaseId = new URLSearchParams(window.location.search).get('purchaseId')
      if (!purchaseId) { setStep('not_found'); return }
      try {
        const res = await fetch(`/api/purchase-status?purchaseId=${encodeURIComponent(purchaseId)}&access=${encodeURIComponent(new URLSearchParams(window.location.search).get('access') ?? '')}`)
        const json = await res.json()
        if (!res.ok || !json.data) { setStep('not_found'); return }
        setInfo(json.data)
        setStep(json.data.status === 'completed' ? 'success' : 'pending')
      } catch {
        setStep('not_found')
      }
    }
    load()
  }, [])

  // A "pending" landing here (instead of a hard failure) means the
  // callback couldn't yet confirm the payment with the gateway — often just
  // bank/KNET settlement lagging a beat behind the redirect. Rather than
  // leaving the customer stuck on a static "still confirming" screen after
  // money may have already left their account, keep re-checking in the
  // background and upgrade to the success view the moment the purchase
  // actually completes — no manual refresh required.
  useEffect(() => {
    if (step !== 'pending' || !info?.id) return
    let cancelled = false
    setPollStopped(false)
    const stop = startPurchasePolling(async () => {
      const res = await fetch(`/api/purchase-status?purchaseId=${encodeURIComponent(info.id)}&access=${encodeURIComponent(new URLSearchParams(window.location.search).get('access') ?? '')}`, { signal: AbortSignal.timeout(10000) })
      const json = await res.json()
      if (cancelled) return true
      if (res.ok && json.data?.status === 'completed') { setInfo(json.data); setStep('success'); return true }
      return false
    }, () => { if (!cancelled) setPollStopped(true) })
    return () => { cancelled = true; stop() }
  }, [step, info?.id, pollRun])

  // GA4 purchase event — fires exactly once per purchase, and only once
  // `info.status` genuinely reads 'completed' from /api/purchase-status,
  // which itself only ever reflects the DB row flipped by the verified
  // MyFatoorah callback (see /api/payment/callback's compare-and-swap
  // update). Landing on this page is not sufficient on its own — a
  // 'pending' purchase renders this same page without ever reaching this
  // branch. The localStorage guard (keyed by purchase id) is what prevents
  // a duplicate event on refresh/reload or re-opening the confirmation
  // email's success link later.
  useEffect(() => {
    if (step !== 'success' || !info || info.status !== 'completed' || !settingsLoaded) return
    if (hasTrackedPurchase(info.id)) return
    trackPurchase({
      transaction_id: info.tracking_id,
      value: info.amount,
      currency: info.currency,
      item_id: info.product_id ?? settings.product_id,
      item_name: settings.product_name,
      book_language: info.book_language ?? 'ar',
    })
    markPurchaseTracked(info.id)
  }, [step, info, settingsLoaded, settings])

  // Only trusted completed status/amount/currency from the protected API.
  // Independent of GA's guard; no receipt credentials leave this document.
  useEffect(() => {
    if (step !== 'success' || !info || !settingsLoaded) return
    trackMetaPurchase({ status: info.status, tracking_id: info.tracking_id, amount: info.amount,
      currency: info.currency, product_id: info.product_id ?? settings.product_id, created_at: info.created_at })
  }, [step, info, settingsLoaded, settings.product_id])

  async function handleDownload() {
    if (!info?.id) return
    trackDownloadBook(info.book_language ?? 'ar', info.invoice_number)
    const downloadWindow = window.open('about:blank', '_blank')
    if (downloadWindow) downloadWindow.opener = null
    setDlLoad(true); setDlError('')
    try {
      const res = await fetch('/api/download/token', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purchaseId: info.id, access: new URLSearchParams(window.location.search).get('access') }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error === 'LIMIT_REACHED' ? 'LIMIT_REACHED' : (json.error ?? 'ERROR'))
      const downloadUrl = `/api/download?token=${encodeURIComponent(json.token)}`
      if (downloadWindow && !downloadWindow.closed) downloadWindow.location.assign(downloadUrl)
      else window.location.assign(downloadUrl)
      // Quota is owned by the server; never decrement before a successful download.
      const latest = await fetch(`/api/purchase-status?purchaseId=${encodeURIComponent(info.id)}&access=${encodeURIComponent(new URLSearchParams(window.location.search).get('access') ?? '')}`)
      const status = await latest.json()
      if (latest.ok && status.data) setInfo(status.data)
    } catch (err: any) {
      downloadWindow?.close()
      setDlError(err.message === 'LIMIT_REACHED' ? 'استنفذتِ عدد التحميلات المتاحة. تواصلي معنا لطلب تحميل إضافي.' : 'حدث خطأ أثناء تحضير رابط التحميل، حاولي مرة أخرى.')
    } finally { setDlLoad(false) }
  }

  async function handleCreateAccount(e: React.FormEvent) {
    e.preventDefault()
    setPwLoad(true); setPwError('')
    try {
      const { createAccountAfterPurchase } = await import('@/lib/auth')
      await createAccountAfterPurchase(info?.email ?? '')
      setEmailSent(true)
      setStep('done')
    } catch (err: any) {
      const { mapAuthError } = await import('@/lib/auth')
      setPwError(mapAuthError(err))
    }
    finally { setPwLoad(false) }
  }

  const dlLeft = (info?.downloads_limit ?? 0) - (info?.downloads_used ?? 0)

  if (step === 'loading') return (
    <div style={{ height:'100vh', display:'flex', alignItems:'center', justifyContent:'center', fontFamily:"var(--font-tajawal),'Segoe UI',Tahoma,'Geeza Pro',Arial,sans-serif", color:C.text3, fontSize:14 }}>
      جاري التحميل...
    </div>
  )

  if (step === 'not_found' || step === 'pending') return (
    <>
      <Navbar />
      <main style={{ minHeight:'100vh', display:'flex', alignItems:'center', justifyContent:'center', paddingTop:68, paddingBottom:40, fontFamily:"var(--font-tajawal),'Segoe UI',Tahoma,'Geeza Pro',Arial,sans-serif", direction:'rtl', background:'#fff' }}>
        <div style={{ width:'100%', maxWidth:440, padding:'40px 32px', textAlign:'center' }}>
          <div style={{ width:56, height:56, borderRadius:'50%', margin:'0 auto 16px', background:C.errorBg, border:'1.5px solid #FECACA', display:'flex', alignItems:'center', justifyContent:'center' }}>
            <IconAlertTriangle size={26} color="#A32D2D" />
          </div>
          <h1 style={{ fontSize:20, fontWeight:900, marginBottom:8, color:C.text1 }}>
            {step === 'pending' ? 'بانتظار تأكيد الدفع' : 'الطلب غير موجود'}
          </h1>
          <p style={{ fontSize:13, color:C.text3, lineHeight:1.7, marginBottom:24 }}>
            {step === 'pending'
              ? 'لا تعيدين الدفع. نتابع تأكيد الطلب؛ وإذا انخصم المبلغ وتأخر التأكيد تواصلي معانا على واتساب برقم الطلب.'
              : 'الرابط غير صالح أو قديم. سجّلي الدخول إلى مكتبتك، أو استخدمي نسيت كلمة المرور ببريد الشراء. للمساعدة: info@rwnak.net'}
          </p>
          {step === 'pending' ? <div style={{display:'grid',gap:12}}>
            <p role="status" style={{fontSize:15,lineHeight:1.8}}>{pollStopped ? 'تأخر التأكيد. تقدرين تعيدين فحص الحالة أو تتواصلين مع الدعم، بدون دفع جديد.' : 'جاري متابعة التأكيد تلقائياً…'}</p>
            {info?.invoice_number && <p>رقم الطلب: {info.invoice_number}</p>}
            {pollStopped && <button onClick={() => setPollRun(n => n + 1)} style={{minHeight:48,background:C.primary,color:'#fff',border:0,borderRadius:10,font:'inherit',cursor:'pointer'}}>متابعة حالة الطلب</button>}
            <a href={WHATSAPP_SUPPORT_URL} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" style={{padding:14,color:C.primary,fontWeight:800}}>واتساب الدعم</a>
          </div> : <Link href="/login" style={{display:'inline-block',background:C.primary,color:'#fff',padding:'12px 24px',borderRadius:11,textDecoration:'none'}}>دخول العملاء واستعادة الوصول</Link>}

        </div>
      </main>
    </>
  )

  return (
    <>
      <Navbar rightContent={
        <Link href="/login" style={{ fontSize:12, color:C.text3, textDecoration:'none', padding:'6px 12px', borderRadius:7, border:`1px solid ${C.border}` }}>
          دخول العملاء
        </Link>
      } />

      <main style={{ minHeight:'100vh', display:'flex', alignItems:'center', justifyContent:'center', paddingTop:68, paddingBottom:40, fontFamily:"var(--font-tajawal),'Segoe UI',Tahoma,'Geeza Pro',Arial,sans-serif", direction:'rtl', background:'#fff', backgroundImage:'radial-gradient(ellipse 70% 55% at 50% 30%, rgba(54,219,156,0.05) 0%, transparent 70%)' }}>
        <div className="success-card" style={{ width:'100%', maxWidth:500, padding:'clamp(28px,7vw,44px) clamp(20px,6vw,40px)', background:'#fff', border:`1px solid ${C.border}`, borderRadius:24, boxShadow:'0 4px 24px rgba(103,71,178,.07),0 16px 48px rgba(103,71,178,.05)' }}>

          {/* Success header */}
          <div style={{ textAlign:'center', marginBottom:24 }}>
            <div style={{ width:64, height:64, borderRadius:'50%', margin:'0 auto 16px', background:C.secondaryBg, border:`1.5px solid #5DCAA5`, display:'flex', alignItems:'center', justifyContent:'center', boxShadow:'0 0 0 8px rgba(54,219,156,0.08)' }}>
              <IconCircleCheck size={30} color="#085041" />
            </div>
            <h1 style={{ fontSize:23, fontWeight:900, marginBottom:6, color:C.text1 }}>تم الدفع بنجاح</h1>
            <p style={{ fontSize:14, fontWeight:700, color:C.text1, marginBottom:4 }}>{settings.product_name}{info ? ` — ${languageLabel(info)}` : ''}</p>
            <p style={{ fontSize:13, color:C.text3, lineHeight:1.65 }}>الآن ملكك — يمكنك تحميله مباشرة</p>
          </div>

          {/* Book cover */}
          <div style={{ display:'flex', justifyContent:'center', marginBottom:20 }}>
            {settings.product_image_url ? (
              <div style={{ position:'relative', width:96, height:126, borderRadius:12, overflow:'hidden', boxShadow:'0 8px 24px rgba(103,71,178,.25)', flexShrink:0 }}>
                <Image src={settings.product_image_url} alt={settings.product_name} fill sizes="96px" style={{ objectFit:'cover' }} />
              </div>
            ) : (
              <div style={{ width:96, height:126, borderRadius:12, flexShrink:0, background:'linear-gradient(145deg,#6747B2,#8b6dd4)', display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:6, boxShadow:'0 8px 24px rgba(103,71,178,.3)' }}>
                <span style={{ fontSize:13, fontWeight:900, color:'#fff' }}>رَوْنَق</span>
              </div>
            )}
          </div>

          {/* Order summary */}
          {info && (
            <div style={{ background:C.primaryLight, border:`1px solid ${C.border}`, borderRadius:12, padding:'12px 16px', marginBottom:20 }}>
              {[
                { label:'رقم الطلب',     value: info.invoice_number ?? '—' },
                { label:'لغة الدليل',    value: languageLabel(info) },
                { label:'تاريخ الشراء',  value: info.created_at ? new Date(info.created_at).toLocaleDateString('ar-KW', { year:'numeric', month:'long', day:'numeric' }) : '—' },
                { label:'البريد',        value: info.email ?? '—'   },
                { label:'المبلغ المدفوع',value: `${arabicNumber(info.amount)} ${info.currency === 'KWD' ? 'د.ك' : info.currency}`, color: C.primary },
              ].map((r,i,a) => (
                <div key={i} style={{ display:'flex', flexWrap:'wrap', justifyContent:'space-between', gap:'2px 12px', fontSize:12, marginBottom:i<a.length-1?7:0, direction:'rtl' }}>
                  <span style={{ color:C.text3, flexShrink:0 }}>{r.label}</span>
                  <span style={{ fontWeight:700, color: r.color ?? C.text1, wordBreak:'break-word', textAlign:'left' }}>{r.value}</span>
                </div>
              ))}
            </div>
          )}

          {/* Download section */}
          <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:14, padding:'16px 18px', marginBottom:18 }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:10, flexWrap:'wrap', gap:8 }}>
              <div style={{ display:'flex', alignItems:'center', gap:7 }}>
                <IconFileText size={16} color={C.text2} />
                <span style={{ fontSize:13, fontWeight:700, color:C.text1 }}>تحميل الدليل</span>
              </div>
              <span style={{ fontSize:11, color:C.text3, background:'#fff', border:`1px solid ${C.border}`, padding:'3px 10px', borderRadius:999 }}>
                {dlLeft} من {info?.downloads_limit ?? 0} تحميل متبقي
              </span>
            </div>
            {/* Progress bar */}
            <div style={{ height:4, background:C.border, borderRadius:999, marginBottom:14, overflow:'hidden' }}>
              <div style={{ height:'100%', width:`${((info?.downloads_used??0)/(info?.downloads_limit||1))*100}%`, background:C.primary, borderRadius:999, transition:'width .4s' }} />
            </div>
            {dlError && <p role="alert" style={{ fontSize:12, color:'#A32D2D', marginBottom:10, padding:'8px 12px', background:'#FEF2F2', borderRadius:8 }}>{dlError}</p>}
            <button onClick={handleDownload} disabled={dlLoad || dlLeft <= 0} aria-busy={dlLoad} style={{
              width:'100%', height:48, background:dlLeft<=0?C.text4:dlLoad?'#8b6dd4':C.primary, color:'#fff',
              border:'none', borderRadius:11, fontSize:14, fontWeight:900,
              cursor:dlLeft<=0?'not-allowed':dlLoad?'wait':'pointer',
              fontFamily:"var(--font-tajawal),'Segoe UI',Tahoma,'Geeza Pro',Arial,sans-serif", boxShadow:dlLeft>0?'0 2px 12px rgba(103,71,178,.28)':'none',
              display:'flex', alignItems:'center', justifyContent:'center', gap:9, transition:'all .2s',
            }}>
              <IconDownload size={18} />
              {dlLoad ? 'جاري التحضير...' : dlLeft<=0 ? 'استنفذتِ عدد التحميلات' : 'تحميل الدليل الآن — PDF'}
            </button>
            {dlLeft <= 0 && (
              <p style={{ fontSize:11, color:'#A32D2D', textAlign:'center', marginTop:6 }}>تواصلي معنا لطلب تحميل إضافي</p>
            )}
          </div>

          {/* Create account */}
          {step === 'success' && (
            <div style={{ border:`1px solid ${C.border}`, borderRadius:14, padding:'16px 18px', marginBottom:16 }}>
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:4 }}>
                <IconLock size={15} color={C.text2} />
                <span style={{ fontSize:13, fontWeight:900, color:C.text1 }}>احفظي وصولك للكتاب</span>
              </div>
              <p style={{ fontSize:12, color:C.text3, marginBottom:14, lineHeight:1.6 }}>
                أنشئي كلمة مرور لتتمكني من إعادة التحميل في أي وقت من مكتبتك.
              </p>
              <form onSubmit={handleCreateAccount}>
                <p style={{fontSize:14,lineHeight:1.8,color:C.text2,marginBottom:16}}>لحماية حسابك، نرسل رابطاً إلى بريد الشراء. افتحيه لتعيين كلمة المرور وحفظ الوصول إلى مكتبتك.</p>
                <button type="submit" disabled={pwLoading} style={{width:'100%',minHeight:48,background:C.primary,color:'#fff',border:0,borderRadius:12,fontFamily:'inherit',fontWeight:700}}>{pwLoading ? 'جاري الإرسال...' : 'أرسلي رابط تأكيد الإيميل'}</button>
                {pwError && <p role="alert">{pwError}</p>}
              </form>
              <button onClick={() => setStep('done')} style={{ width:'100%', marginTop:8, background:'none', border:'none', fontSize:12, color:C.text3, cursor:'pointer', fontFamily:"var(--font-tajawal),'Segoe UI',Tahoma,'Geeza Pro',Arial,sans-serif" }}>
                تجاهل — سأنشئ حساباً لاحقاً
              </button>
            </div>
          )}

          {/* Account created */}
          {step === 'done' && (
            <div style={{ background:C.secondaryBg, border:'1px solid #5DCAA5', borderRadius:12, padding:'12px 16px', marginBottom:16, display:'flex', alignItems:'center', gap:10 }}>
              <IconCircleCheck size={20} color="#085041" />
              <div>
                <div style={{ fontSize:13, fontWeight:900, color:'#04342C' }}>
                  {emailSent ? 'تم إرسال رابط لتعيين كلمة المرور إلى بريدك' : 'تحميلك متاح من هذا الرابط لمدة 30 يوماً'}
                </div>
                <div style={{ fontSize:11, color:'#085041', marginTop:2 }}>
                  {emailSent ? 'افتحي الرابط من بريدك الإلكتروني لتأكيد ملكيته وحفظ الوصول' : 'للوصول لاحقاً، سجّلي الدخول ببريد الشراء أو استخدمي نسيت كلمة المرور.'}
                </div>
              </div>
            </div>
          )}

          {/* Go to library + support — stacks to a column below 360px (see globals.css) */}
          <div className="success-actions-row" style={{ display:'flex', flexWrap:'wrap', gap:8 }}>
            <Link href="/library" style={{
              display:'flex', alignItems:'center', justifyContent:'center', gap:8,
              flex:'1 1 160px', height:44, background:'#fff', border:`1px solid ${C.border}`, borderRadius:12,
              fontSize:13, fontWeight:700, color:C.text2, textDecoration:'none',
            }}>
              الذهاب إلى مكتبتي
              <IconArrowRight size={15} />
            </Link>
          </div>

          <p style={{ textAlign:'center', fontSize:11, color:C.text3, marginTop:12 }}>
            تم إرسال إيصال الشراء إلى {info?.email ?? 'بريدك الإلكتروني'}
          </p>
        </div>
      </main>
    </>
  )
}
