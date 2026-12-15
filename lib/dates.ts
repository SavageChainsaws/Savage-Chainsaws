// Shared date formatters - previously reimplemented independently in
// app/page.tsx (admin dashboard) and app/customer/page.tsx (customer
// portal), byte-for-byte identical in the case of formatShortDate.

export function formatDate(dateString: string | null) {
  if (!dateString) return '-'
  return new Date(dateString).toLocaleString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  })
}

export function formatShortDate(dateString: string | null) {
  if (!dateString) return '-'
  return new Date(dateString).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
  })
}

// Explicit America/New_York formatting for the order-requests inbox (spec
// 7: "submitted time (America/New_York)") - unlike formatDate above,
// which renders in whatever timezone the runtime defaults to (fine for
// client-rendered admin pages, but this app's server components render
// on Vercel's own UTC runtime, so an explicit timeZone is needed here to
// actually show America/New_York rather than UTC).
export function formatEasternTime(dateString: string | null): string {
  if (!dateString) return '-'
  return new Date(dateString).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  })
}

// Short relative age ("3m ago", "5h ago", "2d ago") - the Bot Request
// Inbox's card list sorts urgent/high work to the top, so age (how long
// something's been sitting) matters more there than an exact timestamp.
// Falls back to formatShortDate past 14 days, where "47d ago" stops being
// more useful than an actual date.
export function formatAge(dateString: string | null): string {
  if (!dateString) return '-'
  const ms = Date.now() - new Date(dateString).getTime()
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 14) return `${days}d ago`
  return formatShortDate(dateString)
}
