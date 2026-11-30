import { supabase } from './supabase'

export async function uploadBookPdf(file: File, languageCode: string, onProgress: (pct: number) => void): Promise<{ path: string }> {
  if (file.type !== 'application/pdf' || file.size <= 0 || file.size > 50 * 1024 * 1024) throw new Error('اختاري ملف PDF بحجم حتى 50 ميجابايت')
  onProgress(10)
  const res = await fetch('/api/admin/book-languages/upload-url', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ languageCode, fileName: file.name, fileSize: file.size, mimeType: file.type }),
  })
  const prepared = await res.json().catch(() => null)
  if (!res.ok || !prepared?.path || !prepared?.token) throw new Error(prepared?.error ?? 'تعذّر تحضير رفع الملف')
  onProgress(35)
  const { error } = await supabase.storage.from('products').uploadToSignedUrl(prepared.path, prepared.token, file, { contentType: 'application/pdf' })
  if (error) throw new Error('تعذّر رفع الملف إلى التخزين، حاولي مرة أخرى')
  onProgress(100)
  return { path: prepared.path }
}
