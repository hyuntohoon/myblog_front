// The owner's Spotify-library bucket: ask for a sync (the worker does it), then
// re-read that one bucket. The rest of the tree, the queue included, is untouched.
import { useCallback, useEffect, useRef, useState } from 'react'
import { getSpotifyLibraryState, syncSpotifyLibrary } from '../spotify.api'
import type { SpotifyLibraryState } from '../spotify.api'
import { listBuckets, SLIB_KIND } from '@lib/buckets'
import { bucketStore } from '@lib/pocketBuckit/bucketStore'
import { isOwnerUser } from '@lib/owner'

export const POLL_MS = 3_000
const POLL_CAP = 20

async function refreshLibraryBucket(): Promise<void> {
  const fresh = (await listBuckets()).find(b => b.kind === SLIB_KIND)
  if (!fresh)
    return
  const tree = bucketStore.getTree()
  bucketStore.setTree(tree.some(b => b.id === fresh.id) ? tree.map(b => b.id === fresh.id ? fresh : b) : [...tree, fresh])
}

export function useMiniLibrary(active: boolean) {
  const [owner, setOwner] = useState(false)
  const [state, setState] = useState<SpotifyLibraryState | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [failed, setFailed] = useState(false)
  const running = useRef(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    void isOwnerUser().then(v => alive.current && setOwner(v))
    return () => {
      alive.current = false
    }
  }, [])

  const sync = useCallback(async () => {
    if (running.current)
      return
    running.current = true
    setSyncing(true)
    setFailed(false)
    try {
      await syncSpotifyLibrary().catch(() => alive.current && setFailed(true))
      let next = await getSpotifyLibraryState()
      for (let i = 0; alive.current && next.sync_in_flight && i < POLL_CAP; i++) {
        setState(next)
        await new Promise(resolve => window.setTimeout(resolve, POLL_MS))
        next = await getSpotifyLibraryState()
      }
      if (alive.current)
        setState(next)
      await refreshLibraryBucket()
    }
    catch {
      if (alive.current)
        setFailed(true)
    }
    finally {
      running.current = false
      if (alive.current)
        setSyncing(false)
    }
  }, [])

  useEffect(() => {
    if (owner && active)
      void sync()
  }, [owner, active, sync])

  return { owner, state, syncing, failed, sync }
}
