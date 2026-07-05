import type { Block } from '../types'

export interface GeocodeTarget {
  containerId: string
  block: Block
}

/**
 * Batch auto-geocoding is intentionally disabled.
 *
 * Every block's `place.lat/lng` is now set only via explicit user action:
 * - "使用此定位" in the sidebar for a resolved must-visit entry
 * - "在地图上查找" inside the block editor
 * - Adding a place from the Map tab's search
 *
 * The previous background behaviour (auto-geocode by `place.name` — and, for
 * a while, even by `title`) meant that typing a non-place like "机票" as a
 * candidate ended up pinning it to a random village. Users had no simple way
 * to see that this happened or to undo it. Making all coordinate writes
 * explicit is a small workflow cost (one click per confirmed place) and buys
 * us confidence that the map only shows things the user actually wanted.
 *
 * The hook itself is preserved so its call sites don't have to change;
 * it always reports "not geocoding" and never mutates a block.
 */
export function useGeocodeBlocks(_targets: GeocodeTarget[]): boolean {
  return false
}
