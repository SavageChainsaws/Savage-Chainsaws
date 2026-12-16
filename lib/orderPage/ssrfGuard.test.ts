import { describe, it, expect } from 'vitest'
import {
  isPrivateOrReservedIp,
  isAllowedImageUrlShape,
  resolvesOnlyToPublicAddresses,
  extensionForContentType,
} from './ssrfGuard'

describe('isPrivateOrReservedIp', () => {
  it('flags loopback, RFC1918, link-local, and CGNAT ranges', () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true)
    expect(isPrivateOrReservedIp('10.0.0.5')).toBe(true)
    expect(isPrivateOrReservedIp('172.16.0.1')).toBe(true)
    expect(isPrivateOrReservedIp('172.31.255.255')).toBe(true)
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true)
    expect(isPrivateOrReservedIp('169.254.1.1')).toBe(true)
    expect(isPrivateOrReservedIp('100.64.0.1')).toBe(true)
    expect(isPrivateOrReservedIp('0.0.0.0')).toBe(true)
  })

  it('flags IPv6 loopback, unique-local, and link-local', () => {
    expect(isPrivateOrReservedIp('::1')).toBe(true)
    expect(isPrivateOrReservedIp('fc00::1')).toBe(true)
    expect(isPrivateOrReservedIp('fd12:3456::1')).toBe(true)
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true)
  })

  it('catches an IPv4-mapped IPv6 address wrapping a private IPv4', () => {
    expect(isPrivateOrReservedIp('::ffff:10.0.0.1')).toBe(true)
  })

  it('does not flag an ordinary public address', () => {
    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false)
    expect(isPrivateOrReservedIp('172.15.0.1')).toBe(false) // just outside 172.16/12
    expect(isPrivateOrReservedIp('172.32.0.1')).toBe(false)
  })

  it('fails closed on a malformed address', () => {
    expect(isPrivateOrReservedIp('999.999.999.999')).toBe(true)
  })
})

describe('isAllowedImageUrlShape', () => {
  it('accepts a plain https URL', () => {
    const result = isAllowedImageUrlShape('https://cdn.example.com/photo.jpg')
    expect(result.ok).toBe(true)
  })

  it('rejects http (no scheme downgrade)', () => {
    expect(isAllowedImageUrlShape('http://cdn.example.com/photo.jpg').ok).toBe(false)
  })

  it('rejects a non-http(s) scheme', () => {
    expect(isAllowedImageUrlShape('file:///etc/passwd').ok).toBe(false)
    expect(isAllowedImageUrlShape('gopher://x').ok).toBe(false)
  })

  it('rejects localhost and a *.localhost hostname', () => {
    expect(isAllowedImageUrlShape('https://localhost/x.jpg').ok).toBe(false)
    expect(isAllowedImageUrlShape('https://foo.localhost/x.jpg').ok).toBe(false)
  })

  it('rejects a literal private IP typed as the host', () => {
    expect(isAllowedImageUrlShape('https://127.0.0.1/x.jpg').ok).toBe(false)
    expect(isAllowedImageUrlShape('https://169.254.169.254/latest/meta-data').ok).toBe(false) // cloud metadata endpoint
  })

  it('rejects an unparseable string', () => {
    expect(isAllowedImageUrlShape('not a url').ok).toBe(false)
  })
})

describe('resolvesOnlyToPublicAddresses', () => {
  it('passes when every resolved address is public', async () => {
    const resolver = async () => [{ address: '93.184.216.34' }]
    expect(await resolvesOnlyToPublicAddresses('example.com', resolver)).toBe(true)
  })

  it('fails if ANY resolved address is private (partial-public is still rejected)', async () => {
    const resolver = async () => [{ address: '93.184.216.34' }, { address: '127.0.0.1' }]
    expect(await resolvesOnlyToPublicAddresses('example.com', resolver)).toBe(false)
  })

  it('fails closed if DNS resolution throws', async () => {
    const resolver = async () => {
      throw new Error('NXDOMAIN')
    }
    expect(await resolvesOnlyToPublicAddresses('nowhere.invalid', resolver)).toBe(false)
  })

  it('fails closed on zero resolved addresses', async () => {
    const resolver = async () => []
    expect(await resolvesOnlyToPublicAddresses('example.com', resolver)).toBe(false)
  })
})

describe('extensionForContentType', () => {
  it('maps the three allowed image types', () => {
    expect(extensionForContentType('image/jpeg')).toBe('jpg')
    expect(extensionForContentType('image/png')).toBe('png')
    expect(extensionForContentType('image/webp')).toBe('webp')
  })

  it('returns null for anything else', () => {
    expect(extensionForContentType('image/gif')).toBeNull()
    expect(extensionForContentType('text/html')).toBeNull()
  })
})
