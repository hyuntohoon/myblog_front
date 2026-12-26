// FEAT-member-player Step 7 — the user-facing capability matrix, in ONE place.
//
// The RFC's rule for Step 7 is that the matrix is the single source and every
// surface regenerates from it. When 7a shipped there was one consumer, so the rows
// were hand-rolled inside `SpotifyIntegrationTab`; `SettingsApp` then grew its own
// copy, and the two had already drifted — one says '스냅샷', the other says
// '최근 재생 스냅샷' for the same capability. 7b and 7c would have made that four
// copies, so the rows move here first and the surfaces become renderers.
//
// This module is deliberately pure data + derivation: no React, no fetching. The
// help page (7c) is prerendered and cannot read a live session, so it renders the
// same rows with `situation: null` — one code path, two audiences.
import type { SpotifyCapabilityStanding } from '@lib/spotifyCapability'
import type { SpotifyScopeGeneration } from '@components/member/integrations.api'
import { spotifyGenerationAtLeast } from '@components/member/integrations.api'

/** Everything the matrix needs to know about one member, right now. */
export interface CapabilitySituation {
  connected: boolean
  generation: SpotifyScopeGeneration
  probe: SpotifyCapabilityStanding
}

export interface CapabilityRow {
  /** Stable id — what a caller filters on, so copy edits never break a filter. */
  id: 'snapshot' | 'live-bar' | 'transport' | 'device-hint' | 'lyrics-live' | 'skip-play' | 'liked' | 'queue' | 'modes'
  label: string
  /** What this member gets today. */
  standing: string
  /** True when it actually works right now — drives the muted/normal styling. */
  on: boolean
  /** Audience-neutral description for the help page, independent of any session. */
  what: string
  /**
   * What unlocks it. For a live situation this is what THIS member should do next;
   * with no situation it is the capability's inherent gate.
   *
   * Getting this right matters more than it looks: computing it from a fake
   * "disconnected" state made the sessionless help page label every row
   * "필요 Spotify 연동", including the Premium-only ones. Null once it is on.
   */
  unlockedBy: 'connect' | 'reconsent' | 'premium' | null
}

export const SCOPE_GENERATION_COPY: Record<SpotifyScopeGeneration, string> = {
  none: '권한 없음',
  legacy: '재생 권한 없음',
  playback: '재생 권한',
  library: '재생·좋아요 권한',
  follow: '재생·좋아요·팔로우 권한',
}

/**
 * The rows for a given situation — or the generic rows when `situation` is null
 * (the prerendered help page, which has no session to read).
 *
 * Two asymmetries this table exists to keep honest, both easy to get backwards:
 *   · 좋아요 and 기기 안내 work on FREE accounts. Only the transport is Premium.
 *   · the transport probe is separate from the library probe, so a transport
 *     degrade must never hide 좋아요.
 */
