// FEAT-genre-system Step 7 — typed client for the public genre map (/genres).
//
// GET /api/genres/tree returns the 2-tier containment forest (roots, children
// inlined); each node carries album_count (the grouped album_genres count that
// drives the share-bars). PUT /api/genres/{id} is the owner's inline edit surface
// (label / definition_md / position only — no rename of the taxonomy shape, no
// create/delete here). The read carries the Bearer when logged in (skips
// edge_guard) and otherwise rides CloudFront's injected x-origin-verify; mutations
// go through apiFetch (Bearer + 401 refresh). Routes live on PUBLIC_BACKEND_API_URL.
import { apiFetch } from '@lib/api'
import type { components } from '@lib/api.gen'

const BASE = import.meta.env.PUBLIC_BACKEND_API_URL as string

type ApiGenreNode = components['schemas']['Backend_GenreNode']
type ApiTreeResponse = components['schemas']['Backend_GenreTreeResponse']

/** A genre node, camelCased from the API for component use. */
export interface GenreNode {
  id: string
  slug: string
  label: string
  parentId: string | null
  /** Editorial prose (markdown). May be empty — no definition written yet. */
  definitionMd: string
  position: number
  /** Albums tagged with this genre in album_genres (all confidences). */
  albumCount: number
  children: GenreNode[]
}

/**
 * A tier-1 relationship edge (FEAT-genre-subgenres). Drives the /genres ego-view.
 * `type` ∈ influenced_by | related | parent (parent = the multi-parent fallback).
 */
export interface GenreEdge {
  fromId: string
  toId: string
  type: string
}

/** The full genre map: containment forest + the relationship edges over it. */
export interface GenreMapData {
  genres: GenreNode[]
  edges: GenreEdge[]
}

/** Fields the owner can PUT. All optional; only sent fields are applied. */
export interface GenrePatch {
  label?: string
  definition_md?: string
  position?: number
}

function mapNode(n: ApiGenreNode): GenreNode {
  return {
    id: n.id,
    slug: n.slug,
    label: n.label,
    parentId: n.parent_id ?? null,
    definitionMd: n.definition_md ?? '',
    position: n.position ?? 0,
    albumCount: n.album_count ?? 0,
    children: (n.children ?? []).map(mapNode),
  }
}

async function asJson<T>(res: Response | null): Promise<T> {
  if (!res)
    throw new Error('network error (no response)')
  if (!res.ok)
    throw new Error(`HTTP ${res.status}`)
  return res.json() as Promise<T>
}

// The memos below keep successes only: a failed read drops its memo, so the next
// caller goes back to the network.
let genreTreePromise: Promise<GenreNode[]> | null = null

/** GET /api/genres/tree — the full containment forest (public read). */
export function fetchGenreTree(): Promise<GenreNode[]> {
  if (!genreTreePromise) {
    genreTreePromise = apiFetch(`${BASE}/api/genres/tree`, { method: 'GET' })
      .then(asJson<ApiTreeResponse>)
      .then(data => (data.genres ?? []).map(mapNode))
      .catch((err) => {
        genreTreePromise = null
        throw err
      })
  }
  return genreTreePromise
}

type ApiRootsResponse = components['schemas']['Backend_GenreRootsResponse']

/** Tier-0 genre reduced to what the homepage share-bars render. */
export interface GenreRootSlim {
  slug: string
  label: string
  albumCount: number
}

let genreRootsPromise: Promise<GenreRootSlim[]> | null = null

/**
 * GET /api/genres/roots — tier-0 slug/label/albumCount only (public read).
 * PERF-home-genre-payload: the homepage share-bars need exactly these three
 * fields; the full /tree ships ~742 KB decoded of edges + definitions the
 * home never reads. /genres and the writer keep using fetchGenreTree().
 */
export function fetchGenreRoots(): Promise<GenreRootSlim[]> {
  if (!genreRootsPromise) {
    genreRootsPromise = apiFetch(`${BASE}/api/genres/roots`, { method: 'GET' })
      .then(asJson<ApiRootsResponse>)
      .then(data => (data.genres ?? []).map(g => ({
        slug: g.slug,
        label: g.label,
        albumCount: g.album_count ?? 0,
      })))
      .catch((err) => {
        genreRootsPromise = null
        throw err
      })
  }
  return genreRootsPromise
}

export type GenreAlbum = components['schemas']['Backend_GenreAlbumItem']

/** GET /api/genres/{slug}/albums — one page of the albums tagged with a genre (public read). */
export async function fetchGenreAlbums(slug: string, limit: number, offset: number): Promise<{ items: GenreAlbum[], total: number }> {
  const res = await apiFetch(`${BASE}/api/genres/${encodeURIComponent(slug)}/albums?limit=${limit}&offset=${offset}`, { method: 'GET' })
  return asJson<components['schemas']['Backend_GenreAlbumsResponse']>(res)
}

/** Read-only deep link to a genre's ego view. */
export function genreMapHref(slug: string): string {
  return `/genres/?g=${encodeURIComponent(slug)}`
}

let genreSlugMapPromise: Promise<Map<string, string>> | null = null

function genreSlugMap(): Promise<Map<string, string>> {
  if (!genreSlugMapPromise) {
    genreSlugMapPromise = fetchGenreTree()
      .then((forest) => {
        const labels = new Map<string, string>()
        const visit = (node: GenreNode) => {
          labels.set(node.label.toLocaleLowerCase(), node.slug)
          node.children.forEach(visit)
        }
        forest.forEach(visit)
        return labels
      })
      .catch(() => {
        genreSlugMapPromise = null
        return new Map()
      })
  }
  return genreSlugMapPromise
}

/** Resolve an exact, case-insensitive taxonomy label to its genre slug. */
export async function resolveGenreSlug(label: string): Promise<string | null> {
  return (await genreSlugMap()).get(label.toLocaleLowerCase()) ?? null
}

/**
 * GET /api/genres/tree — containment forest plus relationship edges, for the
 * Genre Map ego-view (FEAT-genre-subgenres Step 4). Same endpoint as
 * fetchGenreTree; this variant also surfaces the `edges` array.
 */
export async function fetchGenreMap(): Promise<GenreMapData> {
  const res = await apiFetch(`${BASE}/api/genres/tree`, { method: 'GET' })
  const data = await asJson<ApiTreeResponse>(res)
  return {
    genres: (data.genres ?? []).map(mapNode),
    edges: (data.edges ?? []).map(e => ({ fromId: e.from_id, toId: e.to_id, type: e.type })),
  }
}

/** PUT /api/genres/{id} — owner inline edit (label / definition / position). */
export async function updateGenre(id: string, patch: GenrePatch): Promise<GenreNode> {
  const res = await apiFetch(`${BASE}/api/genres/${id}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
  return mapNode(await asJson<ApiGenreNode>(res))
}
