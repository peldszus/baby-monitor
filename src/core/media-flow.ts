import type { InboundSnapshot } from './media-stats'

export const VIDEO_FLOW_WINDOW_MS = 4000
export const AUDIO_FLOW_WINDOW_MS = 8000

export type Clock = () => number

export interface MediaFlowState {
  audioFlowing: boolean
  videoFlowing: boolean
  audioIdleMs: number
  videoIdleMs: number
  anyIdleMs: number
}

interface Baseline {
  audioBytes: number
  audioPackets: number
  videoBytes: number
  videoFrames: number
}

/**
 * Measures whether receive counters advance. It deliberately has no opinion
 * about health: a stalled counter may be an intentional switch-off.
 */
export class MediaFlowMonitor {
  private baseline: Baseline | null = null
  private sampledAt: number | null = null
  private lastAudioAdvanceAt: number | null = null
  private lastVideoAdvanceAt: number | null = null
  private lastAnyAdvanceAt: number | null = null

  constructor(private readonly now: Clock = () => performance.now()) {}

  record(snapshot: InboundSnapshot): void {
    const at = this.now()
    if (!this.baseline) {
      this.baseline = this.counters(snapshot)
      this.sampledAt = at
      return
    }

    const audioRegressed =
      (snapshot.audioBytes > 0 || snapshot.audioPackets > 0) &&
      (snapshot.audioBytes < this.baseline.audioBytes ||
        snapshot.audioPackets < this.baseline.audioPackets)
    const videoRegressed =
      (snapshot.videoBytes > 0 || snapshot.videoFrames > 0) &&
      (snapshot.videoBytes < this.baseline.videoBytes ||
        snapshot.videoFrames < this.baseline.videoFrames)
    const audioAdvanced =
      audioRegressed ||
      snapshot.audioBytes > this.baseline.audioBytes ||
      snapshot.audioPackets > this.baseline.audioPackets
    const videoAdvanced =
      videoRegressed ||
      snapshot.videoBytes > this.baseline.videoBytes ||
      snapshot.videoFrames > this.baseline.videoFrames

    if (audioAdvanced) this.lastAudioAdvanceAt = at
    if (videoAdvanced) this.lastVideoAdvanceAt = at
    if (audioAdvanced || videoAdvanced) this.lastAnyAdvanceAt = at
    this.baseline = this.counters(snapshot)
  }

  state(now = this.now()): MediaFlowState {
    const audioIdleMs = this.idle(now, this.lastAudioAdvanceAt)
    const videoIdleMs = this.idle(now, this.lastVideoAdvanceAt)
    return {
      audioFlowing:
        this.lastAudioAdvanceAt !== null && now - this.lastAudioAdvanceAt < AUDIO_FLOW_WINDOW_MS,
      videoFlowing:
        this.lastVideoAdvanceAt !== null && now - this.lastVideoAdvanceAt < VIDEO_FLOW_WINDOW_MS,
      audioIdleMs,
      videoIdleMs,
      anyIdleMs: this.idle(now, this.lastAnyAdvanceAt),
    }
  }

  reset(): void {
    this.baseline = null
    this.sampledAt = null
    this.lastAudioAdvanceAt = null
    this.lastVideoAdvanceAt = null
    this.lastAnyAdvanceAt = null
  }

  private idle(now: number, lastAdvanceAt: number | null): number {
    const since = lastAdvanceAt ?? this.sampledAt
    return since === null ? 0 : Math.max(0, now - since)
  }

  private counters(snapshot: InboundSnapshot): Baseline {
    return {
      audioBytes: snapshot.audioBytes,
      audioPackets: snapshot.audioPackets,
      videoBytes: snapshot.videoBytes,
      videoFrames: snapshot.videoFrames,
    }
  }
}
