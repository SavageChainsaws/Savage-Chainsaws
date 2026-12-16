// Applies to every /order/* page (the public link page, /order/login,
// and the authenticated /order landing page) - a noindex meta tag on all
// of them, per spec 3.1, without needing to repeat it on each page.
export const metadata = {
  robots: { index: false, follow: false },
}

export default function OrderLayout({ children }: { children: React.ReactNode }) {
  return children
}
