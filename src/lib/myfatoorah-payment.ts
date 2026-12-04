import type { PaymentMethod } from './payment-method'

// Cache only method discovery, never invoices or customer/payment data. Keep
// amount, gateway and credentials isolated; each warm instance refreshes in 60s.
const discoveryCaches = new WeakMap<typeof fetch, Map<string, { expires: number; data: { PaymentMethods?: unknown } }>>()

// Sandbox and production base URLs must never be mixed with the wrong API
// key (a live key against apitest.myfatoorah.com — or worse, a test key
// against api.myfatoorah.com — fails auth or, on some MyFatoorah accounts,
// silently exercises the wrong environment). This is a same-machine sanity
// check only (it can't see the key's own value/type), logged once per
// initiate call so a misconfigured hosting-platform env var is visible in
// server logs immediately instead of surfacing as a confusing downstream
// "payment succeeded but callback says failed" report days later.
function warnIfEnvLooksInconsistent(baseUrl: string, appUrl: string) {
  const isLiveGateway = baseUrl.includes('api.myfatoorah.com') && !baseUrl.includes('apitest')
  const isLocalApp    = appUrl.includes('localhost') || appUrl.includes('127.0.0.1')
  if (isLiveGateway && isLocalApp) {
    console.warn(`[myfatoorah] MYFATOORAH_BASE_URL is the LIVE gateway (${baseUrl}) but NEXT_PUBLIC_APP_URL is local (${appUrl}) — MyFatoorah cannot reach a localhost CallBackUrl/ErrorUrl from its servers. This will look like "payment succeeded but we never heard back."`)
  }

  if (!isLiveGateway && !isLocalApp) {
    console.warn(`[myfatoorah] MYFATOORAH_BASE_URL is the SANDBOX gateway (${baseUrl}) but NEXT_PUBLIC_APP_URL looks like a production domain (${appUrl}) — confirm this is intentional (test mode on a live domain) and not a forgotten env var before going live.`)
  }
}

