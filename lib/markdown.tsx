// Minimal, dependency-free markdown -> React renderer for bot-authored
// text (a Bot Request Inbox request's title/body, a thread comment - see
// docs/bot-api.md). Deliberately not a full markdown parser, and never
// uses dangerouslySetInnerHTML - every character that isn't one of the
// few patterns matched below renders as plain React text content, which
// React itself escapes. A bot that types literal HTML (`<script>`,
// `<iframe>`, anything else) gets inert text on the page, never parsed,
// by construction rather than by a sanitize-after-the-fact step - this is
// what keeps the inbox spec's "sanitized, no raw HTML, no script or
// iframe" rule true without a markdown+sanitizer dependency pair, which
// the spec also asked to avoid ("no new heavy dependencies").
//
// Supports: #/##/### headers, "- "/"* " bullet lists, "1. " numbered
// lists, ``` fenced code blocks, blank-line-separated paragraphs with
// single newlines as <br/>, and inline **bold**, *italic*/_italic_,
// `code`, and [text](url) links - a link only renders as a real <a> when
// its URL starts with http:// or https://; anything else (javascript:,
// data:, a bare word, etc.) renders as plain text instead, never as a
// clickable element.

import React from 'react'

type Block =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'code'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'paragraph'; text: string }

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    if (line.trim() === '') {
      i++
      continue
    }

    const fenceMatch = line.match(/^```/)
    if (fenceMatch) {
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].match(/^```/)) {
        codeLines.push(lines[i])
        i++
      }
      i++ // skip closing fence (or end of input if unterminated)
      blocks.push({ type: 'code', text: codeLines.join('\n') })
      continue
    }

    const headingMatch = line.match(/^(#{1,3})\s+(.*)$/)
    if (headingMatch) {
      blocks.push({ type: 'heading', level: headingMatch[1].length as 1 | 2 | 3, text: headingMatch[2].trim() })
      i++
      continue
    }

    const bulletMatch = line.match(/^[-*]\s+(.*)$/)
    const numberedMatch = line.match(/^\d+\.\s+(.*)$/)
    if (bulletMatch || numberedMatch) {
      const ordered = !!numberedMatch
      const items: string[] = []
      while (i < lines.length) {
        const m = ordered ? lines[i].match(/^\d+\.\s+(.*)$/) : lines[i].match(/^[-*]\s+(.*)$/)
        if (!m) break
        items.push(m[1])
        i++
      }
      blocks.push({ type: 'list', ordered, items })
      continue
    }

    // Plain paragraph - collect consecutive non-blank, non-special lines.
    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].match(/^```/) &&
      !lines[i].match(/^#{1,3}\s+/) &&
      !lines[i].match(/^[-*]\s+/) &&
      !lines[i].match(/^\d+\.\s+/)
    ) {
      paraLines.push(lines[i])
      i++
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') })
  }

  return blocks
}

const INLINE_PATTERN = /`([^`]+)`|\[([^\]]+)\]\((\S+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_/g

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0
  INLINE_PATTERN.lastIndex = 0

  while ((match = INLINE_PATTERN.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index))
    const [, code, linkText, linkUrl, bold, italicStar, italicUnderscore] = match
    const k = `${keyPrefix}-${key++}`

    if (code !== undefined) {
      nodes.push(
        <code key={k} className="bg-zinc-800 border border-zinc-700 rounded px-1 py-0.5 text-[0.85em]">
          {code}
        </code>
      )
    } else if (linkText !== undefined) {
      if (isSafeHttpUrl(linkUrl)) {
        nodes.push(
          <a key={k} href={linkUrl} target="_blank" rel="noopener noreferrer nofollow" className="text-orange-400 underline underline-offset-2 hover:text-orange-300">
            {linkText}
          </a>
        )
      } else {
        // Not an http(s) URL - render as inert text, never a clickable
        // element (javascript:/data:/anything else is rejected outright).
        nodes.push(`[${linkText}](${linkUrl})`)
      }
    } else if (bold !== undefined) {
      nodes.push(<strong key={k}>{bold}</strong>)
    } else if (italicStar !== undefined) {
      nodes.push(<em key={k}>{italicStar}</em>)
    } else if (italicUnderscore !== undefined) {
      nodes.push(<em key={k}>{italicUnderscore}</em>)
    }

    lastIndex = match.index + match[0].length
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex))
  return nodes
}

function renderMultiline(text: string, keyPrefix: string): React.ReactNode[] {
  const lines = text.split('\n')
  const nodes: React.ReactNode[] = []
  lines.forEach((line, idx) => {
    nodes.push(...renderInline(line, `${keyPrefix}-l${idx}`))
    if (idx < lines.length - 1) nodes.push(<br key={`${keyPrefix}-br${idx}`} />)
  })
  return nodes
}

const HEADING_CLASSES: Record<1 | 2 | 3, string> = {
  1: 'text-lg font-semibold mt-3 mb-1',
  2: 'text-base font-semibold mt-3 mb-1',
  3: 'text-sm font-semibold mt-2 mb-1',
}

export function SafeMarkdown({ text, className }: { text: string; className?: string }) {
  const blocks = parseBlocks(text || '')
  return (
    <div className={className}>
      {blocks.map((block, idx) => {
        const key = `b${idx}`
        if (block.type === 'heading') {
          const Tag = (`h${block.level}` as unknown) as 'h1' | 'h2' | 'h3'
          return (
            <Tag key={key} className={HEADING_CLASSES[block.level]}>
              {renderInline(block.text, key)}
            </Tag>
          )
        }
        if (block.type === 'code') {
          return (
            <pre key={key} className="bg-zinc-900 border border-zinc-800 rounded-lg p-3 overflow-x-auto text-xs my-2">
              <code>{block.text}</code>
            </pre>
          )
        }
        if (block.type === 'list') {
          const ListTag = block.ordered ? 'ol' : 'ul'
          return (
            <ListTag key={key} className={`my-1 pl-5 space-y-0.5 text-sm ${block.ordered ? 'list-decimal' : 'list-disc'}`}>
              {block.items.map((item, itemIdx) => (
                <li key={`${key}-${itemIdx}`}>{renderInline(item, `${key}-${itemIdx}`)}</li>
              ))}
            </ListTag>
          )
        }
        return (
          <p key={key} className="text-sm my-1 whitespace-pre-wrap">
            {renderMultiline(block.text, key)}
          </p>
        )
      })}
    </div>
  )
}
