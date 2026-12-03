import { describe, expect, it } from 'vitest'
import { elapsedSeconds } from './timer'

/** Mirrors the server `public.timer_action()` transition & SAVE calculation semantics. */
function simulateTimerSave(events: Array<{ action: 'START' | 'PAUSE' | 'RESUME' | 'STOP'; at: string }>) {
  let state: 'RUNNING' | 'PAUSED' | 'STOPPED' = 'RUNNING'
  let startedAtMs = 0
  let segmentStartedAtMs: number | null = null
  let accumulatedSeconds = 0
  let updatedAtMs = 0

  for (const event of events) {
    const nowMs = Date.parse(event.at)
    if (event.action === 'START') {
      state = 'RUNNING'
      startedAtMs = nowMs
      segmentStartedAtMs = nowMs
      accumulatedSeconds = 0
      updatedAtMs = nowMs
    } else if (event.action === 'PAUSE' && state === 'RUNNING') {
      accumulatedSeconds += Math.max(0, Math.floor((nowMs - (segmentStartedAtMs ?? nowMs)) / 1000))
      segmentStartedAtMs = null
      state = 'PAUSED'
      updatedAtMs = nowMs
    } else if (event.action === 'RESUME' && state === 'PAUSED') {
      segmentStartedAtMs = nowMs
      state = 'RUNNING'
      updatedAtMs = nowMs
    } else if (event.action === 'STOP' && (state === 'RUNNING' || state === 'PAUSED')) {
      if (state === 'RUNNING') {
        accumulatedSeconds += Math.max(0, Math.floor((nowMs - (segmentStartedAtMs ?? nowMs)) / 1000))
        updatedAtMs = nowMs
      }
      // PAUSED -> STOPPED intentionally preserves updatedAtMs at the previous PAUSE timestamp
      segmentStartedAtMs = null
      state = 'STOPPED'
    }
  }

  const endedAtMs = Math.max(updatedAtMs, startedAtMs + accumulatedSeconds * 1000)
  const pausedSeconds = Math.max(0, Math.floor((endedAtMs - startedAtMs) / 1000) - accumulatedSeconds)
  const durationMinutes = Math.max(1, Math.round(accumulatedSeconds / 60))

  return {
    started_at: new Date(startedAtMs).toISOString(),
    ended_at: new Date(endedAtMs).toISOString(),
    duration_minutes: durationMinutes,
    paused_seconds: pausedSeconds,
  }
}

describe('timer display calculation', () => {
  it('adds the current segment to server accumulated time', () => {
    expect(
      elapsedSeconds(
        { state: 'RUNNING', segment_started_at: '2026-12-02T06:00:00.000Z', accumulated_seconds: 120 },
        Date.parse('2026-12-02T06:00:30.000Z'),
      ),
    ).toBe(150)
  })

  it('does not advance a paused timer', () => {
    expect(elapsedSeconds({ state: 'PAUSED', segment_started_at: null, accumulated_seconds: 180 }, Date.now())).toBe(180)
  })

  it('records actual STOP timestamp as ended_at for RUNNING -> STOPPED while excluding paused time from duration_minutes', () => {
    const saved = simulateTimerSave([
      { action: 'START', at: '2026-12-03T04:00:00.000Z' }, // 10:00 Asia/Dhaka
      { action: 'PAUSE', at: '2026-12-03T04:30:00.000Z' }, // 10:30 Asia/Dhaka
      { action: 'RESUME', at: '2026-12-03T05:00:00.000Z' }, // 11:00 Asia/Dhaka
      { action: 'STOP', at: '2026-12-03T05:30:00.000Z' }, // 11:30 Asia/Dhaka
    ])

    expect(saved).toEqual({
      started_at: '2026-12-03T04:00:00.000Z',
      ended_at: '2026-12-03T05:30:00.000Z',
      duration_minutes: 60,
      paused_seconds: 1800,
    })
  })

  it('preserves previous PAUSE timestamp as ended_at for PAUSED -> STOPPED without counting trailing idle time', () => {
    const saved = simulateTimerSave([
      { action: 'START', at: '2026-12-03T04:00:00.000Z' }, // 10:00
      { action: 'PAUSE', at: '2026-12-03T04:30:00.000Z' }, // 10:30 (last active boundary)
      { action: 'STOP', at: '2026-12-03T05:30:00.000Z' }, // 11:30 (later STOP click while paused)
    ])

    expect(saved).toEqual({
      started_at: '2026-12-03T04:00:00.000Z',
      ended_at: '2026-12-03T04:30:00.000Z',
      duration_minutes: 30,
      paused_seconds: 0,
    })
  })

  it('keeps intermediate paused_seconds accurate when PAUSED -> STOPPED occurs after multiple active segments', () => {
    const saved = simulateTimerSave([
      { action: 'START', at: '2026-12-03T04:00:00.000Z' }, // 10:00
      { action: 'PAUSE', at: '2026-12-03T04:30:00.000Z' }, // 10:30 (+30m active)
      { action: 'RESUME', at: '2026-12-03T05:00:00.000Z' }, // 11:00 (30m paused)
      { action: 'PAUSE', at: '2026-12-03T05:30:00.000Z' }, // 11:30 (+30m active, last active boundary)
      { action: 'STOP', at: '2026-12-03T06:15:00.000Z' }, // 12:15 (45m later STOP click while paused)
    ])

    expect(saved).toEqual({
      started_at: '2026-12-03T04:00:00.000Z',
      ended_at: '2026-12-03T05:30:00.000Z',
      duration_minutes: 60,
      paused_seconds: 1800,
    })
  })
})
