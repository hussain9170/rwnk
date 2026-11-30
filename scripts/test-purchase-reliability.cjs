const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript')
function load(path,deps={},extra={}) {
 const mod={exports:{}}
 const source=fs.readFileSync(path,'utf8').replace(/await import\('([^']+)'\)/g,"await Promise.resolve(require('$1'))")
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
  exports:mod.exports,require:n=>{if(!(n in deps))throw Error(n);return deps[n]},fetch,URL,Buffer,AbortSignal,setTimeout,clearTimeout,console,Date,process:{env:{}},...extra,
 })
 return mod.exports
}
const validation=load('src/lib/validation.ts')
;(async()=>{
 for(const email of ['buyer@example.com','buyer+guide@gmail.com','a.b@sub.example.co.uk'])assert.equal(validation.isValidEmail(email),true,email)
 for(const email of ['buyer@gmail..com','a..b@gmail.com','.a@gmail.com','a.@gmail.com','a@-gmail.com','a@gmail-.com','<a>@gmail.com','a@localhost','a@foo.c','a@foo .com'])assert.equal(validation.isValidEmail(email),false,email)
 let network=0
 const email=load('src/lib/email.ts',{'./validation.ts':validation},{process:{env:{RESEND_API_KEY:'test-only',EMAIL_FROM:'store@example.test'}},fetch:async()=>{network++;return{ok:false,status:422,text:async()=>''}}})
 const sample={to:'buyer@gmail..com',language:'ar',storeName:'Test',productName:'Test',invoiceNumber:'TEST',amount:5,currency:'KWD',purchaseDate:'2026-11-01',successUrl:'https://example.test/success',supportEmail:'support@example.test',websiteUrl:'https://example.test'}
 assert.equal((await email.sendPurchaseConfirmationEmail(sample)).reason,'invalid_email');assert.equal(network,0)
 const rejected=await email.sendPurchaseConfirmationEmail({...sample,to:'buyer@example.test'})
 assert.equal(rejected.retryable,false);assert.equal(rejected.reason,'provider_rejected');assert.equal(network,1)
 const writes=[];let active=0,maxActive=0
 const jobs=[{purchase_id:'one',attempts:1,payload:{to:'good@example.test'}},{purchase_id:'two',attempts:2,payload:{to:'bad@example..test'}},{purchase_id:'three',attempts:3,payload:{to:'retry@example.test'}}]
 const db={rpc:async()=>({data:jobs}),from(){let values,filters=[];const q={update(v){values=v;return q},eq(k,v){filters.push([k,v]);return q},is(k,v){filters.push([k,v]);writes.push({values,filters});return Promise.resolve({error:null})}};return q}}
 const queue=load('src/lib/purchase-mail-queue.ts',{'./email':{sendPurchaseConfirmationEmail:async p=>{active++;maxActive=Math.max(maxActive,active);await Promise.resolve();active--;return p.to.startsWith('good')?{ok:true,providerId:'provider-test'}:p.to.startsWith('bad')?{ok:false,reason:'invalid_email',retryable:false}:{ok:false,reason:'send_failed',retryable:true}}},'./db-resilience':{},'./purchase-access':{}})
 const result=await queue.flushPurchaseEmails(db)
 assert.equal(result.sent,1);assert.equal(maxActive,3,'bounded claimed batch runs concurrently')
 assert.equal(writes[0].values.provider_id,'provider-test');assert.ok(writes[1].values.stopped_at);assert.equal(writes[2].values.stopped_at,null)
 assert.ok(writes.every(x=>x.filters.some(([k])=>k==='attempts')&&x.filters.some(([k,v])=>k==='sent_at'&&v===null)))
 // A completely broken network must still stop polling. No overlap.
 let pending=[],stops=0,checks=0
 const polling=load('src/lib/purchase-poll.ts',{}, {setTimeout:fn=>{pending.push(fn);return pending.length},clearTimeout:()=>{}})
 polling.startPurchasePolling(async()=>{checks++;throw Error('offline')},()=>stops++,1,3)
 while(pending.length)await pending.shift()()
 assert.equal(checks,3);assert.equal(stops,1)
 checks=0;stops=0
 polling.startPurchasePolling(async()=>{checks++;return true},()=>stops++,1,3)
 while(pending.length)await pending.shift()()
 assert.equal(checks,1);assert.equal(stops,0)
 const attempt=load('src/lib/payment-attempt.ts',{'node:crypto':require('node:crypto')})
 let row={id:'p',status:'pending',payment_ref:'creating:original',transaction_details:null},failFirst=true
 const attemptDb={from(){let values,filters=[];const q={update(v){values=v;return q},eq(k,v){filters.push([k,v]);return q},select(){return q},async maybeSingle(){if(filters.some(([k,v])=>row[k]!==v))return{data:null};if(failFirst){failFirst=false;return{data:null,error:{message:'temporary'}}}Object.assign(row,values);return{data:row}},async single(){return{data:row}}};return q}}
 assert.equal(await attempt.savePaymentAttempt(attemptDb,'p','creating:original','123','https://portal.myfatoorah.com/pay'),true)
 assert.equal(row.payment_ref,'123')
 assert.equal(await attempt.releaseRejectedPaymentAttempt(attemptDb,'p','creating:original'),false,'never clear an already saved invoice')
 row.payment_ref='creating:next';assert.equal(await attempt.releaseRejectedPaymentAttempt(attemptDb,'p','creating:next'),true);assert.equal(row.payment_ref,null)
 const mf=load('src/lib/myfatoorah-payment.ts')
 const invoice={email:'buyer@example.test',amount:5,purchaseId:'p',callbackUrl:'https://example.test/cb',errorUrl:'https://example.test/cb',webhookUrl:'https://example.test/cb'}
 for(const status of [400,401,403,422,408,429,500])await assert.rejects(mf.initMyFatoorah(invoice,async()=>({ok:false,status,text:async()=>JSON.stringify({IsSuccess:false,Message:'rejected'})})),e=>e.safeToRetry===[400,401,403,422].includes(status))
 await assert.rejects(mf.initMyFatoorah(invoice,async()=>{throw Error('timeout')}),e=>!e.safeToRetry)
 // Real recovery handler: reference, amount, paid status and CAS all matter.
 const response={json:(body,opts)=>({body,status:opts?.status??200})}
 let verdict={InvoiceId:123,CustomerReference:'p',InvoiceValue:5,InvoiceStatus:'Paid'},updates=0,confirmed=0,allowed=true
 row={id:'p',status:'pending',payment_ref:'creating:original',amount:5}
 const recoverDb={from(){const q={select(){return q},eq(){return q},single:async()=>({data:row}),update(){updates++;return q},maybeSingle:async()=>({data:allowed?{id:'p'}:null})};return q}}
 const recover=load('src/app/api/admin/orders/[id]/payment-recovery/route.ts',{
  'next/server':{NextResponse:response,NextRequest:class{constructor(url,init){this.url=url;this.init=init}}},
  '@/lib/admin-auth':{requireAdmin:async()=>({})},'@/lib/admin-db':{getAdminDb:()=>recoverDb},
  '@/app/api/payment/callback/route':{POST:async()=>{confirmed++;return{ok:true}}},
 },{fetch:async(url)=>{assert.ok(url.endsWith('/GetPaymentStatus'));return{ok:true,json:async()=>({IsSuccess:true,Data:verdict})}}})
 const invoke=()=>recover.POST({json:async()=>({invoiceId:'123'})},{params:Promise.resolve({id:'p'})})
 for(const patch of [{CustomerReference:'wrong'},{InvoiceValue:6},{InvoiceStatus:'Pending'},{InvoiceId:999}]){
  const original={...verdict};Object.assign(verdict,patch);assert.equal((await invoke()).status,409);verdict=original
 }
 assert.equal(updates,0);assert.equal(confirmed,0)
 allowed=false;assert.equal((await invoke()).status,409);assert.equal(confirmed,0)
 allowed=true;assert.equal((await invoke()).status,200);assert.equal(confirmed,1)
 // Direct uploader sends metadata only to the app; bytes go to private Storage.
 let metadata,uploadedFile,progress=[]
 const file={name:'guide.pdf',type:'application/pdf',size:10*1024*1024}
 const uploader=load('src/lib/upload-book-pdf.ts',{'./supabase':{supabase:{storage:{from:bucket=>{assert.equal(bucket,'products');return{uploadToSignedUrl:async(path,token,bytes)=>{uploadedFile=bytes;assert.equal(token,'scoped-token');return{error:null}}}}}}}},
 {fetch:async(url,options)=>{assert.equal(url,'/api/admin/book-languages/upload-url');metadata=JSON.parse(options.body);return{ok:true,json:async()=>({path:'books/ar/test.pdf',token:'scoped-token'})}}})
 assert.equal((await uploader.uploadBookPdf(file,'ar',n=>progress.push(n))).path,'books/ar/test.pdf')
 assert.equal(metadata.languageCode,'ar');assert.equal(metadata.fileSize,file.size);assert.equal(uploadedFile,file);assert.equal(progress.at(-1),100)
 await assert.rejects(uploader.uploadBookPdf({...file,size:51*1024*1024},'ar',()=>{}))
 // Checkout stores the server's download quota, never a submitted override.
 let purchasePayload,inserted=0
 const checkout=load('src/app/api/checkout/route.ts',{
  '@/lib/validation':validation,
  '@/lib/tiktok-consent':{tiktokConsentId:()=>null},
  '@/lib/purchase-access':{createPurchaseAccess:()=> 'proof'},
  '@/lib/public-rate-limit':{publicRateLimit:async()=>null},
  'next/server':{NextResponse:response},
  '@/lib/env':{getSupabaseServerEnv:()=>({url:'https://db.test',key:'test-only'})},
  '@/lib/db-resilience':{getSingletonRow:async(_db,_table,columns)=>{assert.ok(columns.includes('downloads_limit'));return{data:{product_id:'product-test',product_price:5,product_currency:'KWD',downloads_limit:7}}},insertWithSchemaFallback:async(_db,_table,payload)=>{inserted++;purchasePayload=payload;return{data:{id:'test',amount:5,currency:'KWD'},droppedFields:[]}}},
  '@/lib/snap-consent':{parseSnapConsent:()=>null},
  '@/lib/policy-consent':{POLICY_VERSION:'test'},
  '@/lib/snap-attribution':{},
  '@supabase/supabase-js':{createClient:()=>({from(){const q={select(){return q},eq(){return q},maybeSingle:async()=>({data:{language_code:'en',file_path:'books/en/test.pdf'}})};return q}})},
 })
 const checkoutRequest=email=>({json:async()=>({email,bookLanguage:'en',expectedPrice:5,policyAccepted:true,policyVersion:'test',downloads_limit:999}),cookies:{get:()=>undefined},headers:{get:()=>null}})
 assert.equal((await checkout.POST(checkoutRequest('buyer@gmail..com'))).status,400);assert.equal(inserted,0)
 assert.equal((await checkout.POST(checkoutRequest('buyer@example.test'))).status,200);assert.equal(purchasePayload.downloads_limit,7)
 console.log('PASS: mailbox validation, classified mail failures, leased queue, bounded polling, quota from server settings, same-invoice persistence/recovery, direct PDF upload')
})().catch(e=>{console.error(e);process.exitCode=1})
