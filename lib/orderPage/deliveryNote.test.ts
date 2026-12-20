import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const REPO_ROOT = join(__dirname, '..', '..')
const ORDER_PAGE = readFileSync(join(REPO_ROOT, 'app/components/OrderPageClient.tsx'), 'utf8')

describe('customer order page delivery note', () => {
  it('shows the $150 next-business-day note on the Savage Chainsaws header', () => {
    expect(ORDER_PAGE).toContain(
      'Orders of $150+ on qualifying items qualify for next business day delivery.'
    )
    expect(ORDER_PAGE).toMatch(/function DeliveryNote/)
    expect(ORDER_PAGE).toMatch(/<DeliveryNote \/>/)
  })

  it('keeps the delivery copy customer-facing with no supplier name', () => {
    const noteBlock = ORDER_PAGE.slice(
      ORDER_PAGE.indexOf('const DELIVERY_NOTE'),
      ORDER_PAGE.indexOf('export default function OrderPageClient')
    )
    expect(noteBlock.toLowerCase()).not.toMatch(/rotary|supplier/)
    expect(ORDER_PAGE.toLowerCase()).not.toMatch(/supplier minimum/)
  })
})
