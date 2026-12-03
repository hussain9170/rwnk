const assert=require('node:assert/strict'), fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript')
function load(path,deps={},extra={}){
 const m={exports:{}};const src=fs.readFileSync(path,'utf8').replace(/await import\('([^']+)'\)/g,"await Promise.resolve(require('$1'))")
 vm.runInNewContext(ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:m.exports,require:n=>{if(!(n in deps))throw Error(n);return deps[n]},process:{env:{}},Date,Buffer,console,...extra});return m.exports
}
const {reconcilePendingPayments}=load('src/lib/payment-reconciliation.ts')
;(async()=>{
 const writes=[];let active=0,peak=0
 const db={rpc:async()=>({data:[{purchase_id:'paid',attempts:1},{purchase_id:'pending',attempts:12},{purchase_id:'error',attempts:2}]}),from:()=>{let values;const filters=[];const q={update(v){values=v;return q},eq(k,v){filters.push([k,v]);return q},then(resolve){writes.push({values,filters});return Promise.resolve({error:null}).then(resolve)}};return q}}
 const r=await reconcilePendingPayments(db,async id=>{active++;peak=Math.max(peak,active);await Promise.resolve();active--;if(id==='error')throw Error('network');return id==='paid'?'completed':'pending'})
 assert.equal(r.checked,3);assert.equal(r.completed,1);assert.equal(peak,3)
 assert.equal(writes[0].values.last_error,null);assert.ok(writes[1].values.stopped_at);assert.equal(writes[2].values.last_error,'verification_unavailable')
 assert.ok(writes.every(w=>w.filters.some(([k])=>k==='attempts')),'stale worker cannot ack a new claim')
 let called=0
 const missing=await reconcilePendingPayments({rpc:async()=>({error:{code:'PGRST202'}})},async()=>{called++});assert.equal(missing.available,false);assert.equal(called,0)
 const skipped=await load('src/lib/payment-reconciliation.ts',{}, {process:{env:{PAYMENT_GATEWAY:'tap'}}}).reconcilePendingPayments({},async()=>{called++});assert.equal(skipped.checked,0)
 const crypto=require('node:crypto');let mail=0,payments=0
 class Response {constructor(body,options){this.status=options.status}static json(body,options){return {body,status:options?.status??200}}}
 class Request {constructor(url,opts){this.url=url;this.opts=opts}}
 const cron=load('src/app/api/cron/purchase-emails/route.ts',{
  'node:crypto':crypto,'next/server':{NextRequest:Request,NextResponse:Response},'@/lib/env':{getSupabaseServerEnv:()=>({url:'test',key:'test'})},
  '@/app/api/payment/callback/route':{POST:async request=>{assert.equal(JSON.parse(request.opts.body).CustomerReference,'pending');payments++;return {ok:true,json:async()=>({status:'completed'})}}},
  '@/lib/payment-reconciliation':{reconcilePendingPayments:async(sb,confirm)=>({completed:await confirm('pending')==='completed'?1:0,error:false})},
  '@/lib/purchase-mail-queue':{flushPurchaseEmails:async()=>{mail++;return {sent:0,error:false}}},'@supabase/supabase-js':{createClient:()=>({})},
 },{process:{env:{PURCHASE_RETRY_SECRET:'test-only'}}})
 const unauthorized=await cron.GET({headers:new Headers()});assert.equal(unauthorized.status,401);assert.equal(mail,0);assert.equal(payments,0)
 const authorized=await cron.GET({headers:new Headers({authorization:'Bearer test-only'})});assert.equal(authorized.status,200);assert.equal(mail,1);assert.equal(payments,1)
 console.log('PASS: bounded concurrent background worker, lease acknowledgement, unavailable queue, gateway gate, cron auth and callback delegation')
})().catch(e=>{console.error(e);process.exitCode=1})
