'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { rememberMerchReturnPath } from '@/lib/merch/returnPath'

export default function MerchNavLink({ className }: { className?: string }) {
  const pathname = usePathname()

  return (
    <Link
      href="/merch"
      onClick={() => rememberMerchReturnPath(pathname)}
      className={className}
    >
      Merch
    </Link>
  )
}
