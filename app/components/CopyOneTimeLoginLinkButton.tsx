'use client'

import { useState } from 'react'
import { generateCustomerOneTimeLoginLinkAction } from '../actions/customerLoginLink'

const COPIED_MS = 4000
const NO_EMAIL_MESSAGE = 'Add an email to generate a login link'

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Clipboard API can fail (permissions, insecure context, expired user
    // gesture after the server round-trip) - fall through to the textarea
    // copy so a text-message paste still works when the browser allows it.
  }

  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.left = '-9999px'
    document.body.appendChild(textarea)
    textarea.select()
    const copied = document.execCommand('copy')
    document.body.removeChild(textarea)
    return copied
  } catch {
    return false
  }
}

export default function CopyOneTimeLoginLinkButton({
  customerId,
  email,
}: {
  customerId: string
  email: string | null
}) {
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [link, setLink] = useState('')
  const [error, setError] = useState('')
  const hasEmail = !!email?.trim()

  async function handleClick() {
    if (!hasEmail || busy) return
    setBusy(true)
    setError('')
    setCopied(false)

    try {
      const resultPromise = generateCustomerOneTimeLoginLinkAction(customerId)

      // Safari expires the click's clipboard permission after an await, so
      // start the clipboard write with a promise when the browser supports
      // ClipboardItem - the copy then still counts as part of this click.
      let clipboardWrite: Promise<boolean> | null = null
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        clipboardWrite = navigator.clipboard.write([
          new ClipboardItem({
            'text/plain': resultPromise.then(result => {
              if (!result.success) throw new Error(result.message)
              return new Blob([result.url], { type: 'text/plain' })
            }),
          }),
        ]).then(() => true).catch(() => false)
      }

      const result = await resultPromise
      if (!result.success) {
        setLink('')
        setError(result.message)
        return
      }

      setLink(result.url)
      const didCopy = clipboardWrite ? await clipboardWrite : await copyText(result.url)
      const copiedOk = didCopy || await copyText(result.url)
      if (copiedOk) {
        setCopied(true)
        window.setTimeout(() => setCopied(false), COPIED_MS)
      } else {
        setError('Link ready - copy it below.')
      }
    } catch (err) {
      setLink('')
      setError(err instanceof Error ? err.message : 'Could not generate a login link.')
    } finally {
      setBusy(false)
    }
  }

  if (!hasEmail) {
    return (
      <div className="flex flex-col items-stretch gap-1">
        <button
          type="button"
          disabled
          title={NO_EMAIL_MESSAGE}
          className="text-xs border border-zinc-800 text-gray-600 px-3 py-1.5 rounded-lg whitespace-nowrap cursor-not-allowed"
        >
          Copy One-Time Login Link
        </button>
        <p className="text-[11px] text-gray-500">{NO_EMAIL_MESSAGE}</p>
      </div>
    )
  }

  return (
    <div className="flex flex-col items-stretch gap-1 min-w-0">
      <button
        type="button"
        onClick={handleClick}
        disabled={busy}
        className={`text-xs border px-3 py-1.5 rounded-lg transition whitespace-nowrap ${
          copied
            ? 'border-green-500 bg-green-600 text-white'
            : 'border-orange-500/70 hover:border-orange-500 hover:bg-zinc-800 text-orange-300'
        } disabled:opacity-50`}
      >
        {busy ? 'Generating...' : copied ? 'Copied! Fresh link generated' : 'Copy One-Time Login Link'}
      </button>
      {link && (
        <code className="text-[11px] text-gray-400 bg-zinc-800 border border-zinc-700 rounded px-2 py-1 truncate max-w-[18rem]">
          {link}
        </code>
      )}
      {error && <p className="text-[11px] text-red-400 max-w-[18rem]">{error}</p>}
    </div>
  )
}