export function capabilityRows(situation: CapabilitySituation | null): CapabilityRow[] {
  const connected = situation?.connected ?? false
  const generation = situation?.generation ?? 'none'
  const probe = situation?.probe
  // "at least", never a list of the generations that existed when this line was
  // written: Step 5 added `follow` ABOVE `library`, and an equality list would have
  // read the newest grant as having neither playback nor library — turning the whole
  // matrix off for exactly the members who granted the most.
  const modernPlayback = connected && spotifyGenerationAtLeast(generation, 'playback')
  const library = connected && spotifyGenerationAtLeast(generation, 'library')

  const transportStanding = !situation ?
    'Spotify Premium' :
    !modernPlayback ?
      '—' :
      probe?.transport === 'available' ?
        '사용 가능' :
        probe?.transport === 'no-capability' ?
          '제한됨(Premium/기기 상태)' :
          'Premium이면 가능'
  const transportOn = !!situation && modernPlayback && probe?.transport === 'available'

  const generic = (on: boolean, need: string) => (situation ? (on ? '사용 가능' : '—') : need)

  return [
    {
      id: 'snapshot',
      label: '최근 들은 곡',
      standing: generic(connected, 'Spotify 또는 Last.fm 연결'),
      on: connected,
      what: '마지막으로 들은 곡을 보여 줘요.',
      unlockedBy: !situation ? 'connect' : connected ? null : 'connect',
    },
    {
      id: 'live-bar',
      label: '재생 중인 곡',
      standing: generic(connected, 'Spotify 연결'),
      on: connected,
      what: '재생 중인 곡과 위치를 보여 줘요.',
      unlockedBy: !situation ? 'connect' : connected ? null : 'connect',
    },
    {
      id: 'lyrics-live',
      label: '실시간 가사',
      standing: generic(connected, 'Spotify 연결'),
      on: connected,
      what: '재생에 맞춰 가사가 넘어가요.',
      unlockedBy: !situation ? 'connect' : connected ? null : 'connect',
    },
    {
      id: 'device-hint',
      label: '기기 전환',
      // On the sessionless page this must not read as "재동의 필요 없음" while the
      // 필요 chip below it says Spotify 연동 — the two together looked contradictory
      // in the 7c render. State the requirement, then the free-account exemption.
      standing: !situation ? 'Spotify 연결 · 무료 가능' : modernPlayback ? '사용 가능' : '—',
      on: modernPlayback,
      what: '재생 중인 기기를 보고 다른 기기로 옮겨요.',
      unlockedBy: !situation ? 'connect' : modernPlayback ? null : connected ? 'reconsent' : 'connect',
    },
    {
      id: 'transport',
      label: '재생/일시정지/seek',
      standing: transportStanding,
      on: transportOn,
      what: '플레이어 바에서 직접 재생을 조작합니다.',
      unlockedBy: !situation ? 'premium' : transportOn ? null : !connected ? 'connect' : !modernPlayback ? 'reconsent' : 'premium',
    },
    {
      id: 'skip-play',
      label: '다음·이전 / 지정 재생',
      standing: transportStanding,
      on: transportOn,
      what: '앨범이나 곡을 골라 바로 재생해요.',
      unlockedBy: !situation ? 'premium' : transportOn ? null : !connected ? 'connect' : !modernPlayback ? 'reconsent' : 'premium',
    },
    {
      id: 'queue',
      label: '대기열',
      standing: !situation ?
        'Spotify 연결 · 재생은 Premium' :
        !modernPlayback ?
          '—' :
          transportOn ?
            '사용 가능' :
            '담기만 가능',
      on: modernPlayback,
      what: '곡을 순서대로 담고, 고른 곡부터 이어 들어요.',
      unlockedBy: !situation ? 'connect' : modernPlayback ? null : connected ? 'reconsent' : 'connect',
    },
    {
      id: 'modes',
      label: '셔플 · 반복 · 볼륨',
      standing: !situation ? 'Spotify Premium 필요' : transportOn ? '사용 가능' : transportStanding,
      on: transportOn,
      what: '볼륨은 기기가 지원할 때만 보여요.',
      unlockedBy: !situation ? 'premium' : transportOn ? null : !connected ? 'connect' : !modernPlayback ? 'reconsent' : 'premium',
    },
    {
      id: 'liked',
      label: '좋아요',
      standing: !situation ? 'Spotify 연결 · 무료 가능' : library ? '사용 가능' : '—',
      on: library,
      what: 'Spotify 좋아요에 넣고 빼요.',
      unlockedBy: !situation ? 'reconsent' : library ? null : connected ? 'reconsent' : 'connect',
    },
  ]
}

/** One line naming the member's standing, shared by both integration surfaces. */
export function standingLine(situation: CapabilitySituation): string {
  const probeCopy = [
    `재생 조작 ${situation.probe.transport === 'available' ? '가능' : situation.probe.transport === 'no-capability' ? '제한됨' : '확인 전'}`,
    `좋아요 ${situation.probe.library === 'available' ? '가능' : situation.probe.library === 'scope-missing' ? '권한 없음' : '확인 전'}`,
  ].join(' · ')
  return `${situation.connected ? '연결됨' : '연결 안 됨'} · ${SCOPE_GENERATION_COPY[situation.generation]} · 최근 확인: ${probeCopy}`
}

/**
 * Why the transport controls are missing, for the member looking at a bar that has
 * none (7b). Returns null when they are not missing — the caller renders nothing.
 *
 * Deliberately answers the question the member actually asks ("왜 안 보이지"), which
 * is not the same as listing capabilities: it names the ONE next action.
 */
export function whyNoControls(situation: CapabilitySituation): { reason: string, action: string, href?: string } | null {
  const modernPlayback = situation.connected && spotifyGenerationAtLeast(situation.generation, 'playback')
  if (!situation.connected)
    return { reason: 'Spotify를 연결해야 조작할 수 있어요.', action: '설정에서 연결', href: '/settings/' }
  if (!modernPlayback)
    return { reason: '다시 연결하면 재생을 조작할 수 있어요.', action: '설정에서 다시 연결', href: '/settings/' }
  if (situation.probe.transport === 'no-capability') {
    return {
      reason: 'Premium이 아니거나 재생 중인 기기가 없으면 조작할 수 없어요.',
      action: '기능별 조건 보기',
      href: '/help/player/',
    }
  }
  return null
}
