import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { getAdminDb } from '@/lib/admin-db'
import { updateWithSchemaFallback, getSingletonRow } from '@/lib/db-resilience'

// Reads the single product row (there's only ever one — this is a
// single-product store) so the admin UI can show the current file/version.
// products' seed INSERT targets an explicit fixed id, so it's not exposed
// to the same "ON CONFLICT DO NOTHING with no real conflict target"
// duplication bug store_settings hit — but nothing at the DB level actually
// prevents a second row from ever existing here either, so this uses the
// same resilient singleton read as a defensive measure, not because a
// duplicate has been observed.
export async function GET(request: NextRequest) {
  const { error: authErr } = await requireAdmin(request)
  if (authErr) return authErr

  const sb = getAdminDb()
  const { data, error } = await getSingletonRow(sb, 'products')
  if (error) {
    console.error(`[admin/product-file GET] ${error.message}`)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  return NextResponse.json({ data })
}

// Points the product at newly-uploaded PDF(s) and bumps the corresponding
// version string(s). Accepts the legacy single-file fields (file_path/
// version) for backward compat, plus the bilingual fields (file_path_ar/
// version_ar/file_path_en/version_en) added for the two-language digital
// product feature — the admin UI now always sends the _ar/_en fields; the
// legacy fields remain accepted so nothing else that might call this route
// breaks.
const STRING_FIELDS = ['file_path', 'version', 'file_path_ar', 'version_ar', 'file_path_en', 'version_en'] as const

export async function PATCH(request: NextRequest) {
  const { error: authErr } = await requireAdmin(request)
  if (authErr) return authErr

  const body = await request.json()
  const payload: Record<string, string> = {}
  for (const key of STRING_FIELDS) {
    if (typeof body?.[key] === 'string') payload[key] = body[key]
  }
  if (Object.keys(payload).length === 0) return NextResponse.json({ error: 'لا يوجد تغيير' }, { status: 400 })

  const sb = getAdminDb()
  const { data: existing, error: findErr } = await getSingletonRow<{ id: string }>(sb, 'products', 'id')
  if (findErr || !existing) {
    console.error(`[admin/product-file PATCH] could not resolve the product row to update: ${findErr?.message ?? 'no row found'}`)
    return NextResponse.json({ error: findErr?.message ?? 'المنتج غير موجود' }, { status: 500 })
  }

  // New bilingual uploads update both the legacy product fields and the
  // download source-of-truth (book_languages) in one database transaction.
  const languages = (['ar', 'en'] as const).filter(language => payload[`file_path_${language}`])
  if (languages.length) {
    if (languages.length !== 1) return NextResponse.json({error:'ارفعي واحفظي لغة واحدة في كل مرة'}, {status:400})
    const language = languages[0]
    const { error: saveError } = await sb.rpc('replace_product_pdf', {
      p_product_id: existing.id, p_language: language, p_path: payload[`file_path_${language}`], p_version: payload[`version_${language}`] ?? '1.0',
    })
    if (saveError) return NextResponse.json({error:'تعذّر حفظ ملف اللغة. الملف السابق باقٍ؛ حاولي لاحقاً.'}, {status:503})
    const { data, error: readError } = await getSingletonRow(sb, 'products')
    if (readError) return NextResponse.json({error:'تم الحفظ؛ حدّثي الصفحة لمراجعة الملف'}, {status:503})
    return NextResponse.json({data,droppedFields:[]})
  }
  const { data, error, droppedFields } = await updateWithSchemaFallback(sb, 'products', 'id', existing.id, payload)
  if (error) return NextResponse.json({error:'تعذّر حفظ الملف'}, {status:503})
  return NextResponse.json({data,droppedFields})
}
