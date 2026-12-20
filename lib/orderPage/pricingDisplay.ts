export function isQuoteOnRequest(price: number | null | undefined): boolean {
  return price == null || !Number.isFinite(price) || price <= 0
}

export function formatRetailPrice(price: number | null | undefined): string {
  if (isQuoteOnRequest(price)) return 'Quote on request'
  return `$${Number(price).toFixed(2)}`
}

export function formatCostPrice(cost: number | null | undefined): string {
  if (cost == null || !Number.isFinite(cost)) return 'Cost not on file'
  return `$${Number(cost).toFixed(2)}`
}

export function marginAmount(retail: number | null | undefined, cost: number | null | undefined): number | null {
  if (isQuoteOnRequest(retail) || cost == null || !Number.isFinite(cost)) return null
  return Math.round((Number(retail) - Number(cost)) * 100) / 100
}

export function marginPercent(retail: number | null | undefined, cost: number | null | undefined): number | null {
  const amount = marginAmount(retail, cost)
  if (amount == null || retail == null || retail <= 0) return null
  return Math.round((amount / Number(retail)) * 1000) / 10
}

export function formatMargin(retail: number | null | undefined, cost: number | null | undefined): string {
  const amount = marginAmount(retail, cost)
  const percent = marginPercent(retail, cost)
  if (amount == null || percent == null) return '—'
  const sign = amount < 0 ? '-' : ''
  return `${sign}$${Math.abs(amount).toFixed(2)} (${percent}%)`
}
