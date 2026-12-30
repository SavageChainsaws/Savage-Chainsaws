'use client'

import { useActionState } from 'react'
import { requestOrderLoginLinkAction } from '../../actions/orderAuth'

export default function OrderLoginPage() {
  const [state, formAction, isPending] = useActionState(requestOrderLoginLinkAction, null)

  return (
    <main className="min-h-screen bg-black text-white flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-8">
        <div className="text-center space-y-3">
          <img src="/images/logo.png" alt="Savage Chainsaws" className="h-16 w-16 mx-auto object-contain" />
          <h1 className="text-2xl font-bold tracking-tight">
            SAVAGE <span className="text-orange-500">CHAINSAWS</span>
          </h1>
          <p className="text-sm text-gray-400">Order page sign-in</p>
        </div>

        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 space-y-4">
          {state?.message ? (
            <p className="text-sm text-green-400 bg-green-500/10 border border-green-500/30 rounded-lg px-3 py-3">
              {state.message}
            </p>
          ) : (
            <form action={formAction} className="space-y-4">
              <div>
                <label className="block text-xs text-gray-500 uppercase tracking-wider mb-1.5">Email</label>
                <input
                  type="email"
                  name="email"
                  required
                  className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-orange-500"
                  placeholder="you@company.com"
                />
              </div>
              <button
                type="submit"
                disabled={isPending}
                className="w-full bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white font-medium py-2.5 rounded-lg transition"
              >
                {isPending ? 'Sending...' : 'Email me a sign-in link'}
              </button>
            </form>
          )}
        </div>

        <p className="text-center text-xs text-gray-500">
          Have an order link instead? Use the link Savage Chainsaws texted or emailed you.
        </p>
        <p className="text-center text-xs text-gray-500">
          Shopping at standard retail?{' '}
          <a href="/catalog" className="text-orange-400 hover:text-orange-300 underline">
            Browse the public retail catalog
          </a>
        </p>
      </div>
    </main>
  )
}
