export const ROPE_CLIMBING_SLUG = 'rope-climbing'
export const ALL_SUBCATEGORY_ID = 'all'

export const ROPE_CLIMBING_SUBCATEGORIES = [
  'Ropes',
  'Carabiners & Clasps',
  'Harnesses & Saddles',
  'Lanyards & Flips',
  'Rigging & Hardware',
  'Throw Lines & Weights',
  'Spurs & Ascenders',
  'Bags & Storage',
  'Other',
] as const

export type RopeClimbingSubcategory = (typeof ROPE_CLIMBING_SUBCATEGORIES)[number]

export type SubcategoryTab = {
  id: string
  label: string
  count: number
}

type ClassifiableItem = {
  name: string
  subcategory: string | null
  specs: string | null
}

function matches(haystack: string, pattern: RegExp): boolean {
  return pattern.test(haystack)
}

// Name-first rules, ordered so overlapping words land in the bucket a
// customer would actually tap: "Throw Bag" is throw gear, not storage;
// "Rope Bag" is storage, not rope; "Flipline ... Rope Grab" is a flip
// line; "Hitch Climber Pulley" is rigging; "Climber Straps, Coated
// Webbing" are spur accessories, not webbing slings.
function classifyFromText(text: string): RopeClimbingSubcategory | null {
  const n = text.toLowerCase()

  if (matches(n, /\bstorage bag\b/)) return 'Bags & Storage'

  if (
    matches(n, /\bthrow(?:ing)?\s*bags?\b/) ||
    matches(n, /\bthrow\s*lines?\b/) ||
    matches(n, /\bthrowlines?\b/) ||
    matches(n, /\bthrow\s*weights?\b/) ||
    matches(n, /\bzing-it\b/) ||
    matches(n, /\bacculine\b/) ||
    matches(n, /\bdynaglide\b/) ||
    matches(n, /\bsling\s*shots?\b/) ||
    matches(n, /\bbig shot\b/) ||
    matches(n, /\blaunch head\b/) ||
    matches(n, /\bthrowline cube\b/)
  ) {
    return 'Throw Lines & Weights'
  }

  if (matches(n, /\bfiddle blocks?\b/) || matches(n, /\brigging blocks?\b/)) {
    return 'Rigging & Hardware'
  }

  if (
    matches(n, /\bbags?\b/) ||
    matches(n, /\bpouch(?:es)?\b/) ||
    matches(n, /\bduffle\b/) ||
    matches(n, /\bhauler\b/) ||
    matches(n, /\bbucket mule\b/) ||
    matches(n, /\bbucket cover\b/) ||
    matches(n, /\bcarriers?\b/)
  ) {
    return 'Bags & Storage'
  }

  if (
    matches(n, /\bcarabiners?\b/) ||
    matches(n, /\bsnaphooks?\b/) ||
    matches(n, /\bsnap hooks?\b/) ||
    matches(n, /\bshembiners?\b/) ||
    matches(n, /\bquick links?\b/) ||
    matches(n, /\bquick connectors?\b/) ||
    matches(n, /\bvault\b/) ||
    matches(n, /\bwiregate\b/)
  ) {
    return 'Carabiners & Clasps'
  }

  if (matches(n, /\bharness(?:es)?\b/) || matches(n, /\bsaddles?\b/) || matches(n, /\blogging belt\b/)) {
    return 'Harnesses & Saddles'
  }

  if (
    matches(n, /\blanyards?\b/) ||
    matches(n, /\bfliplines?\b/) ||
    matches(n, /\bflip lines?\b/) ||
    matches(n, /\bprusiks?\b/) ||
    matches(n, /\bsplit tails?\b/) ||
    matches(n, /\btethers?\b/) ||
    matches(n, /\bchainsaw straps?\b/)
  ) {
    return 'Lanyards & Flips'
  }

  // "Hitch Climber Pulley" is rigging hardware, not a climbing spur.
  if (matches(n, /\bpulleys?\b/)) return 'Rigging & Hardware'

  if (
    matches(n, /\bclimbers?\b/) ||
    matches(n, /\bgaffs?\b/) ||
    matches(n, /\bspikes?\b/) ||
    matches(n, /\bspurs?\b/) ||
    matches(n, /\bascenders?\b/) ||
    matches(n, /\brope grabs?\b/) ||
    matches(n, /\brope wrench(?:es)?\b/) ||
    matches(n, /\brope clamps?\b/) ||
    matches(n, /\brope runner\b/) ||
    matches(n, /\bdescenders?\b/) ||
    matches(n, /\bfigure 8\b/) ||
    matches(n, /\bbig 8\b/) ||
    matches(n, /\bfoot strap\b/) ||
    matches(n, /\bclimber pads?\b/) ||
    matches(n, /\bclimber straps?\b/)
  ) {
    return 'Spurs & Ascenders'
  }

  if (
    matches(n, /\bpulleys?\b/) ||
    matches(n, /\bblocks?\b/) ||
    matches(n, /\bport-?a-?wraps?\b/) ||
    matches(n, /\bportawraps?\b/) ||
    matches(n, /\bfriction savers?\b/) ||
    matches(n, /\bpulley savers?\b/) ||
    matches(n, /\bslings?\b/) ||
    matches(n, /\brunners?\b/) ||
    matches(n, /\bwebbing\b/) ||
    matches(n, /\bwhoopie\b/) ||
    matches(n, /\bloopie\b/) ||
    matches(n, /\brigging rings?\b/) ||
    matches(n, /\baluminum rings?\b/) ||
    matches(n, /\bswivels?\b/) ||
    matches(n, /\brigging plates?\b/) ||
    matches(n, /\btermination plates?\b/) ||
    matches(n, /\brope jack\b/) ||
    matches(n, /\blowering device\b/) ||
    matches(n, /\bspeed\s*lines?\b/) ||
    matches(n, /\bretrieval key\b/)
  ) {
    return 'Rigging & Hardware'
  }

  if (
    matches(n, /\bropes?\b/) ||
    matches(n, /\bsample pack\b/) ||
    matches(n, /\bsasquatch\b/) ||
    matches(n, /\bhi-vee\b/) ||
    (matches(n, /\bspliced eye\b/) && matches(n, /\bft\b/))
  ) {
    return 'Ropes'
  }

  return null
}

