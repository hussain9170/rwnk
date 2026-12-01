import Link from 'next/link'
import { notFound } from 'next/navigation'
import Navbar from '@/components/layout/Navbar'
import Footer from '@/components/layout/Footer'
import { GUIDES } from '@/lib/guides'
import { SITE_URL, SHARE_IMAGE, publicMetadata, breadcrumbs, jsonLd, formatGuideDate } from '@/lib/seo'

export const dynamicParams = false
export function generateStaticParams() { return GUIDES.map(guide => ({ slug: guide.slug })) }
type Props = { params: Promise<{ slug: string }> }

export async function generateMetadata({ params }: Props) {
  const { slug } = await params
  const guide = GUIDES.find(item => item.slug === slug)
  if (!guide) notFound()
  const base = publicMetadata(guide.title, guide.description, `/guides/${slug}`)
  return { ...base, openGraph: { ...base.openGraph, type: 'article' as const, publishedTime: `${guide.published}T00:00:00+03:00`, modifiedTime: `${guide.updated}T00:00:00+03:00`, authors: ['رَوْنَق'] } }
}

export default async function GuidePage({ params }: Props) {
  const { slug } = await params
  const guide = GUIDES.find(item => item.slug === slug)
  if (!guide) notFound()
  const path = `/guides/${slug}`
  const article = { '@context': 'https://schema.org', '@type': 'Article', '@id': `${SITE_URL}${path}#article`, headline: guide.title, abstract: guide.answer, isPartOf: { '@id': `${SITE_URL}/#website` }, description: guide.description, inLanguage: 'ar', image: SHARE_IMAGE.url, mainEntityOfPage: `${SITE_URL}${path}`, datePublished: `${guide.published}T00:00:00+03:00`, dateModified: `${guide.updated}T00:00:00+03:00`, author: { '@id': `${SITE_URL}/#organization`, '@type': 'Organization', name: 'رَوْنَق', url: `${SITE_URL}/about` }, publisher: { '@id': `${SITE_URL}/#organization`, '@type': 'Organization', name: 'رَوْنَق', url: SITE_URL, logo: { '@type': 'ImageObject', url: `${SITE_URL}/logo-icon.png` } } }
  return <><Navbar /><main className="guides-shell guide-article">
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd([article, breadcrumbs([{ name: 'الرئيسية', path: '/' }, { name: 'نصائح منزلية', path: '/guides' }, { name: guide.title, path }])]) }} />
    <nav aria-label="مسار التصفح" className="guide-breadcrumb"><Link href="/">الرئيسية</Link><span aria-hidden="true">/</span><Link href="/guides">نصائح منزلية</Link></nav>
    <article><header><p className="guide-byline">إعداد <Link href="/about">رَوْنَق</Link> · آخر تحديث: <time dateTime={guide.updated}>{formatGuideDate(guide.updated)}</time></p><h1>{guide.title}</h1><p className="guide-intro">{guide.intro}</p></header>
      <section className="guide-answer" aria-labelledby="quick-answer"><h2 id="quick-answer">الإجابة المختصرة</h2><p>{guide.answer}</p></section>
      <nav aria-label="في هذا المقال" className="guide-toc"><strong>في هذا المقال</strong><ul>{guide.sections.map((section, i) => <li key={section.title}><a href={`#step-${i + 1}`}>{section.title}</a></li>)}<li><a href="#common-questions">أسئلة مرتبطة بالموضوع</a></li></ul></nav>
      {guide.table && <div className="guide-table-wrap" role="region" aria-label={guide.table.caption} tabIndex={0}><table className="guide-table"><caption>{guide.table.caption}</caption><thead><tr>{guide.table.headers.map(header => <th scope="col" key={header}>{header}</th>)}</tr></thead><tbody>{guide.table.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => j === 0 ? <th scope="row" key={j}>{cell}</th> : <td key={j}>{cell}</td>)}</tr>)}</tbody></table></div>}
      {guide.sections.map((section, i) => <section key={section.title} id={`step-${i + 1}`}><h2>{section.title}</h2><p>{section.text}</p>{section.points && <ul>{section.points.map(point => <li key={point}>{point}</li>)}</ul>}</section>)}
      <section id="common-questions"><h2>أسئلة مرتبطة بالموضوع</h2>{guide.questions.map(item => <div key={item.question}><h3>{item.question}</h3><p>{item.answer}</p></div>)}</section>
      <p className="guide-editorial-note">هالنصائح للتنظيم والتدريب المنزلي؛ عدليها حسب احتياج بيتج، واتبعي تعليمات العناية بكل سطح وأداة. <Link className="guide-link" href="/about">عن رونق</Link> · <Link className="guide-link" href="/faq">أسئلة عن الدليل والشراء</Link></p>
    </article>
    <aside className="guide-cta"><h2>من الشرح المتكرر إلى مرجع واحد</h2><p>دليل رَوْنَق يجمع خطوات وقوائم وجداول للتدريب والمتابعة بصيغة PDF. اختاري اللغة المناسبة، وراجعي المحتويات والسعر قبل الشراء.</p><Link href="/#compare">تعرّفي على دليل رَوْنَق</Link></aside>
    <section><h2>مواضيع مرتبطة</h2><ul>{GUIDES.filter(item => item.slug !== slug).map(item => <li key={item.slug}><Link className="guide-link" href={`/guides/${item.slug}`}>{item.title}</Link></li>)}</ul></section>
  </main><Footer showCta={false} /></>
}
