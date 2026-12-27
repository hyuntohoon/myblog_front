// A bucket row carries more than its album: the member's memo, the overnight-draft
// flag, the research tick and the linked post. DELETE drops the whole row, and POST
// /items takes only the album id, so putting an album back is two writes. Both undo
// paths (the board's trash, the tray's 되돌리기) go through here.
import type { BoardAlbum, BoardBucket, BucketItemPatch } from '@lib/buckets'
import { addBucketItem, findBucket, updateBucketItemMemo } from '@lib/buckets'
import { bucketStore } from './bucketStore'

type ItemDetails = Pick<BoardAlbum, 'note' | 'prepTonight' | 'researchSelected' | 'postId'>

export interface RestoreOutcome {
  /** The album's row in the bucket now, or null when it is there but not in our tree yet. */
  item: BoardAlbum | null
  /**
   * `saved` — nothing was lost. `failed` — the album is back without its memo or flags;
   * calling again retries them. `kept` — the bucket already holds this album with a
   * memo of its own, which was not overwritten.
   */
  details: 'saved' | 'failed' | 'kept'
}

/** The synthetic tiles (`__recent__`, `__rating_done__` …) have no row a memo can be saved to. */
export function isRealBucketRow(bucketId: string | undefined): boolean {
  return !!bucketId && !bucketId.startsWith('__')
}

/** Write item fields into the shared tree, so a later remove takes the current values with it. */
export function patchStoredItem(itemId: string, fields: Partial<ItemDetails>): void {
  let found = false
  const walk = (buckets: BoardBucket[]): BoardBucket[] => buckets.map(b => ({
    ...b,
    albums: b.albums.map((a) => {
      if (a.itemId !== itemId)
        return a
      found = true
      return { ...a, ...fields }
    }),
    children: walk(b.children),
  }))
  const next = walk(bucketStore.getTree())
  if (found)
    bucketStore.setTree(next)
}

/** Put a removed album back with its memo and flags. Rejects when the album itself was not added. */
export async function restoreAlbumItem(bucketId: string, album: { albumId: string } & Partial<ItemDetails>): Promise<RestoreOutcome> {
  const patch: BucketItemPatch = {}
  const fields: Partial<ItemDetails> = {}
  if (album.note)
    patch.note = fields.note = album.note
  if (album.prepTonight)
    patch.prep_tonight = fields.prepTonight = true
  if (album.researchSelected)
    patch.research_selected = fields.researchSelected = true
  if (album.postId)
    patch.post_id = fields.postId = album.postId

  const { item: added } = await addBucketItem(bucketId, album.albumId)
  // A 409: the album is already back, by hand or by an earlier call whose second write failed.
  const row = added ?? findBucket(bucketStore.getTree(), bucketId)?.albums.find(a => a.albumId === album.albumId) ?? null
  if (Object.keys(patch).length === 0)
    return { item: row, details: 'saved' }
  if (!row)
    return { item: null, details: 'failed' }
  if (album.note && row.note && row.note !== album.note)
    return { item: row, details: 'kept' }
  try {
    await updateBucketItemMemo(bucketId, row.itemId, patch)
  }
  catch {
    return { item: row, details: 'failed' }
  }
  patchStoredItem(row.itemId, fields)
  return { item: { ...row, ...fields }, details: 'saved' }
}
