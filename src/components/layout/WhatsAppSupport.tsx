'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { IconBrandWhatsapp } from '@tabler/icons-react'
import { trackWhatsAppClick } from '@/lib/gtag'
import { WHATSAPP_SUPPORT_URL } from '@/lib/whatsapp'

// A plain link: no third-party widget, customer data, receipt URL or tracking query.

export default function WhatsAppSupport() {
  const pathname = usePathname()
  const admin = pathname === '/admin' || pathname.startsWith('/admin/')
  const [placement, setPlacement] = useState({ hidden: true, bottom: 20 })

  useEffect(() => {
    if (admin) return
    let frame = 0
    let bar: Element | null = null
    const resize = new ResizeObserver(() => schedule())
    const update = () => {
      const active = document.activeElement
      const typing = active instanceof HTMLElement && (active.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]), textarea, select') || active.isContentEditable)
      const hidden = typing || !!document.querySelector('dialog[open], [aria-modal="true"], #mobile-menu-toggle[aria-expanded="true"]') || document.body.style.overflow === 'hidden'
      const nextBar = document.querySelector('.mobile-purchase-bar')
      if (bar !== nextBar) {
        resize.disconnect()
        bar = nextBar
        if (bar) resize.observe(bar)
      }
      const rect = bar?.getBoundingClientRect()
      const bottom = rect && rect.height > 0 && rect.top < window.innerHeight
        ? Math.max(20, window.innerHeight - rect.top + 16) : 20
      setPlacement(previous => previous.hidden === hidden && previous.bottom === bottom ? previous : { hidden, bottom })
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(update)
    }
    const mutations = new MutationObserver(schedule)
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'style', 'class', 'aria-expanded', 'aria-modal'] })
    document.addEventListener('focusin', schedule)
    document.addEventListener('focusout', schedule)
    window.addEventListener('resize', schedule)
    window.visualViewport?.addEventListener('resize', schedule)
    schedule()
    return () => {
      cancelAnimationFrame(frame)
      mutations.disconnect()
      resize.disconnect()
      document.removeEventListener('focusin', schedule)
      document.removeEventListener('focusout', schedule)
      window.removeEventListener('resize', schedule)
      window.visualViewport?.removeEventListener('resize', schedule)
    }
  }, [pathname, admin])

  if (admin) return null
  return <a className="whatsapp-support" href={WHATSAPP_SUPPORT_URL} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
    onClick={() => trackWhatsAppClick('floating')}
    hidden={placement.hidden} style={{ bottom: `calc(${placement.bottom}px + env(safe-area-inset-bottom))` }}
    aria-label="عندج سؤال؟ تواصلي مع رونق على واتساب — يفتح في نافذة جديدة">
    <IconBrandWhatsapp size={25} stroke={1.8} aria-hidden="true" />
    <span>عندج سؤال؟</span>
  </a>
}
