// The look of the Pocket Buckit tray. It was a user setting once; the owner fixed
// it to one design (2026-12-26), so a `pb:design` value left in localStorage is
// ignored. `PocketTray` still takes the design as data.

export type PocketEntry = 'single' | 'dual-same' | 'dual-filtered'
export type PocketShell = 'f1' | 'f2' | 'f3' | 'f4' | 'f5' | 'f6'
export type PocketWeight = 'editorial' | 'light'
export type PocketOrder = 'pinned' | 'recent' | 'contextual'
export type PocketOverflow = 'scroll' | 'more' | 'search'
export type PocketTreeDepth = 0 | 1 | 2
export type PocketInspect = 'above' | 'card' | 'side' | 'drawer'

export interface PocketBuckitDesign {
  /** entry-control model. */
  entry: PocketEntry
  /** tray-shell family. */
  shell: PocketShell
  /** shell weight; ignored / forced 'light' when shell ∈ {f5,f6}. */
  weight: PocketWeight
  /** resting rail order. */
  order: PocketOrder
  /** many-bucket overflow strategy. */
  overflow: PocketOverflow
  /** in-tray tree-navigation depth before handing off to the full page. */
  treeDepth: PocketTreeDepth
  /** quick-inspection surface. */
  inspect: PocketInspect
}

export const POCKET_DESIGN: PocketBuckitDesign = {
  entry: 'single',
  shell: 'f2',
  weight: 'light',
  order: 'pinned',
  overflow: 'more',
  treeDepth: 1,
  inspect: 'above',
}

/** True when the resolved design renders via the light engine (light weight or F5/F6). */
export function isLightDesign(d: PocketBuckitDesign): boolean {
  return d.weight === 'light' || d.shell === 'f5' || d.shell === 'f6'
}

/**
 * The engine family string the `PocketTray` dispatcher feeds to the ported atlas
 * engines: F5/F6 are their own light families; F1–F4 map to `f{n}l` under light
 * weight, else the editorial `f{n}`.
 */
export function engineFamily(d: PocketBuckitDesign): string {
  if (d.shell === 'f5' || d.shell === 'f6')
    return d.shell
  return d.weight === 'light' ? `${d.shell}l` : d.shell
}
