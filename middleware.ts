import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

// Vercel kills a hung middleware invocation after 25s with a hard 504 - if
// Supabase Auth is ever briefly slow (cold start, transient network blip),
// that turns into every request on the site failing outright instead of
// just this one auth refresh. Bail out well before that limit and let the
// request through unauthenticated-cookie-as-is; the destination page's own
// getSessionInfo()/getUser() call is the real auth check and will catch an
// actually-invalid session on its own, one page load later, without a 504.
const AUTH_CHECK_TIMEOUT_MS = 5000

// Opts this request out of Next.js's fetch memoization/Data Cache - an auth
// check must never be served a cached response from an earlier request. Per
// Next.js's docs, memoization itself is only bypassed by giving the fetch
// its own AbortController signal; `cache: 'no-store'` alone only affects
// the separate, persistent Data Cache.
function noStoreFetch(input: RequestInfo | URL, init?: RequestInit) {
  return fetch(input, { ...init, cache: 'no-store', signal: new AbortController().signal })
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { fetch: noStoreFetch },
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          response = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  // Refreshes the session cookie if needed - required for SSR auth to work.
  try {
    await Promise.race([
      supabase.auth.getUser(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Supabase auth check timed out in middleware')), AUTH_CHECK_TIMEOUT_MS)
      ),
    ])
  } catch (err) {
    console.error(err)
    return NextResponse.next({ request })
  }

  // The order page and everything under it is meant to be reached only
  // via a link or a sign-in, never crawled, indexed, or leaked through a
  // Referer header to some third-party resource a customer's browser also
  // loads (spec 3.1) - set on every /order* response, success or the
  // generic failure page alike, not just the happy path.
  if (request.nextUrl.pathname.startsWith('/order') || request.nextUrl.pathname.startsWith('/upgrades')) {
    response.headers.set('Referrer-Policy', 'no-referrer')
    response.headers.set('X-Robots-Tag', 'noindex, nofollow')
  }

  return response
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|images/).*)',
  ],
}