export async function initMyFatoorah(payload: {
  email: string; amount: number; purchaseId: string; callbackUrl: string; errorUrl: string; webhookUrl: string; method?: PaymentMethod | null
}, request: typeof fetch = fetch) {
  const apiKey  = process.env.MYFATOORAH_API_KEY!
  const baseUrl = process.env.MYFATOORAH_BASE_URL ?? 'https://apitest.myfatoorah.com'
  warnIfEnvLooksInconsistent(baseUrl, process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000')

  // Legacy/all-methods path uses v2/SendPayment. ExecutePayment requires a
  // real PaymentMethodId obtained from InitiatePayment first, or a SessionId
  // from the embedded-payment flow — there is no documented "0 = all
  // methods" value for it. SendPayment with NotificationOption: 'LNK'
  // creates an invoice and returns a hosted InvoiceURL listing every
  // enabled payment method, which is what "PaymentMethodId: 0" was trying
  // (incorrectly) to achieve. Confirmed against the official docs
  // (docs.myfatoorah.com/docs/send-payment): "LNK" is a documented
  // NotificationOption value ("response body link only") that returns
  // Data.InvoiceURL directly — this is not a workaround, it's the
  // documented way to get a hosted payment link back in the API response.
  //
  // WebhookUrl is ALSO a documented per-request SendPayment field: "You
  // will get the webhook events for the created invoice on the specified
  // Webhook URL... If you don't add this parameter, MyFatoorah sends the
  // webhook event to the one configured in the dashboard." Setting it
  // explicitly on every invoice means webhook delivery — the ONLY
  // mechanism that can confirm a payment asynchronously after the
  // customer's browser has already left (closed tab mid-redirect, slow
  // KNET/bank settlement past our bounded GetPaymentStatus retry window) —
  // no longer silently depends on whether a portal-level webhook was ever
  // configured for this MyFatoorah account. Previously it was NOT set at
  // all, meaning webhook delivery for every invoice was entirely at the
  // mercy of an unverifiable dashboard setting.
  const requestBody = {
    CustomerName:       'رونق عميل',
    NotificationOption: 'LNK',
    DisplayCurrencyIso: 'KWD',
    CustomerEmail:      payload.email,
    InvoiceValue:       payload.amount,
    CallBackUrl:        payload.callbackUrl,
    ErrorUrl:           payload.errorUrl,
    WebhookUrl:         payload.webhookUrl,
    Language:           'AR',
    CustomerReference:  payload.purchaseId,
    UserDefinedField:   payload.purchaseId,
  }

  if (payload.method) {
    let cache = discoveryCaches.get(request)
    if (!cache) { cache = new Map(); discoveryCaches.set(request, cache) }
    const discoveryKey = JSON.stringify([baseUrl, apiKey, payload.amount, 'KWD'])
    // Discovery does not create a payment. Bound both optional calls together
    // so there is still time for SendPayment if discovery/execution fails.
    const signal = AbortSignal.timeout(8000)
    try {
      const post = async (endpoint: string, body: unknown) => {
        const response = await request(`${baseUrl}/v2/${endpoint}`, {
          method: 'POST', redirect: 'error',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(body), signal,
        })
        const json = await response.json()
        if (!response.ok || json?.IsSuccess !== true) throw new Error('Gateway request failed')
        return json.Data
      }
      const cached = cache.get(discoveryKey)
      const discovery = cached && cached.expires > Date.now()
        ? cached.data
        : await post('InitiatePayment', { InvoiceAmount: payload.amount, CurrencyIso: 'KWD' })
      if (Array.isArray(discovery?.PaymentMethods) && discovery.PaymentMethods.length) {
        if (cache.size >= 32) cache.clear()
        cache.set(discoveryKey, { data: discovery, expires: cached && cached.expires > Date.now() ? cached.expires : Date.now() + 60_000 })
      }
      const selected = Array.isArray(discovery?.PaymentMethods) && discovery.PaymentMethods.find((m: any) =>
        typeof m?.PaymentMethodCode === 'string' && m.PaymentMethodCode.toLowerCase() === payload.method &&
        m.IsDirectPayment !== true && String(m.IsDirectPayment).toLowerCase() !== 'true' &&
        Number.isSafeInteger(m.PaymentMethodId) && m.PaymentMethodId > 0)
      if (!selected) throw new Error('Selected hosted method unavailable')
      const { NotificationOption: _notificationOption, ...invoice } = requestBody
      const executed = await post('ExecutePayment', {
        ...invoice, PaymentMethodId: selected.PaymentMethodId,
        InvoiceItems: [{ ItemName: 'دليل رونق', Quantity: 1, UnitPrice: payload.amount }],
      })
      if (executed?.IsDirectPayment === true) throw new Error('Unexpected direct payment response')
      return validateMyFatoorahPayment(executed?.PaymentURL, executed?.InvoiceId)
    } catch {
      cache.delete(discoveryKey)
      // No card data/direct charging is used. Only the fallback URL will ever
      // reach the customer; its invoice becomes the stored verification ref.
      console.warn(`[myfatoorah] selected method ${payload.method} unavailable; falling back to SendPayment`)
    }
  }

  const sendRes = await request(`${baseUrl}/v2/SendPayment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(15000),
  })

  const rawBody = await sendRes.text()
  let send: any
  try {
    send = JSON.parse(rawBody)
  } catch {
    // A non-JSON body (HTML error page, empty body, proxy error) almost
    // always means the wrong base URL, an unreachable host, or an
    // authorization failure returning a non-API error page — none of which
    // surface any usable detail from send.Message, so log the raw response.
    console.error(`[myfatoorah/SendPayment] non-JSON response (HTTP ${sendRes.status}) — likely wrong MYFATOORAH_BASE_URL or an auth/proxy failure. Provider response redacted`)
    throw new Error(`MyFatoorah returned a non-JSON response (HTTP ${sendRes.status})`)
  }


  if (!sendRes.ok) {
    console.error(`[myfatoorah/SendPayment] HTTP ${sendRes.status} — ${send.Message ?? 'no message'}`)
  }
  if (!send.IsSuccess) {
    const detail = send.ValidationErrors?.map((e: any) => `${e.Name}: ${e.Error}`).join('; ')
    const error = new Error(detail || send.Message || `MyFatoorah error (HTTP ${sendRes.status})`) as Error & { safeToRetry?: boolean }
    // Only explicit validation/auth rejection, with no invoice, proves that
    // this final request created nothing. Never release for 5xx/timeouts.
    error.safeToRetry = send.IsSuccess === false && !send.Data?.InvoiceId && [400, 401, 403, 422].includes(sendRes.status)
    throw error
  }
  if (!send.Data?.InvoiceURL || !send.Data?.InvoiceId) {
    console.error('[myfatoorah/SendPayment] IsSuccess=true but Data.InvoiceURL/InvoiceId missing', JSON.stringify(send))
    throw new Error('MyFatoorah response missing InvoiceURL/InvoiceId')
  }
  if (payload.method) return validateMyFatoorahPayment(send.Data.InvoiceURL, send.Data.InvoiceId)
  return { paymentUrl: send.Data.InvoiceURL as string, invoiceId: send.Data.InvoiceId.toString() as string }
}

// Match the existing CSP's https://*.myfatoorah.com boundary, with no
// credentials, nonstandard ports, or lookalike/suffix domains.
export function validateMyFatoorahPayment(paymentUrl: unknown, invoiceId: unknown) {
  if (typeof paymentUrl !== 'string') throw new Error('Invalid payment URL')
  const url = new URL(paymentUrl)
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.myfatoorah.com') ||
      url.username || url.password || (url.port && url.port !== '443')) throw new Error('Untrusted payment URL')
  if (!['string', 'number'].includes(typeof invoiceId) || !/^[0-9]+$/.test(String(invoiceId)) ||
      (typeof invoiceId === 'number' && !Number.isSafeInteger(invoiceId))) throw new Error('Invalid invoice ID')
  return { paymentUrl, invoiceId: String(invoiceId) }
}
