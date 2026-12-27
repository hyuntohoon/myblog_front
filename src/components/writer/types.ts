export interface AlbumSearchResult {
  kind: 'album'
  id: string
  title: string
  cover_url: string | null
  release_date: string | null
  artist_name: string | null
  spotify_id: string | null
  source?: 'db' | 'spotify'
}

export interface ArtistSearchResult {
  kind: 'artist'
  id: string
  name: string
  cover_url: string | null
  spotify_id: string | null
  source?: 'db' | 'spotify'
}

export interface TrackSearchResult {
  kind: 'track'
  id: string
  title: string
  album_id: string | null
  album_spotify_id: string | null
  album_title: string | null
  cover_url: string | null
  artist_name: string | null
  feat_artist_names: string[]
  spotify_id: string | null
  source?: 'db' | 'spotify'
}

export type SearchResultItem = AlbumSearchResult | ArtistSearchResult | TrackSearchResult

export interface TrackInfo {
  id: string
  title: string
  track_no: number | null
}

export interface AlbumDetail {
  id: string
  title: string
  cover_url: string | null
  release_date: string | null
  artists: Array<{ id: string, name: string }>
  tracks: TrackInfo[]
  // FEAT-writer-lowfreq-redesign Step 4: when the user picks an artist (not
  // an album) as the subject, we still flow through AlbumDetail so the writer
  // chrome doesn't fork. WriterApp branches on `kind` when building the post
  // payload — artist subjects send album_ids=[] + artist_ids=[id].
  kind?: 'album' | 'artist'
  // FEAT-writer-lowfreq-redesign Step 6: writer seeds the BEST NEW pill from
  // this on subject pick. SubjectBlock reads it from the album lookup; for
  // artist subjects it stays undefined and the pill stays off.
  best_new?: boolean
}

export type SaveStatus = 'saved' | 'dirty'
export type WriterView = 'edit' | 'preview'

// SECTIONS moved to `src/lib/sections.ts` (STAB-5 Step 3) — the single
// authoritative build-time seed of the public section taxonomy.

export interface DraftPersist {
  subject: AlbumDetail | null
  score: number
  headline: string
  dek: string
  body: string
  section: string
  publishDate: string
  // FEAT-view-redesign Step 3: set of picked track IDs (no order, no limit).
  recommendedTrackIds: string[]
  // STAB-5 Step 4: selected review-tag labels (cross-cutting M:N). Optional so
  // older drafts in localStorage deserialize cleanly (undefined → no tags).
  tags?: string[]
  // FEAT-genre-subgenres Step 2: selected sub-genre ids (post_genres). Optional so
  // older drafts in localStorage deserialize cleanly (undefined → no genres).
  genreIds?: string[]
  lastSaved: string
  // FEAT-writer-lowfreq-redesign Step 6: editor-set BEST NEW MUSIC flag.
  // Optional so older drafts in localStorage deserialize cleanly (undefined → off).
  subjectBestNew?: boolean
  // The DB row id once a draft has been saved. Persisted so reopening /write
  // (localStorage restore, no ?id=) keeps the create→update linkage — otherwise
  // the next save re-creates the row and collides on the unique slug (409
  // "같은 제목의 글이 이미 있습니다"). Optional: older drafts have none.
  dbPostId?: string | null
  // The row's status when it was loaded or saved: 임시저장 must not turn a
  // published post back into a draft.
  dbStatus?: string | null
  // Typed here and not yet sent to the server. ?id= offers it back on the next open.
  unsaved?: boolean
}
