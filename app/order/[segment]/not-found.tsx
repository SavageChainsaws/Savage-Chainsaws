// The one and only failure page for /order/[segment] (spec 3.1) - shown
// identically whether the code is malformed, unknown, revoked, or the
// slug segment has no code at all ("bare /order/<slug>"). No catalog, no
// prices, no customer name, and nothing that hints which case it was.
export default function OrderLinkNotFound() {
  return (
    <main className="min-h-screen bg-black text-white flex items-center justify-center p-4">
      <div className="max-w-md text-center space-y-4">
        <img src="/images/logo.png" alt="Savage Chainsaws" className="h-14 w-14 mx-auto object-contain" />
        <h1 className="text-xl font-bold">Savage Chainsaws</h1>
        <p className="text-gray-400">This order link isn&apos;t valid. Please contact Savage Chainsaws for a new link.</p>
      </div>
    </main>
  )
}
