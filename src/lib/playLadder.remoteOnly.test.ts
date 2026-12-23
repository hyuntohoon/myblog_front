// The desktop mini window never makes sound itself: a cold start wakes an open
// Spotify app by id instead of raising this window as a device.
import { setRemoteOnly } from '@lib/playback/remoteOnly'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetPlaybackState, __setRemoteConfirmSchedule, hasPlayableDevice, isSdkLoaded, NO_SPOTIFY_MESSAGE, play, transferPlayback } from '@lib/spotifyPlayback'

vi.mock('@lib/auth', () => ({ isLoggedIn: vi.fn(() => true), getAuthHeader: vi.fn(() => ({})), refreshAccessToken: vi.fn() }))

const json = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response
let played: string[]

function install(devices: unknown[]): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/api/playback/spotify-token'))
      return json({ access_token: 'tok', expires_in: 3600 })
    if (url.endsWith('/devices'))
      return json({ devices })
    if (url.includes('/me/player/play')) {
      played.push(url)
      return json({}, url.includes('device_id=') ? 204 : 404)
    }
    throw new Error(`unstubbed fetch: ${url}`)
  }))
}

const intent = { kind: 'uris', uris: ['spotify:track:a'] } as const

describe('remote-only play', () => {
  beforeEach(() => {
    played = []
    __resetPlaybackState()
    setRemoteOnly(true)
  })
  afterEach(() => {
    setRemoteOnly(false)
    vi.unstubAllGlobals()
  })

  it('wakes an idle computer before an idle phone, without loading the SDK', async () => {
    install([{ id: 'phone', type: 'Smartphone' }, { id: 'pc', type: 'Computer' }])
    const outcome = await play({ ...intent, uris: [...intent.uris] })
    expect(outcome).toMatchObject({ ok: true, rung: 'remote' })
    expect(played.at(-1)).toContain('device_id=pc')
    expect(isSdkLoaded()).toBe(false)
  })

  it('asks for Spotify when no device exists', async () => {
    install([])
    expect(await hasPlayableDevice()).toBe(false)
    expect(await play({ ...intent, uris: [...intent.uris] })).toMatchObject({ ok: false, message: NO_SPOTIFY_MESSAGE })
    expect(isSdkLoaded()).toBe(false)
  })

  it('does not ask the device that stayed silent a second time', async () => {
    __setRemoteConfirmSchedule([0])
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/api/playback/spotify-token'))
        return json({ access_token: 'tok', expires_in: 3600 })
      if (url.endsWith('/devices'))
        return json({ devices: [{ id: 'pc', name: 'PC', type: 'Computer', is_active: true }] })
      if (url.includes('/me/player/play')) {
        played.push(url)
        return json({}, 204)
      }
      // The read-back: accepted, but nothing is playing.
      return json({ is_playing: false, item: null, device: { id: 'pc' } })
    }))
    const outcome = await play({ ...intent, uris: [...intent.uris] })
    expect(outcome.ok).toBe(false)
    expect(played).toHaveLength(1)
  })

  it('refuses to raise this window as a device', async () => {
    install([])
    expect(await transferPlayback('x', { raiseInPageFirst: true })).toMatchObject({ ok: false })
    expect(isSdkLoaded()).toBe(false)
  })
})
