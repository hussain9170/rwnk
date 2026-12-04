const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
function load(path, deps = {}, extra = {}) {
  const mod = { exports: {} }
  const source = fs.readFileSync(path, 'utf8').replace(/await import\('([^']+)'\)/g, "await Promise.resolve(require('$1'))")
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, {
    exports: mod.exports, require: name => { if (!(name in deps)) throw Error(name); return deps[name] },
    URL, AbortSignal, AbortController, setTimeout, clearTimeout, fetch, console: { warn() {}, error() {}, log() {} },
    process: { env: { MYFATOORAH_API_KEY: 'test-only', NEXT_PUBLIC_APP_URL: 'https://rwnak.example.test' } }, ...extra,
  })
  return mod.exports
}
const methods = load('src/lib/payment-method.ts')
const gateway = load('src/lib/myfatoorah-payment.ts')
const payload = { email: 'test@example.test', amount: 5, purchaseId: 'order-test', callbackUrl: 'https://rwnak.example.test/callback', errorUrl: 'https://rwnak.example.test/callback', webhookUrl: 'https://rwnak.example.test/webhook' }
const link = 'https://portal.myfatoorah.com/pay/test-only'
const response = (Data, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => ({ IsSuccess: ok, Data }), text: async () => JSON.stringify({ IsSuccess: ok, Data }) })
;(async () => {
  for (const valid of ['kn','vm','ap']) assert.equal(methods.isPaymentMethod(valid), true)
  for (const invalid of [null,undefined,'','KN','gateway',0,{},[],true]) assert.equal(methods.isPaymentMethod(invalid), false)
  assert.equal(methods.canUseApplePay({}), false)
  assert.equal(methods.canUseApplePay({ ApplePaySession: { canMakePayments: () => false } }), false)
  assert.equal(methods.canUseApplePay({ ApplePaySession: { canMakePayments: () => true } }), true)
  assert.equal(methods.canUseApplePay({ ApplePaySession: { canMakePayments() { throw Error('blocked') } } }), false)
  assert.equal(methods.canUseApplePay({ get ApplePaySession() { throw Error('blocked') } }), false)
  for (const [url,id] of [[link,'123'],['https://demo.myfatoorah.com/pay',123],['https://portal.myfatoorah.com:443/pay','00123']]) {
    assert.equal(gateway.validateMyFatoorahPayment(url,id).invoiceId, String(id))
  }
  for (const [url,id] of [
    ['http://portal.myfatoorah.com/pay',123],['https://portal.myfatoorah.com.evil.test/pay',123],
    ['https://evilmyfatoorah.com/pay',123],['https://myfatoorah.com.evil.test/pay',123],
    ['https://evil.test/?next=https://portal.myfatoorah.com',123],['//portal.myfatoorah.com/pay',123],
    ['https://user@portal.myfatoorah.com/pay',123],['https://portal.myfatoorah.com:444/pay',123],
    [link,'12x'],[link,1.5],[link,{}],[link,null],[link,Number.MAX_SAFE_INTEGER+1],
  ]) assert.throws(() => gateway.validateMyFatoorahPayment(url,id))
  // Every selected hosted method uses discovery, not hardcoded method IDs.
  for (const method of ['kn','vm','ap']) {
    const calls = []
    const result = await gateway.initMyFatoorah({ ...payload, method }, async (url, options) => {
      const body = JSON.parse(options.body); calls.push({ url, body })
      if (url.endsWith('/InitiatePayment')) return response({ PaymentMethods: [
        { PaymentMethodCode: method, PaymentMethodId: 9, IsDirectPayment: true },
        { PaymentMethodCode: method.toUpperCase(), PaymentMethodId: 17, IsDirectPayment: false },
      ] })
      assert.equal(body.PaymentMethodId, 17)
      assert.equal(body.InvoiceValue, 5)
      assert.equal(body.CustomerEmail, payload.email)
      assert.equal(body.CustomerName, 'رونق عميل')
      assert.equal(body.DisplayCurrencyIso, 'KWD')
      assert.equal(body.Language, 'AR')
      assert.equal(body.CustomerReference, payload.purchaseId)
      assert.equal(body.UserDefinedField, payload.purchaseId)
      assert.equal(body.CallBackUrl, payload.callbackUrl)
      assert.equal(body.ErrorUrl, payload.errorUrl)
      assert.equal(body.WebhookUrl, payload.webhookUrl)
      assert.equal(body.InvoiceItems[0].UnitPrice * body.InvoiceItems[0].Quantity, 5)
      assert.equal('NotificationOption' in body, false)
      return response({ PaymentURL: link, InvoiceId: 123 })
    })
    assert.equal(calls.length, 2)
    assert.equal(calls[0].body.InvoiceAmount, 5)
    assert.equal(calls[0].body.CurrencyIso, 'KWD')
    assert.equal(calls[1].url.endsWith('/ExecutePayment'), true)
    assert.equal(result.paymentUrl, link); assert.equal(result.invoiceId, '123')
  }
  // Failure at either optional step must reach the original SendPayment path.
  for (const failure of ['missing','direct-only','network-init','http-init','json-init','timeout-init','network-execute','http-execute','json-execute','timeout-execute','bad-url','bad-id','direct-response']) {
    const calls = []
    const result = await gateway.initMyFatoorah({ ...payload, method: 'kn' }, async (url, options) => {
      calls.push(url)
      if (url.endsWith('/SendPayment')) {
        assert.equal(JSON.parse(options.body).NotificationOption, 'LNK')
        return response({ InvoiceURL: link, InvoiceId: 456 })
      }
      const step = url.endsWith('/InitiatePayment') ? 'init' : 'execute'
      if (failure === `network-${step}`) throw Error('network unavailable')
      if (failure === `timeout-${step}`) throw new DOMException('timeout', 'TimeoutError')
      if (failure === `http-${step}`) return response(null,false)
      if (failure === `json-${step}`) return { ok: true, json: async () => { throw Error('not JSON') } }
      if (step === 'init') return response({ PaymentMethods: failure === 'missing' ? [] : [{ PaymentMethodCode:'kn', PaymentMethodId:1, IsDirectPayment: failure === 'direct-only' }] })
      return response({ PaymentURL: failure === 'bad-url' ? 'https://evil.test/pay' : link, InvoiceId: failure === 'bad-id' ? 'not-an-id' : 123, IsDirectPayment: failure === 'direct-response' })
    })
    assert.equal(calls.at(-1).endsWith('/SendPayment'), true, failure)
    assert.equal(calls.filter(x => x.endsWith('/SendPayment')).length, 1)
    assert.equal(result.invoiceId, '456', failure)
  }
  const legacyCalls=[]
  await gateway.initMyFatoorah(payload, async (url,options) => { legacyCalls.push(url); assert.equal('PaymentMethodId' in JSON.parse(options.body), false); return response({ InvoiceURL: link, InvoiceId: 123 }) })
  assert.equal(legacyCalls.length, 1); assert.equal(legacyCalls[0].endsWith('/SendPayment'), true)
  // Warm requests skip discovery, but still create a distinct invoice. Expiry,
  // amount changes and gateway failures must force a fresh discovery.
  let now = 1000, discoveries = 0, executions = 0, rejectExecution = false
  const cachedGateway = load('src/lib/myfatoorah-payment.ts', {}, { Date: { now: () => now } })
  const cachedRequest = async (url) => {
    if (url.endsWith('/InitiatePayment')) {
      discoveries++
      return response({ PaymentMethods: [{ PaymentMethodCode: 'kn', PaymentMethodId: 1, IsDirectPayment: false }] })
    }
    if (url.endsWith('/SendPayment')) return response({ InvoiceURL: link, InvoiceId: 999 })
    executions++
    if (rejectExecution) throw Error('gateway unavailable')
    return response({ PaymentURL: link, InvoiceId: 100 + executions })
  }
  const cachedPay = amount => cachedGateway.initMyFatoorah({ ...payload, amount, method: 'kn' }, cachedRequest)
  assert.equal((await cachedPay(5)).invoiceId, '101')
  assert.equal((await cachedPay(5)).invoiceId, '102')
  assert.equal(discoveries, 1, 'warm checkout omits one gateway round trip')
  await cachedPay(6)
  assert.equal(discoveries, 2, 'different amount never reuses discovery')
  now += 60_001
  await cachedPay(5)
  assert.equal(discoveries, 3, 'expired metadata is refreshed')
  rejectExecution = true
  assert.equal((await cachedPay(5)).invoiceId, '999')
  rejectExecution = false
  await cachedPay(5)
  assert.equal(discoveries, 4, 'failed execution invalidates metadata')
  // Atomic method ownership: mixed concurrent requests cannot overwrite/reuse.
  const attempt = load('src/lib/payment-attempt.ts', { 'node:crypto': require('node:crypto') })
  const row = { id:'test',status:'pending',payment_ref:null,method:null,transaction_details:null }
  const db = { from() { let changes, filters=[]; const q={ update(v){changes=v;return q},eq(k,v){filters.push([k,v]);return q},is(k,v){filters.push([k,v]);return q},select(){return q},
    async maybeSingle(){if(filters.some(([k,v])=>row[k]!==v))return{data:null};Object.assign(row,changes);return{data:{...row}}},async single(){return{data:{...row}}} };return q } }
  const concurrent = await Promise.all(['kn','vm','kn','ap',null].map(method=>attempt.reservePaymentAttempt(db,'test',method)))
  assert.equal(concurrent.filter(x=>x.state==='claimed').length, 1)
  assert.equal(row.method,'kn')
  assert.equal(concurrent[1].state,'method_mismatch')
  assert.equal(concurrent[2].state,'busy')
  const claim=concurrent[0].claim
  assert.equal(await attempt.savePaymentAttempt(db,'test','wrong','123',link),false)
  assert.equal(await attempt.savePaymentAttempt(db,'test',claim,'123',link),true)
  assert.equal((await attempt.reservePaymentAttempt(db,'test','kn')).state,'ready')
  assert.equal((await attempt.reservePaymentAttempt(db,'test','vm')).state,'method_mismatch')
  assert.equal(row.payment_ref,'123')
  row.method=null
  assert.equal((await attempt.reservePaymentAttempt(db,'test')).state,'ready','legacy saved attempt stays reusable')
  // API validation runs before reserving a row or contacting a real gateway.
  const api = load('src/app/api/payment/initiate/route.ts', {
    '@/lib/myfatoorah-payment':gateway,'@/lib/payment-method':methods,'@/lib/payment-attempt':attempt,
    '@/lib/purchase-access':{},'@/lib/public-rate-limit':{publicRateLimit:async()=>null},
    'next/server':{NextResponse:{json:(body,options)=>({body,...options})}},
    '@/lib/env':{getSupabaseServerEnv(){throw Error('Must not access DB for invalid method')}},
  })
  for (const method of ['','KN',null,0,[],{},'other']) assert.equal((await api.POST({json:async()=>({purchaseId:'test',method})})).status,400)
  // Exercise the real API + reservation + gateway fallback + persistence.
  Object.assign(row, {status:'pending',payment_ref:null,method:null,transaction_details:null,email:payload.email,amount:5})
  const routeCalls=[]
  const fullApi = load('src/app/api/payment/initiate/route.ts', {
    '@/lib/myfatoorah-payment':{initMyFatoorah:p=>gateway.initMyFatoorah(p, async(url)=>{
      routeCalls.push(url)
      if(url.endsWith('/InitiatePayment'))return response({PaymentMethods:[]})
      return response({InvoiceURL:link,InvoiceId:789})
    })},
    '@/lib/payment-method':methods,'@/lib/payment-attempt':attempt,
    '@/lib/purchase-access':{verifyPurchaseAccess:(_id,proof)=>proof==='proof'},
    '@/lib/public-rate-limit':{publicRateLimit:async()=>null},
    'next/server':{NextResponse:{json:(body,options)=>({body,status:options?.status??200})}},
    '@/lib/env':{getSupabaseServerEnv:()=>({url:'https://db.example.test',key:'test-only'})},
    '@supabase/supabase-js':{createClient:()=>db},
  })
  const invoke=method=>fullApi.POST({json:async()=>({purchaseId:'test',access:'proof',...method})})
  assert.equal((await invoke({method:'kn'})).status,200)
  assert.equal(row.method,'kn');assert.equal(row.payment_ref,'789')
  assert.equal(row.transaction_details.checkout_invoice_id,'789')
  assert.equal(row.transaction_details.checkout_payment_url,link)
  assert.equal(routeCalls.length,2)
  assert.equal((await invoke({method:'kn'})).body.invoiceId,'789')
  assert.equal(routeCalls.length,2,'ready retry does not create another invoice')
  assert.equal((await invoke({method:'vm'})).status,409)
  assert.equal((await invoke({})).status,409,'legacy request cannot reuse a selected-method invoice')
  assert.equal(routeCalls.length,2)
  Object.assign(row,{payment_ref:null,method:null,transaction_details:null})
  assert.equal((await invoke({})).status,200)
  assert.equal(row.method,null)
  assert.equal(routeCalls.length,3,'legacy request calls only SendPayment')
    // Client reuse includes method in both cache key and initiate body.
  const { createCheckoutSession } = load('src/lib/checkout-session.ts')
  let purchases=0;const bodies=[]
  const pay=createCheckoutSession(async(url,options)=>{
    if(url==='/api/checkout')return {ok:true,json:async()=>({purchaseId:`test-${++purchases}`,access:'proof'})}
    bodies.push(JSON.parse(options.body));return {ok:true,json:async()=>({paymentUrl:link})}
  })
  await pay({method:'kn'});await pay({method:'kn'});await pay({method:'vm'});await pay({method:'ap'});await pay({})
  assert.equal(purchases,4)
  assert.equal(bodies[0].purchaseId,bodies[1].purchaseId)
  assert.equal(bodies[0].method,'kn');assert.equal(bodies[2].method,'vm');assert.equal(bodies[3].method,'ap')
  assert.equal('method' in bodies[4],false)
  console.log('PASS: hosted kn/vm/ap, field preservation, fallback failures, URL/ID validation, legacy flow, Apple Pay capability, method-aware concurrency/reuse, API 400 validation')
})().catch(error=>{console.error(error);process.exitCode=1})
