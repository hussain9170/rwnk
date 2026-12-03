const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript')
function load(path, deps = {}, extra = {}) {
 const mod = { exports: {} }
 const source = fs.readFileSync(path, 'utf8').replace(/await import\('([^']+)'\)/g, "await Promise.resolve(require('$1'))")
 vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, {
  exports: mod.exports, require: n => { if (!(n in deps)) throw Error(n); return deps[n] },
  URL, Buffer, AbortSignal, setTimeout, console: { log(){}, warn(){}, error(){} }, Date,
  process: { env: { NEXT_PUBLIC_APP_URL: 'https://example.test' } }, ...extra,
 })
 return mod.exports
}
const verification = load('src/lib/payment-verify.ts')
const purchase = { id:'order', amount:5, currency:'KWD', status:'pending', payment_ref:'123', email:'buyer@example.test' }
const invoice = { InvoiceId:123, CustomerReference:'order', InvoiceStatus:'Paid', InvoiceValue:5, InvoiceDisplayValue:'5.000 KD', InvoiceTransactions:[] }
for (const [name, data, order, expected] of [
 ['numeric', invoice, purchase, true],
 ['string precision', {...invoice, InvoiceValue:'5.000', InvoiceDisplayValue:'5 KWD'}, {...purchase, amount:'5.000'}, true],
 ['case and whitespace', {...invoice, InvoiceDisplayValue:' 5.000 kd '}, purchase, true],
 ['underpaid', {...invoice, InvoiceValue:4}, purchase, false],
 ['overpaid', {...invoice, InvoiceValue:6}, purchase, false],
 ['one fils difference', {...invoice, InvoiceValue:4.999}, purchase, false],
 ['wrong currency', {...invoice, InvoiceDisplayValue:'5.000 USD'}, purchase, false],
 ['display amount mismatch', {...invoice, InvoiceDisplayValue:'6.000 KD'}, purchase, false],
 ['missing currency', {...invoice, InvoiceDisplayValue:undefined}, purchase, false],
 ['null amount', {...invoice, InvoiceValue:null}, purchase, false],
 ['boolean amount', {...invoice, InvoiceValue:true}, purchase, false],
 ['NaN', {...invoice, InvoiceValue:NaN}, purchase, false],
 ['infinity', {...invoice, InvoiceValue:Infinity}, purchase, false],
 ['zero', {...invoice, InvoiceValue:0}, {...purchase, amount:0}, false],
 ['negative', {...invoice, InvoiceValue:-5}, purchase, false],
 ['malformed numeric', {...invoice, InvoiceValue:'5foo'}, purchase, false],
 ['excess precision', {...invoice, InvoiceValue:'5.0001'}, purchase, false],
 ['wrong order currency', invoice, {...purchase, currency:'USD'}, false],
 ['missing order currency', invoice, {...purchase, currency:null}, false],
 ['converted card currency is not invoice currency', {...invoice, InvoiceTransactions:[{PaidCurrency:'USD',PaidCurrencyValue:'16.20'}]}, purchase, true],
 ['fees are not invoice price', {...invoice, DueDeposit:4.850}, purchase, true],
]) assert.equal(verification.matchesMyFatoorahInvoiceAmount(data, order), expected, name)
async function run(data, { method='POST', httpOK=true, success=true, status='pending', responses }={}) {
 let writes=0, linked=0, scheduled=0, calls=0
 const row={...purchase,status}
 const db={from(){const q={select(){return q},eq(){return q},single:async()=>({data:row}),update(v){writes++;Object.assign(row,v);return q},maybeSingle:async()=>({data:{id:row.id,user_id:null}})};return q}}
 const route=load('src/app/api/payment/callback/route.ts',{
  '@/lib/payment-verify':verification,
  '@/lib/tiktok-events':{flushTikTokPurchases:async()=>{}}, '@/lib/purchase-mail-queue':{flushPurchaseEmails:async()=>{}},
  '@/lib/public-rate-limit':{publicRateLimit:async()=>null},
  '@/lib/purchase-access':{purchaseSuccessUrl:()=> 'https://example.test/success',verifyPurchaseAccess:()=>true},
  'next/server':{after:()=>{scheduled++},NextResponse:{json:(body,opts)=>({body,status:opts?.status??200}),redirect:url=>({url})}},
  '@/lib/snap-capi':{flushSnapPurchases:async()=>{}}, '@/lib/env':{getSupabaseServerEnv:()=>({url:'https://example.test',key:'test'})},
  '@/lib/payment-access':{ensureUserLinked:async()=>{linked++;return null},mintDownloadToken:async()=>{}},
  '@/lib/email':{}, '@/lib/db-resilience':{}, '@supabase/supabase-js':{createClient:()=>db},
 },{setTimeout:fn=>{fn();return 0},fetch:async()=>{const response=responses?.[Math.min(calls,responses.length-1)]??data;calls++;return{ok:httpOK,status:httpOK?200:500,text:async()=>JSON.stringify({IsSuccess:success,Data:response})}}})
 const request={nextUrl:new URL('https://example.test/api/payment/callback?purchaseId=order&access=test'),json:async()=>({CustomerReference:'order',InvoiceValue:5,InvoiceDisplayValue:'5 KD',InvoiceStatus:'Paid'})}
 const result=await route[method](request)
 return{result,writes,linked,scheduled,calls,row}
}
;(async()=>{
 for(const method of ['GET','POST']) {
  for(const data of [{...invoice,InvoiceValue:4},{...invoice,InvoiceDisplayValue:'5 USD'},{...invoice,InvoiceValue:null},{...invoice,InvoiceDisplayValue:undefined}]) {
   const r=await run(data,{method})
   assert.equal(r.writes,0);assert.equal(r.linked,0);assert.equal(r.scheduled,0);assert.equal(r.calls,3,'unmatched money rechecked at most three times')
   if(method==='POST')assert.equal(r.result.body.status,'pending')
   else assert.equal(r.result.url,'https://example.test/success','mismatch goes to pending screen, not pay-again checkout')
  }
  const recovered=await run(invoice,{method,responses:[{...invoice,InvoiceValue:null},{...invoice,InvoiceDisplayValue:undefined},invoice]})
  assert.equal(recovered.calls,3);assert.equal(recovered.writes,1);assert.equal(recovered.row.status,'completed')
  const settled=await run(invoice,{method,responses:[{...invoice,InvoiceStatus:'Pending'},invoice]})
  assert.equal(settled.calls,2);assert.equal(settled.writes,1)
  const good=await run(invoice,{method})
  assert.equal(good.calls,1);assert.equal(good.writes,1);assert.equal(good.row.status,'completed');assert.equal(good.linked,1);assert.equal(good.scheduled,2)
 }
 for(const opts of [{httpOK:false},{success:false}]){const r=await run(invoice,opts);assert.equal(r.writes,0);assert.equal(r.scheduled,0)}
 const mismatch=await run({...invoice,CustomerReference:'other'});assert.equal(mismatch.writes,0);assert.equal(mismatch.calls,1,'do not retry a foreign purchase reference')
 const failed=await run({...invoice,InvoiceStatus:'Pending',InvoiceValue:null,InvoiceTransactions:[{TransactionDate:'2026-12-03',TransactionStatus:'Failed'}]});assert.equal(failed.calls,1);assert.equal(failed.row.status,'failed');assert.equal(failed.scheduled,0)
 const pending=await run({...invoice,InvoiceStatus:'Pending'});assert.equal(pending.writes,0);assert.equal(pending.calls,3)
 const completed=await run(null,{status:'completed'});assert.equal(completed.calls,0);assert.equal(completed.writes,0)
 console.log('PASS: 21 amount/currency cases; real GET/POST guards, forged webhook, provider errors, pending/failed and completed retries')
})().catch(e=>{console.error(e);process.exitCode=1})
