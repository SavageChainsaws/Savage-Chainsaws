import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { withBotAuth, jsonError } from '@/lib/bot/respond'
import { withIdempotency, requireIdempotencyKey } from '@/lib/bot/idempotency'
import { logBotAction } from '@/lib/bot/audit'
import { isValidSku } from '@/lib/orderPage/catalogValidation'
import {
  isAllowedImageUrlShape,
  resolvesOnlyToPublicAddresses,
  ALLOWED_IMAGE_CONTENT_TYPES,
  MAX_IMAGE_BYTES,
  extensionForContentType,
} from '@/lib/orderPage/ssrfGuard'

const ENDPOINT = 'POST /api/bot/app/catalog-image'
const FETCH_TIMEOUT_MS = 10_000
const MAX_REDIRECTS = 2

// Re-hosts a supplier/external image into the catalog-images bucket under
// a random UUID filename, so the customer-facing order page never loads
// (or even reveals, via a hotlinked URL) a supplier's own domain (spec
// 4.2: "must NEVER expose ... supplier names"). This is the one and only
// place this app ever fetches a URL Stem supplies - every step here is a
// deliberate SSRF guard, not a convenience check:
//  1. Scheme/host shape (https only, no localhost, no literal private IP)
//  2. DNS resolution re-checked against the same private/reserved ranges
//     (catches a hostname that LOOKS public but resolves internally)
//  3. redirect: 'manual' - a redirect to a different host is re-validated
//     through the same two checks, up to MAX_REDIRECTS hops, never just
//     followed blindly
//  4. Content-Type restricted to the bucket's own allowed image types
//  5. Byte-for-byte streamed size cap (MAX_IMAGE_BYTES) - Content-Length
//     is never trusted alone, since a server can lie about it or omit it
async function fetchImageWithSsrfGuard(startUrl: string): Promise<{ ok: true; bytes: Buffer; contentType: string } | { ok: false; error: string }> {
  let currentUrl = startUrl
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const shapeCheck = isAllowedImageUrlShape(currentUrl)
    if (!shapeCheck.ok) return { ok: false, error: shapeCheck.error }

    const hostname = shapeCheck.url.hostname
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(hostname) && !hostname.includes(':')) {
      const publicOnly = await resolvesOnlyToPublicAddresses(hostname)
      if (!publicOnly) return { ok: false, error: 'image host does not resolve to a public address' }
    }

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    let response: Response
    try {
      response = await fetch(currentUrl, { redirect: 'manual', signal: controller.signal })
    } catch {
      return { ok: false, error: 'could not fetch the image URL' }
    } finally {
      clearTimeout(timeout)
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) return { ok: false, error: 'redirect with no Location header' }
      currentUrl = new URL(location, currentUrl).toString()
      continue
    }

    if (!response.ok) return { ok: false, error: `image host returned ${response.status}` }

    const contentType = (response.headers.get('content-type') || '').split(';')[0]!.trim().toLowerCase()
    if (!ALLOWED_IMAGE_CONTENT_TYPES.includes(contentType)) {
      return { ok: false, error: `unsupported content type "${contentType}"` }
    }

    const contentLength = Number(response.headers.get('content-length'))
    if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
      return { ok: false, error: `image exceeds the ${MAX_IMAGE_BYTES}-byte limit` }
    }

    const reader = response.body?.getReader()
    if (!reader) return { ok: false, error: 'image response had no body' }
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_IMAGE_BYTES) {
        await reader.cancel()
        return { ok: false, error: `image exceeds the ${MAX_IMAGE_BYTES}-byte limit` }
      }
      chunks.push(value)
    }

    return { ok: true, bytes: Buffer.concat(chunks), contentType }
  }
  return { ok: false, error: 'too many redirects' }
}

export async function POST(request: NextRequest) {
  return withBotAuth(request, 'stem', ENDPOINT, async ({ admin, botName }) => {
    const idempotencyKey = requireIdempotencyKey(request)
    if (!idempotencyKey) return jsonError(400, 'Missing required Idempotency-Key header.')

    const result = await withIdempotency(admin, { botName, endpoint: ENDPOINT, idempotencyKey }, async () => {
      const body = await request.json().catch(() => ({}))
      const sku = typeof body.sku === 'string' ? body.sku : ''
      const imageUrl = typeof body.image_url === 'string' ? body.image_url : ''
      if (!isValidSku(sku)) return { status: 400, body: { error: 'sku must be letters, digits and dashes, 1-40 characters' } }
      if (!imageUrl) return { status: 400, body: { error: 'image_url is required' } }

      const { data: item } = await admin.from('catalog_items').select('id').eq('sku', sku).maybeSingle()
      if (!item) return { status: 404, body: { error: 'sku does not match an existing catalog item' } }

      const fetched = await fetchImageWithSsrfGuard(imageUrl)
      if (!fetched.ok) {
        await logBotAction(admin, { botName, action: 'catalog_image_rehost', endpoint: ENDPOINT, outcome: 'error', detail: { sku, reason: fetched.error } })
        return { status: 422, body: { error: fetched.error } }
      }

      const extension = extensionForContentType(fetched.contentType)
      const fileName = `${randomUUID()}.${extension}`
      const { error: uploadError } = await admin.storage
        .from('catalog-images')
        .upload(fileName, fetched.bytes, { contentType: fetched.contentType, upsert: false })
      if (uploadError) {
        return { status: 500, body: { error: uploadError.message } }
      }
      const { data: { publicUrl } } = admin.storage.from('catalog-images').getPublicUrl(fileName)

      await admin.from('catalog_items').update({ image_url: publicUrl }).eq('id', item.id)
      await logBotAction(admin, { botName, action: 'catalog_image_rehost', endpoint: ENDPOINT, targetTable: 'catalog_items', targetId: item.id, outcome: 'success', detail: { sku } })

      return { status: 200, body: { sku, image_url: publicUrl } }
    })

    return NextResponse.json(result.body, { status: result.status, headers: result.replayed ? { 'Idempotent-Replay': 'true' } : undefined })
  })
}