export function classifyRopeClimbingItem(item: { name: string; specs: string | null }): RopeClimbingSubcategory {
  return classifyFromText(item.name) ?? classifyFromText(item.specs ?? '') ?? 'Other'
}

// Explicit catalog_items.subcategory always wins. Rope & Climbing rows
// currently all have subcategory null, so those fall through to the
// name/specs classifier; other categories stay unfiltered unless a
// subcategory is actually stored.
export function resolveItemSubcategory(item: ClassifiableItem, categorySlug: string): string | null {
  const explicit = item.subcategory?.trim()
  if (explicit) return explicit
  if (categorySlug === ROPE_CLIMBING_SLUG) return classifyRopeClimbingItem(item)
  return null
}

export function buildSubcategoryTabs(
  items: ClassifiableItem[],
  categorySlug: string
): SubcategoryTab[] {
  const counts = new Map<string, number>()
  for (const item of items) {
    const label = resolveItemSubcategory(item, categorySlug)
    if (!label) continue
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  if (counts.size === 0) return []

  const tabs: SubcategoryTab[] = [{ id: ALL_SUBCATEGORY_ID, label: 'All', count: items.length }]
  const seen = new Set<string>()

  for (const label of ROPE_CLIMBING_SUBCATEGORIES) {
    const count = counts.get(label)
    if (!count) continue
    tabs.push({ id: label, label, count })
    seen.add(label)
  }

  const extras = Array.from(counts.keys())
    .filter((label) => !seen.has(label))
    .sort((a, b) => a.localeCompare(b))
  for (const label of extras) {
    tabs.push({ id: label, label, count: counts.get(label)! })
  }

  return tabs
}

export function itemMatchesSubcategory(
  item: ClassifiableItem,
  categorySlug: string,
  selectedSubcategory: string
): boolean {
  if (selectedSubcategory === ALL_SUBCATEGORY_ID) return true
  return resolveItemSubcategory(item, categorySlug) === selectedSubcategory
}
