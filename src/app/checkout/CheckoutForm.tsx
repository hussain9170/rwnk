'use client'
import { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { arabicNumber } from '@/lib/display'
import { BrandLogo } from '@/components/ui/BrandLogo'
import { CardBrandsIcon, KnetIcon, ApplePayIcon } from '@/components/ui/PaymentIcons'
import { type StoreSettings } from '@/lib/store-settings'
import type { BookLanguage } from '@/types'
import { isValidEmail } from '@/lib/validation'
import { trackViewItem, trackSelectLanguage, trackBeginCheckout, trackAddPaymentInfo } from '@/lib/gtag'
import { trackSnapCheckout } from '@/lib/snap-client'
import { trackTikTokCheckout, trackTikTokViewContent } from '@/lib/tiktok-client'
import { trackMetaCheckout, trackMetaViewContent } from '@/lib/meta-client'
import { PolicyConsent } from '@/components/ui/PolicyConsent'
import { createCheckoutSession } from '@/lib/checkout-session'
import { canUseApplePay, type PaymentMethod } from '@/lib/payment-method'
import { POLICY_VERSION } from '@/lib/policy-consent'

const P='#6747B2',PL='#EDE8FF',T1='#1A1228',T2='#4A4060',T3='#6B617E',BR='#EDE8F5'
const PM=[
  {id:'kn',Icon:KnetIcon,label:'كي نت'},
  {id:'vm',Icon:CardBrandsIcon,label:'فيزا / ماستركارد'},
  {id:'ap',Icon:ApplePayIcon,label:'Apple Pay'},
]

const ERROR_MESSAGES: Record<string, string> = {
  payment_failed:   'لم تكتمل عملية الدفع أو تم إلغاؤها. يمكنك المحاولة مرة أخرى.',
  missing_purchase: 'انتهت صلاحية جلسة الدفع، يرجى إعادة المحاولة.',
  callback_error:   'حدث خطأ أثناء تأكيد الدفع. إذا تم خصم المبلغ تواصلي معنا فوراً.',
}

export default function CheckoutForm({ settings, languages, initialLanguage = '' }: { settings: StoreSettings; languages: BookLanguage[]; initialLanguage?: string }) {
  const [pm,setPm] = useState<PaymentMethod>('kn')
  const [applePayAvailable,setApplePayAvailable] = useState(false)
  useEffect(() => {
    setApplePayAvailable(canUseApplePay(window as Window & { ApplePaySession?: { canMakePayments(): boolean } }))
  }, [])
  const [bookLanguage,setBookLanguage]=useState(languages.some(l => l.language_code === initialLanguage) ? initialLanguage : '')
  const [languageError,setLanguageError]=useState('')
  const [email,setEmail]=useState('')
  const customerName = ''
  const [loading,setLoading]=useState(false)
  const [slow,setSlow]=useState(false)
  const checkoutSession = useRef<ReturnType<typeof createCheckoutSession> | null>(null)
  const [error,setError]=useState('')
  const [banner,setBanner]=useState('')
  const [policyAccepted,setPolicyAccepted]=useState(false)
  const [policyError,setPolicyError]=useState('')
  const submitting = useRef(false)
  const policyField = useRef<HTMLDivElement>(null)
  const paymentLanguageError = useRef<HTMLParagraphElement>(null)
  const metaViewSent = useRef(false)
  const metaCheckoutSent = useRef(false)

  useEffect(() => {
    function init() {
      if (!metaViewSent.current) {
        trackMetaViewContent(settings.product_currency, settings.product_price, settings.product_id)
        metaViewSent.current = true
      }
      trackTikTokViewContent(settings.product_currency, settings.product_price, settings.product_id)
      trackViewItem({ item_id: settings.product_id, item_name: settings.product_name, price: settings.product_price }, settings.product_currency)
      const params = new URLSearchParams(window.location.search)
      const err = params.get('error')
      if (err) setBanner(ERROR_MESSAGES[err] ?? 'تعذّر إتمام عملية الدفع. حاولي مرة أخرى.')
    }
    init()
  }, [settings])

  const focus=(e:React.FocusEvent<HTMLInputElement>)=>{e.target.style.borderColor=P;e.target.style.boxShadow='0 0 0 3px rgba(103,71,178,.1)'}
  const blur=(e:React.FocusEvent<HTMLInputElement>)=>{e.target.style.borderColor=BR;e.target.style.boxShadow='none'}
  const inp:React.CSSProperties={width:'100%',height:48,background:'#FAFAFA',border:`1px solid ${BR}`,borderRadius:10,padding:'0 12px',fontSize:16,color:T1,outline:'none',fontFamily:"var(--font-tajawal),'Segoe UI',Tahoma,'Geeza Pro',Arial,sans-serif",transition:'all .2s'}

  async function handlePay(){
    if (submitting.current || loading) return
    if (!languages.length) { setBanner('لا توجد نسخة جاهزة للبيع حالياً. تواصلي معنا للمساعدة.'); return }
    if (!languages.some(l => l.language_code === bookLanguage)) {
      setLanguageError('ما اخترتي لغة الدليل. اختاري اللغة عشان تكملين الدفع.')
      paymentLanguageError.current?.focus({ preventScroll: true })
      return
    }
    if (!email) { setError('يرجى إدخال البريد الإلكتروني'); document.getElementById('checkout-email')?.focus(); return }
    if (!isValidEmail(email)) { setError('صيغة البريد الإلكتروني غير صحيحة'); document.getElementById('checkout-email')?.focus(); return }
    if (!policyAccepted) { setPolicyError('وافقي على الشروط واطّلعي على الخصوصية قبل المتابعة.'); policyField.current?.querySelector('input')?.focus(); return }

    submitting.current = true
    setLoading(true); setError(''); setBanner('')

    const item = { item_id: settings.product_id, item_name: settings.product_name, price: settings.product_price, book_language: bookLanguage }
    trackBeginCheckout(item, settings.product_currency)
    if (!metaCheckoutSent.current) {
      trackMetaCheckout(settings.product_currency, settings.product_price, settings.product_id)
      metaCheckoutSent.current = true
    }
    trackSnapCheckout(settings.product_currency, settings.product_price)
    trackTikTokCheckout(settings.product_currency, settings.product_price, settings.product_id)

    const waiting = setTimeout(() => setSlow(true), 12000)
    try {
      checkoutSession.current ??= createCheckoutSession()
      const paymentUrl = await checkoutSession.current({ email, customerName, paymentMethod: pm === 'kn' ? 'knet' : pm === 'vm' ? 'card' : 'apple', method: pm, bookLanguage, expectedPrice: settings.product_price, policyAccepted, policyVersion: POLICY_VERSION })

      trackAddPaymentInfo(item, settings.product_currency, pm)
      window.location.href = paymentUrl
    } catch (err: unknown) {
      setBanner(err instanceof Error ? err.message : 'حدث خطأ غير متوقع، حاولي مرة أخرى')
      submitting.current = false
      setLoading(false)
    } finally { clearTimeout(waiting); setSlow(false) }
  }

  const price = settings.product_price
  const priceLabel = `${arabicNumber(price)} د.ك`

  return (
    <main><form noValidate onSubmit={event => { event.preventDefault(); void handlePay() }} className="checkout-shell" style={{width:'100%',maxWidth:1120,margin:'0 auto',minHeight:'100vh',display:'grid',gridTemplateColumns:'minmax(0,1fr) 350px',fontFamily:"var(--font-tajawal),'Segoe UI',Tahoma,'Geeza Pro',Arial,sans-serif",direction:'rtl',background:'#fff'}}>
      <div className="checkout-col-main" style={{overflowY:'auto',padding:'clamp(20px,5vw,32px) clamp(16px,5vw,40px)',backgroundImage:'radial-gradient(circle,rgba(103,71,178,0.04) 1px,transparent 1px)',backgroundSize:'28px 28px'}}>
        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:28,flexWrap:'wrap',gap:8}}>
          <Link href="/" aria-label="رَوْنَق — الرئيسية" style={{display:'flex',alignItems:'center',color:T1,textDecoration:'none'}}>
            <BrandLogo compact />
          </Link>
          <span style={{fontSize:12,color:T3}}>دفع آمن ومشفّر</span>
        </div>
        <h1 style={{fontSize:24,fontWeight:900,marginBottom:4,color:T1}}>إتمام الشراء</h1><div className="checkout-brief">دليل رونق · {priceLabel}<span style={{display:'block',fontSize:13}}>نسخة PDF بلغة واحدة · دفعة واحدة</span></div>
        <p style={{fontSize:15,color:T2,marginBottom:24}}>اختاري اللغة، أدخلي بريدج، وكمّلي الدفع.</p>

        {loading && slow && <p role="status" style={{color:T2,lineHeight:1.8,padding:12}}>الاتصال أخذ وقت أطول. ناطرين تجهيز طلبج؛ لا تعيدين تحميل الصفحة. للمساعدة: <a className="checkout-support" href={`mailto:${settings.email}`}>{settings.email}</a></p>}
        {banner && (
          <div role="alert" style={{background:'#FEF2F2',border:'1px solid #FECACA',borderRadius:12,padding:'12px 16px',marginBottom:16,fontSize:13,color:'#A32D2D',lineHeight:1.6}}>
            {banner}
          </div>
        )}

        <div style={{background:'#fff',border:`1px solid ${BR}`,borderRadius:16,padding:20,marginBottom:14}}>
          <div style={{fontSize:12,fontWeight:900,color:P,textTransform:'uppercase',marginBottom:14}}>لغة الدليل</div>
          <p style={{fontSize:14,color:T2,lineHeight:1.8,marginBottom:14}}>يشمل الطلب نسخة واحدة باللغة المختارة بسعر {priceLabel}، وليس جميع اللغات.</p>
          <div className="checkout-lang-grid" role="radiogroup" aria-label="لغة الدليل" aria-required="true" aria-invalid={!!languageError} aria-describedby={languageError?'checkout-language-error':undefined} style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:8}}>
            {languages.map((l,index)=>(
              <button key={l.language_code} type="button" disabled={loading} role="radio" aria-checked={bookLanguage===l.language_code} tabIndex={bookLanguage===l.language_code||(!bookLanguage&&index===0)?0:-1} onKeyDown={e=>{
                const keys=['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End']; if(!keys.includes(e.key)) return; e.preventDefault();
                const i=languages.findIndex(x=>x.language_code===l.language_code);
                const next=e.key==='Home'?0:e.key==='End'?languages.length-1:(i+(['ArrowLeft','ArrowDown'].includes(e.key)?1:-1)+languages.length)%languages.length;
                setBookLanguage(languages[next].language_code); setLanguageError(''); trackSelectLanguage(languages[next].language_code);
                e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
              }} onClick={()=>{setBookLanguage(l.language_code); setLanguageError(''); trackSelectLanguage(l.language_code)}}
                style={{minHeight:52,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:1,border:`1.5px solid ${bookLanguage===l.language_code?P:BR}`,background:bookLanguage===l.language_code?PL:'#fff',borderRadius:10,cursor:'pointer',fontFamily:"var(--font-tajawal),'Segoe UI',Tahoma,'Geeza Pro',Arial,sans-serif",transition:'all .15s',padding:'6px 8px'}}>
                <span style={{fontSize:13,fontWeight:700,color:bookLanguage===l.language_code?P:T2}}>{l.name_ar}</span>
                <span style={{fontSize:12,color:bookLanguage===l.language_code?P:T3}}>{l.name_en}</span>
              </button>
            ))}
          </div>
          {languageError ? <p id="checkout-language-error" role="alert" className="consent-error">{languageError}</p> : null}
        </div>

        <div style={{background:'#fff',border:`1px solid ${BR}`,borderRadius:16,padding:20,marginBottom:14}}>
          <label htmlFor="checkout-email" style={{display:'block',fontSize:12,fontWeight:900,color:P,textTransform:'uppercase',marginBottom:14}}>بريدك الإلكتروني</label>
          <input id="checkout-email" disabled={loading} type="email" placeholder="example@email.com" dir="ltr" autoComplete="email" required
            value={email} onChange={e=>{setEmail(e.target.value); if(error) setError('')}} onFocus={focus} onBlur={blur}
            aria-invalid={!!error} aria-describedby={error?'checkout-email-error':undefined}
            style={inp}/>
          <p style={{fontSize:14,color:T2,lineHeight:1.8,marginTop:8}}>بعد تأكيد الدفع، يوصلك رابط الدليل على بريدج. وتقدرين تدخلين مكتبتج بنفس البريد.</p>
          {error && <p id="checkout-email-error" role="alert" style={{fontSize:12,color:'#A32D2D',marginTop:8,padding:'8px 12px',background:'#FEF2F2',borderRadius:8}}>{error}</p>}

          <fieldset className="checkout-payment-methods" disabled={loading}>
            <legend>اختاري طريقة الدفع</legend>
            <div className="checkout-pm-grid">
              {PM.filter(m => m.id !== 'ap' || applePayAvailable).map(m => (
                <label key={m.id} className="checkout-payment-option" data-selected={pm === m.id}>
                  <input type="radio" name="method" value={m.id} checked={pm === m.id}
                    onChange={() => setPm(m.id as PaymentMethod)} />
                  <span className="checkout-payment-label">{m.label}</span>
                  <span aria-hidden="true" dir="ltr"><m.Icon height={32} /></span>
                </label>
              ))}
            </div>
          </fieldset>
          <div style={{display:'flex',alignItems:'center',gap:10,padding:'14px 4px',fontSize:12,color:T3,lineHeight:1.6}}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke={T3} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{flexShrink:0}}><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            سيتم تحويلك إلى صفحة دفع آمنة تابعة لبوابة الدفع لإدخال بيانات البطاقة — لا نقوم بتخزين بيانات بطاقتك على موقعنا.
          </div>
        </div>
      </div>

      <div className="checkout-col-summary" style={{background:'#FAFAFA',borderRight:`1px solid ${BR}`,display:'flex',flexDirection:'column',padding:'clamp(20px,5vw,28px)',overflowY:'auto'}}>
        <details className="checkout-details"><summary>تفاصيل الدليل واللغة المختارة</summary>        <div style={{fontSize:14,fontWeight:900,color:T1,marginBottom:18}}>دليل رونق · {priceLabel}</div>
        <div style={{display:'flex',alignItems:'center',gap:12,padding:12,background:PL,borderRadius:12,marginBottom:18}}>
          {bookLanguage === 'ar' ? <Image src="/rwnak-guide-cover-ar.webp" alt="غلاف النسخة العربية من دليل رونق" width={46} height={66} sizes="46px" style={{width:46,height:66,borderRadius:5,flexShrink:0,objectFit:'cover'}} /> : <div className="neutral-guide-cover" aria-label="دليل رونق الرقمي"><span>رَوْنَق</span><small>PDF</small></div>}
          <div>
            <div style={{fontSize:13,fontWeight:900,color:T1,marginBottom:2}}>{settings.product_name}</div>
            <div style={{fontSize:12,color:T3,display:'flex',alignItems:'center',gap:5,flexWrap:'wrap'}}>
              دليل رونق لتدريب العاملة وتنظيم البيت
              <span style={{display:'inline-flex',alignItems:'center',gap:3,fontWeight:700,color:P,background:'#fff',padding:'1px 7px',borderRadius:999,border:`1px solid ${BR}`}}>
                {languages.find(l=>l.language_code===bookLanguage)?.name_ar ?? 'اختاري لغة الدليل'}
              </span>
            </div>
            <div style={{fontSize:14,fontWeight:700,color:P,marginTop:6}}>تحميل بعد تأكيد الدفع</div>
          </div>
        </div>
        <p style={{fontSize:14,color:T2,lineHeight:1.8,marginBottom:18}}>تقدرين تحمّلين نفس ملف الدليل حتى {arabicNumber(settings.downloads_limit)} مرات إجمالاً، باللغة اللي اخترتيها. الطلب يشمل نسخة بلغة واحدة.</p>
        </details>
        <div style={{borderTop:`1px solid ${BR}`,paddingTop:14,marginBottom:14}}>
          <div style={{display:'flex',justifyContent:'space-between',fontSize:13,marginBottom:9}}>
            <span style={{color:T3}}>سعر الدليل</span>
            <span style={{display:'flex',alignItems:'baseline',gap:6}}>
              <span style={{fontWeight:700,color:T3,textDecoration:'line-through',fontSize:12}}>{arabicNumber(settings.product_original_price)} د.ك</span>
              <span style={{fontWeight:900,color:P}}>{priceLabel}</span>
            </span>
          </div>
          <p style={{fontSize:13,color:T2,lineHeight:1.8}}>منتج رقمي — لا يوجد شحن ورقي.</p>
        </div>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'12px 0',borderTop:`1px solid ${BR}`,marginBottom:20}}>
          <span style={{fontSize:14,fontWeight:900,color:T1}}>الإجمالي</span>
          <span style={{fontSize:26,fontWeight:900,color:P,letterSpacing:-0.5}}>{arabicNumber(price)} <span style={{fontSize:13,fontWeight:400,color:T3,letterSpacing:'normal'}}>د.ك</span></span>
        </div>
        <p aria-live="polite" style={{fontSize:15,fontWeight:800,color:P,background:PL,borderRadius:10,padding:12,marginBottom:16}}>{bookLanguage ? `نسختج: ${languages.find(l=>l.language_code===bookLanguage)?.name_ar} فقط` : 'اختاري لغة واحدة من الخيارات أعلاه'}</p>
        <div ref={policyField}><PolicyConsent checked={policyAccepted} onChange={value => { setPolicyAccepted(value); setPolicyError('') }} purchase /></div>
        {policyError ? <p role="alert" className="consent-error">{policyError}</p> : null}
        <button type="submit" disabled={loading || !languages.length} aria-busy={loading} aria-describedby={languageError?'checkout-payment-language-error':undefined} style={{width:'100%',height:52,background:loading?'#8b6dd4':P,color:'#fff',border:'none',borderRadius:12,fontSize:15,fontWeight:900,cursor:loading?'wait':'pointer',fontFamily:"var(--font-tajawal),'Segoe UI',Tahoma,'Geeza Pro',Arial,sans-serif",boxShadow:'0 2px 12px rgba(103,71,178,.28)'}}>
          {loading?'جاري التحويل لبوابة الدفع...':`ادفعي الآن — ${priceLabel}`}
        </button>
        <p ref={paymentLanguageError} id="checkout-payment-language-error" tabIndex={-1} aria-live="polite" className={languageError?'consent-error':undefined} style={{marginTop:languageError?10:0,marginBottom:0}}>
          {languageError && <>{languageError} <button type="button" onClick={()=>document.querySelector<HTMLButtonElement>('.checkout-lang-grid [role="radio"]')?.focus()} style={{background:'none',border:0,padding:0,color:'inherit',textDecoration:'underline',font:'inherit',cursor:'pointer'}}>اختيار اللغة</button></>}
        </p>
        <p style={{textAlign:'center',fontSize:12,color:T3,marginTop:12}}>للمساعدة: <a className="checkout-support" href={`mailto:${settings.email}`} dir="ltr" style={{color:P,textDecoration:'underline'}}>{settings.email}</a></p>
        <div style={{flex:1}}/>
        <Link className="checkout-back" href="/" style={{display:'block',textAlign:'center',fontSize:12,color:T3,marginTop:20,textDecoration:'none'}}>← العودة للرئيسية</Link>
      </div>
    </form></main>
  )
}
