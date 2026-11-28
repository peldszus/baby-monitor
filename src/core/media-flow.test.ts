import { describe, expect, it } from 'vitest'
import { AUDIO_FLOW_WINDOW_MS, MediaFlowMonitor, VIDEO_FLOW_WINDOW_MS } from './media-flow'
import type { InboundSnapshot } from './media-stats'

function snapshot(partial: Partial<InboundSnapshot> = {}): InboundSnapshot {
  return {
    at: 0,
    audioBytes: 0,
    audioPackets: 0,
    videoBytes: 0,
    videoFrames: 0,
    ...partial,
  }
}

describe('media flow monitor', () => {
  it('does not report activity from a single sample', () => {
    let now = 1000
    const monitor = new MediaFlowMonitor(() => now)
    monitor.record(snapshot({ audioBytes: 500, videoBytes: 900 }))
    expect(monitor.state()).toMatchObject({ audioFlowing: false, videoFlowing: false })
    now += 1000
    monitor.record(snapshot({ audioBytes: 900, videoBytes: 1400 }))
    expect(monitor.state()).toMatchObject({ audioFlowing: true, videoFlowing: true })
  })

  it('uses the asymmetric audio and video windows', () => {
    let now = 1000
    const monitor = new MediaFlowMonitor(() => now)
    monitor.record(snapshot())
    now += 1000
    monitor.record(snapshot({ audioBytes: 100, videoBytes: 200 }))
    now += VIDEO_FLOW_WINDOW_MS
    expect(monitor.state(now)).toMatchObject({ audioFlowing: true, videoFlowing: false })
    now += AUDIO_FLOW_WINDOW_MS - VIDEO_FLOW_WINDOW_MS
    expect(monitor.state(now)).toMatchObject({ audioFlowing: false, videoFlowing: false })
  })

  it('counts packet and frame progress as activity', () => {
    let now = 0
    const monitor = new MediaFlowMonitor(() => now)
    monitor.record(snapshot())
    now = 1000
    monitor.record(snapshot({ audioPackets: 5, videoFrames: 7 }))
    expect(monitor.state()).toMatchObject({ audioFlowing: true, videoFlowing: true })
  })

  it('tracks any-channel idle time', () => {
    let now = 0
    const monitor = new MediaFlowMonitor(() => now)
    monitor.record(snapshot())
    now = 1000
    monitor.record(snapshot({ audioBytes: 10 }))
    now = 1500
    expect(monitor.state().anyIdleMs).toBe(500)
    now = 2500
    monitor.record(snapshot({ audioBytes: 20 }))
    expect(monitor.state().anyIdleMs).toBe(0)
  })

  it('treats a counter reset as fresh activity for that channel', () => {
    let now = 0
    const monitor = new MediaFlowMonitor(() => now)
    monitor.record(snapshot())
    now = 1000
    monitor.record(snapshot({ audioBytes: 5000, videoBytes: 9000 }))
    now = 2000
    monitor.record(snapshot({ audioBytes: 5000, videoBytes: 40 }))
    expect(monitor.state()).toMatchObject({ audioFlowing: true, videoFlowing: true })
    expect(monitor.state().videoIdleMs).toBe(0)
  })

  it('clears all measurements on reset', () => {
    let now = 0
    const monitor = new MediaFlowMonitor(() => now)
    monitor.record(snapshot())
    now = 1000
    monitor.record(snapshot({ audioBytes: 10, videoBytes: 20 }))
    monitor.reset()
    expect(monitor.state()).toMatchObject({
      audioFlowing: false,
      videoFlowing: false,
      audioIdleMs: 0,
      videoIdleMs: 0,
      anyIdleMs: 0,
    })
  })
})
