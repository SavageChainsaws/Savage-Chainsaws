import { describe, it, expect } from 'vitest'
import catalog from './fixtures/ropeClimbingCatalog.json'
import {
  ALL_SUBCATEGORY_ID,
  buildSubcategoryTabs,
  classifyRopeClimbingItem,
  itemMatchesSubcategory,
  resolveItemSubcategory,
  ROPE_CLIMBING_SLUG,
} from './ropeClimbingSubcategory'

type CatalogFixtureItem = { name: string; specs: string | null }

const catalogItems = catalog as CatalogFixtureItem[]

function classify(name: string, specs: string | null = null) {
  return classifyRopeClimbingItem({ name, specs })
}

describe('classifyRopeClimbingItem', () => {
  it('puts climbing and rigging ropes in Ropes', () => {
    expect(classify('Pelican Arborist Climbing Rope, 7/16", 150 ft')).toBe('Ropes')
    expect(classify('Sterling Kraken Rigging Rope, 5/8", 200 ft')).toBe('Ropes')
    expect(classify('Sterling Sasquatch Max, Spliced Eye, 1/2" (12.8 mm), 200 ft')).toBe('Ropes')
    expect(classify('Pelican Rope Sample Pack')).toBe('Ropes')
  })

  it('puts carabiners, snap hooks, and quick links in Carabiners & Clasps', () => {
    expect(classify('DMM Ultra O Locksafe Carabiner, Blue')).toBe('Carabiners & Clasps')
    expect(classify('DMM Vault Wiregate')).toBe('Carabiners & Clasps')
    expect(classify('Kong Tango Fixed Eye Snaphook, Black')).toBe('Carabiners & Clasps')
    expect(classify('Kong Quick Link Oval Long 3.5", 0.31", gate 0.69"')).toBe('Carabiners & Clasps')
    expect(classify('CMI Shembiner Hook, 4", W 2-1/4"')).toBe('Carabiners & Clasps')
  })

  it('puts saddles, harnesses, and logging belts in Harnesses & Saddles', () => {
    expect(classify('Buckingham Buckcraft Saddle, M, Waist 32-36"')).toBe('Harnesses & Saddles')
    expect(classify('Notch Catalyst Harness, Size 1, Waist 31-43", legs 23-29"')).toBe('Harnesses & Saddles')
    expect(classify('Weaver Logging Belt')).toBe('Harnesses & Saddles')
  })

  it('puts lanyards, fliplines, prusiks, and split tails in Lanyards & Flips', () => {
    expect(classify('Kong Positioning Lanyard, 11 mm, 2 m (6.6 ft)')).toBe('Lanyards & Flips')
    expect(classify('ProClimb Wire Core Flip Line, 0.5", 10 ft')).toBe('Lanyards & Flips')
    expect(classify('Notch Tropical Ivy Flipline With Notch Glide Rope Grab')).toBe('Lanyards & Flips')
    expect(classify('Pelican Technora Prusik, 32", 10 mm')).toBe('Lanyards & Flips')
    expect(classify('Teufelberger 5 FT. T-VEE Split Tail, 1/2"')).toBe('Lanyards & Flips')
  })

  it('puts pulleys, slings, rings, and portawraps in Rigging & Hardware', () => {
    expect(classify('CMI Arborist Pulley, 1/2" rope, 4.1" × 2.25"')).toBe('Rigging & Hardware')
    expect(classify('Hitch Climber Pulley Pro Combo')).toBe('Rigging & Hardware')
    expect(classify('Rope Logic Whoopie Sling, 3/4", adjusts 4-12 ft')).toBe('Rigging & Hardware')
    expect(classify('Forged Steel Rigging Ring, 76 mm ID, 102 mm OD')).toBe('Rigging & Hardware')
    expect(classify('Buckingham Port-a-Wrap Large, 2.4", 9.5"')).toBe('Rigging & Hardware')
    expect(classify('ProClimb Fiddle Block Hauler Kit')).toBe('Rigging & Hardware')
  })

  it('puts throw line gear in Throw Lines & Weights, including throw bags', () => {
    expect(classify('Samson Zing-It Throw Line 180\'')).toBe('Throw Lines & Weights')
    expect(classify('Buckingham Tear Drop Throw Bag, 12 oz')).toBe('Throw Lines & Weights')
    expect(classify('Notch Zero Throw Weight 12 OZ')).toBe('Throw Lines & Weights')
    expect(classify('Jameson Big Shot Throw Bag Launcher')).toBe('Throw Lines & Weights')
    expect(classify('Jameson Big Shot Replacement Pouch & Sling')).toBe('Throw Lines & Weights')
  })

  it('puts spurs, gaffs, ascenders, and rope wrenches in Spurs & Ascenders', () => {
    expect(classify('Panther Tree Climbing Spikes')).toBe('Spurs & Ascenders')
    expect(classify('Buckingham Steel Tree Climbers (pair), Gaff 2.25"')).toBe('Spurs & Ascenders')
    expect(classify('Kong Futura Hand Ascender Right-Hand Version, 5.51"')).toBe('Spurs & Ascenders')
    expect(classify('ISC Rope Wrench')).toBe('Spurs & Ascenders')
    expect(classify('Notch Rope Runner')).toBe('Spurs & Ascenders')
    expect(classify('Weaver Upper Climber Straps, Coated Webbing, 23"')).toBe('Spurs & Ascenders')
  })

  it('puts rope bags and pouches in Bags & Storage, including throwline storage', () => {
    expect(classify('DMM Porter Rope Bag 70l')).toBe('Bags & Storage')
    expect(classify('Buckingham Throwline Storage Bag')).toBe('Bags & Storage')
    expect(classify('Weaver Pistol Pruner Pouch')).toBe('Bags & Storage')
    expect(classify('Notch Hauler 70l')).toBe('Bags & Storage')
  })

  it('classifies every current rope-climbing catalog item out of Other', () => {
    expect(catalogItems).toHaveLength(349)
    const other = catalogItems.filter((item) => classifyRopeClimbingItem(item) === 'Other')
    expect(other.map((item) => item.name)).toEqual([])
  })
})

