import { describe, expect, it } from 'vitest'
import { evaluateHealth, type ControlHealth, type HealthInput, type StreamHealth } from './health'

function stream(state: StreamHealth): HealthInput['audio'] {
  if (state === 'off') return { wanted: false, confirmed: false, flowing: false }
  if (state === 'flowing') return { wanted: true, confirmed: true, flowing: true }
  return { wanted: true, confirmed: true, flowing: false }
}

function input(audio: StreamHealth, video: StreamHealth, control: ControlHealth): HealthInput {
  return {
    control,
    graceActive: false,
    sessionLost: false,
    audio: stream(audio),
    video: stream(video),
  }
}

const controls: ControlHealth[] = ['ok', 'delayed', 'closed']
const streams: StreamHealth[] = ['flowing', 'stalled', 'off']

type Expected = {
  level: string
  cause: string | null
  actions: string[]
}

function expected(audio: StreamHealth, video: StreamHealth, control: ControlHealth): Expected {
  if (audio === 'stalled' && video === 'stalled') {
    if (control === 'ok') {
      return { level: 'alert', cause: 'audio-video', actions: ['restart-audio', 'restart-video'] }
    }
    return { level: 'lost', cause: null, actions: ['re-pair'] }
  }
  if (control === 'delayed' || control === 'closed') {
    return {
      level: 'warning',
      cause: 'control',
      actions: control === 'closed' ? ['re-pair'] : [],
    }
  }
  if (audio === 'stalled' || video === 'stalled') {
    const cause = audio === 'stalled' ? 'audio' : 'video'
    return {
      level: 'alert',
      cause,
      actions: [cause === 'audio' ? 'restart-audio' : 'restart-video'],
    }
  }
  return { level: 'ok', cause: null, actions: [] }
}

describe('three-channel health', () => {
  for (const audio of streams) {
    for (const video of streams) {
      for (const control of controls) {
        it(`maps audio=${audio}, video=${video}, control=${control}`, () => {
          const verdict = evaluateHealth(input(audio, video, control))
          const want = expected(audio, video, control)
          expect(verdict.level).toBe(want.level)
          expect(verdict.cause).toBe(want.cause)
          expect(verdict.actions).toEqual(want.actions)
          expect(verdict.stream).toEqual({ audio, video })
          if (want.level === 'warning' || want.level === 'alert' || want.level === 'lost') {
            expect(verdict.title.length).toBeGreaterThan(0)
            expect(verdict.detail.length).toBeGreaterThan(0)
          }
        })
      }
    }
  }

  it('starts without alerting during the grace period', () => {
    const verdict = evaluateHealth({
      ...input('stalled', 'stalled', 'closed'),
      graceActive: true,
    })
    expect(verdict.level).toBe('starting')
    expect(verdict.actions).toEqual([])
    expect(verdict.stream).toEqual({ audio: 'stalled', video: 'stalled' })
  })

  it('gives a lost session precedence over everything else', () => {
    const verdict = evaluateHealth({
      ...input('flowing', 'flowing', 'ok'),
      sessionLost: true,
    })
    expect(verdict.level).toBe('lost')
    expect(verdict.actions).toEqual(['re-pair'])
  })

  it('treats a wanted stream reported off as stalled', () => {
    const verdict = evaluateHealth({
      ...input('flowing', 'flowing', 'ok'),
      audio: { wanted: true, confirmed: false, flowing: true },
    })
    expect(verdict.stream.audio).toBe('stalled')
    expect(verdict.level).toBe('alert')
    expect(verdict.cause).toBe('audio')
  })

  it('never alerts when both streams are intentionally off', () => {
    for (const control of controls) {
      expect(evaluateHealth(input('off', 'off', control)).level).not.toBe('alert')
    }
  })
})
