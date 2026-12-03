// Pass the directory of a local @electric-sql/pglite install; no hosted DB used.
const assert=require('node:assert/strict'),fs=require('node:fs')
const {PGlite}=require(process.argv[2]||'@electric-sql/pglite')
;(async()=>{
 const db=new PGlite()
 await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
 create table public.purchases(id uuid primary key,status text,payment_ref text,created_at timestamptz default now());
 grant select on public.purchases to service_role;`)
 await db.exec(fs.readFileSync('supabase/migrations/20261203020739_payment_verification_retry_queue.sql','utf8'))
 await db.exec(`insert into purchases select gen_random_uuid(),'pending',i::text,now() from generate_series(1,5) i;
 insert into purchases values(gen_random_uuid(),'pending','creating:test',now()),(gen_random_uuid(),'completed','6',now()),(gen_random_uuid(),'failed','7',now()),(gen_random_uuid(),'pending','8',now()-interval '25 hours');`)
 const claim=()=>db.query('select * from claim_payment_verifications()')
 const first=await claim(),second=await claim(),third=await claim()
 assert.equal(first.rows.length,3);assert.equal(second.rows.length,2);assert.equal(third.rows.length,0)
 assert.equal(new Set([...first.rows,...second.rows].map(r=>r.purchase_id)).size,5,'claimed batches never overlap')
 assert.ok(first.rows.every(r=>r.attempts===1&&new Date(r.next_attempt_at)>new Date(r.created_at)))
 const id=first.rows[0].purchase_id
 await db.query("update purchases set status='completed' where id=$1",[id])
 await db.exec("update payment_verification_retries set lease_until=now()-interval '1 second',next_attempt_at=now()-interval '1 second'")
 const again=await claim();assert.equal(again.rows.length,3);assert.ok(again.rows.every(r=>r.purchase_id!==id))
 const stale=await db.query('update payment_verification_retries set last_error=\'stale\' where purchase_id=$1 and attempts=0 returning *',[again.rows[0].purchase_id]);assert.equal(stale.rows.length,0)
 await db.exec("update payment_verification_retries set attempts=12,lease_until=null,next_attempt_at=now()")
 assert.equal((await claim()).rows.length,0)
 const exhausted=await db.query("select count(*)::int as n from payment_verification_retries q join purchases p on p.id=q.purchase_id where q.stopped_at is not null and p.status='pending'");assert.equal(exhausted.rows[0].n,4)
 await db.exec('set role anon')
 await assert.rejects(claim,/permission denied/)
 await assert.rejects(()=>db.query('select * from payment_verification_retries'),/permission denied/)
 await db.exec('reset role; set role service_role')
 assert.equal((await claim()).rows.length,0)
 await db.exec('reset role')
 // A queued order ages out at 24h and is flagged instead of retried forever.
 await db.exec("update purchases set created_at=now()-interval '25 hours' where status='pending';update payment_verification_retries set stopped_at=null,attempts=1,lease_until=null where purchase_id in(select id from purchases where status='pending')")
 assert.equal((await claim()).rows.length,0)
 assert.equal((await db.query("select count(*)::int as n from payment_verification_retries where stopped_at is not null")).rows[0].n,4)
 await db.close()
 console.log('PASS: migration executes in PostgreSQL; queue eligibility, batch cap, leases, backoff, terminal states, stale acknowledgements, retry cap, 24h expiry and role privileges')
})().catch(e=>{console.error(e);process.exitCode=1})