describe('resolveItemSubcategory', () => {
  it('uses an explicit database subcategory when one is set', () => {
    expect(
      resolveItemSubcategory(
        { name: 'Pelican Arborist Climbing Rope, 7/16", 150 ft', subcategory: 'Climbing rope', specs: null },
        ROPE_CLIMBING_SLUG
      )
    ).toBe('Climbing rope')
  })

  it('classifies rope-climbing items when subcategory is null', () => {
    expect(
      resolveItemSubcategory(
        { name: 'DMM Boa HMS Carabiner, gate 23 mm', subcategory: null, specs: null },
        ROPE_CLIMBING_SLUG
      )
    ).toBe('Carabiners & Clasps')
  })

  it('does not invent a subcategory for other categories when the database value is null', () => {
    expect(
      resolveItemSubcategory({ name: 'Pruner', subcategory: null, specs: null }, 'hand-tools')
    ).toBeNull()
  })
})

describe('buildSubcategoryTabs', () => {
  const items = [
    { name: 'Pelican Arborist Climbing Rope, 7/16", 150 ft', subcategory: null, specs: null },
    { name: 'DMM Boa HMS Carabiner, gate 23 mm', subcategory: null, specs: null },
    { name: 'DMM Ultra O Locksafe Carabiner, Blue', subcategory: null, specs: null },
  ]

  it('puts All first with the full count, then each non-empty subcategory', () => {
    expect(buildSubcategoryTabs(items, ROPE_CLIMBING_SLUG)).toEqual([
      { id: ALL_SUBCATEGORY_ID, label: 'All', count: 3 },
      { id: 'Ropes', label: 'Ropes', count: 1 },
      { id: 'Carabiners & Clasps', label: 'Carabiners & Clasps', count: 2 },
    ])
  })

  it('returns no tabs when a category has no resolvable subcategories', () => {
    expect(
      buildSubcategoryTabs([{ name: 'Pruner', subcategory: null, specs: null }], 'hand-tools')
    ).toEqual([])
  })

  it('keeps an explicit database subcategory as its own tab', () => {
    const tabs = buildSubcategoryTabs(
      [
        { name: 'Custom rope', subcategory: 'Climbing rope', specs: null },
        { name: 'DMM Boa HMS Carabiner, gate 23 mm', subcategory: null, specs: null },
      ],
      ROPE_CLIMBING_SLUG
    )
    expect(tabs.map((tab) => tab.label)).toEqual(['All', 'Carabiners & Clasps', 'Climbing rope'])
  })
})

describe('itemMatchesSubcategory', () => {
  const rope = { name: 'Pelican Arborist Climbing Rope, 7/16", 150 ft', subcategory: null, specs: null }

  it('shows every item when All is selected', () => {
    expect(itemMatchesSubcategory(rope, ROPE_CLIMBING_SLUG, ALL_SUBCATEGORY_ID)).toBe(true)
  })

  it('filters to the selected classified subcategory', () => {
    expect(itemMatchesSubcategory(rope, ROPE_CLIMBING_SLUG, 'Ropes')).toBe(true)
    expect(itemMatchesSubcategory(rope, ROPE_CLIMBING_SLUG, 'Carabiners & Clasps')).toBe(false)
  })
})
