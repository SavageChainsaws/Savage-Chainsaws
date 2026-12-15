import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'

const REPO_ROOT = join(__dirname, '..', '..')

// Spec 7.1's "hard separation" requirement, checked at the source level
// rather than trusted by convention: order_requests must never be
// reachable from anything Claude's own pickup mechanism (the claude_*
// SECURITY DEFINER functions) or any bot API route can read, and the two
// table families' status values must stay disjoint so a value from one
// can never be mistaken for the other.
describe('hard separation between bot_requests and order_requests', () => {
  const orderPageMigration = readFileSync(
    join(REPO_ROOT, 'supabase/migrations/20261215210000_customer_order_page.sql'),
    'utf8'
  )
  const botInboxMigration = readFileSync(
    join(REPO_ROOT, 'supabase/migrations/20261215173147_bot_request_inbox.sql'),
    'utf8'
  )

  it('the order page migration never defines or redefines a claude_* function', () => {
    expect(orderPageMigration).not.toMatch(/create (or replace )?function public\.claude_/i)
  })

  it('the order page migration never references the bot_requests table family in actual SQL (comments mentioning it by name, to explain the separation, don\'t count)', () => {
    const sqlOnly = orderPageMigration
      .split('\n')
      .map((line) => line.replace(/--.*$/, ''))
      .join('\n')
    expect(sqlOnly).not.toMatch(/bot_requests|bot_request_comments|bot_request_events/)
  })

  it("the bot inbox migration's claude_* functions never reference order_requests", () => {
    // Every claude_* function body in that file - extracted as the text
    // between each "create or replace function public.claude_" and its
    // closing "$$;", so a reference anywhere outside those functions
    // (there is none in that file anyway) wouldn't accidentally pass this.
    const functionBodies = botInboxMigration.match(/create or replace function public\.claude_[\s\S]*?\$\$;/gi) || []
    expect(functionBodies.length).toBeGreaterThan(0)
    for (const body of functionBodies) {
      expect(body).not.toMatch(/order_request/i)
    }
  })

  it('no file under app/api/bot/ ever references order_requests or order_request_items', () => {
    const botApiDir = join(REPO_ROOT, 'app/api/bot')
    const offenders: string[] = []
    function walk(dir: string) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
          const content = readFileSync(full, 'utf8')
          if (/order_requests?|order_request_items/.test(content)) offenders.push(full)
        }
      }
    }
    walk(botApiDir)
    expect(offenders).toEqual([])
  })

  it('no bot API route file ever calls the next_order_request_number RPC', () => {
    const botApiDir = join(REPO_ROOT, 'app/api/bot')
    const offenders: string[] = []
    function walk(dir: string) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
          const content = readFileSync(full, 'utf8')
          if (content.includes('next_order_request_number')) offenders.push(full)
        }
      }
    }
    walk(botApiDir)
    expect(offenders).toEqual([])
  })
})
