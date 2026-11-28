export type ControlHealth = 'ok' | 'delayed' | 'closed'
export type StreamHealth = 'flowing' | 'stalled' | 'off'
export type HealthLevel = 'starting' | 'ok' | 'warning' | 'alert' | 'lost'
export type HealthCause = 'control' | 'audio' | 'video' | 'audio-video' | null
export type HealthAction = 'restart-audio' | 'restart-video' | 're-pair'

export interface HealthInput {
  control: ControlHealth
  graceActive: boolean
  sessionLost: boolean
  audio: { wanted: boolean; confirmed: boolean; flowing: boolean }
  video: { wanted: boolean; confirmed: boolean; flowing: boolean }
}

export interface HealthVerdict {
  level: HealthLevel
  cause: HealthCause
  actions: HealthAction[]
  stream: { audio: StreamHealth; video: StreamHealth }
  title: string
  detail: string
}

function resolveStream(stream: {
  wanted: boolean
  confirmed: boolean
  flowing: boolean
}): StreamHealth {
  if (!stream.wanted) return 'off'
  if (!stream.confirmed) return 'stalled'
  return stream.flowing ? 'flowing' : 'stalled'
}

function arrivingPhrase(audio: StreamHealth, video: StreamHealth): string {
  const audioActive = audio === 'flowing'
  const videoActive = video === 'flowing'
  if (audioActive && videoActive) return 'Audio and video are still arriving.'
  if (audioActive) return 'Audio is still arriving.'
  if (videoActive) return 'Video is still arriving.'
  return ''
}

function controlNote(control: ControlHealth): string {
  if (control === 'delayed') return 'The control channel is slow.'
  if (control === 'closed') return 'The control channel is closed.'
  return ''
}

function alertDetail(
  cause: 'audio' | 'video' | 'audio-video',
  audio: StreamHealth,
  video: StreamHealth,
  control: ControlHealth
): string {
  let text: string
  if (cause === 'video') {
    text =
      audio === 'flowing'
        ? 'No video from the child. Audio is still running.'
        : 'No video from the child.'
  } else if (cause === 'audio') {
    text =
      video === 'flowing'
        ? 'No audio from the child. Video is still running.'
        : 'No audio from the child.'
  } else {
    text = 'No audio and no video from the child.'
  }
  const note = controlNote(control)
  return note ? `${text} ${note}` : text
}

function alertTitle(cause: 'audio' | 'video' | 'audio-video'): string {
  if (cause === 'video') return 'No video'
  if (cause === 'audio') return 'No audio'
  return 'No audio or video'
}

export function evaluateHealth(input: HealthInput): HealthVerdict {
  const audio = resolveStream(input.audio)
  const video = resolveStream(input.video)
  const stream = { audio, video }

  if (input.sessionLost) {
    return {
      level: 'lost',
      cause: null,
      actions: ['re-pair'],
      stream,
      title: 'Connection lost',
      detail: 'The connection to the child was lost. Re-pair to continue.',
    }
  }

  if (input.graceActive) {
    return {
      level: 'starting',
      cause: null,
      actions: [],
      stream,
      title: 'Starting',
      detail: 'Waiting for audio and video.',
    }
  }

  const bothStalled = audio === 'stalled' && video === 'stalled'
  if (bothStalled && input.control !== 'ok') {
    return {
      level: 'lost',
      cause: null,
      actions: ['re-pair'],
      stream,
      title: 'Connection lost',
      detail: `No audio and no video from the child. ${controlNote(input.control)}`,
    }
  }

  if (input.control !== 'ok') {
    const audible = arrivingPhrase(audio, video)
    const title = input.control === 'delayed' ? 'Connection unstable' : 'Control channel closed'
    const detail =
      input.control === 'delayed'
        ? audible || 'The control channel is slow.'
        : `${audible ? `${audible} ` : ''}Re-pair to change settings.`
    return {
      level: 'warning',
      cause: 'control',
      actions: input.control === 'closed' ? ['re-pair'] : [],
      stream,
      title,
      detail,
    }
  }

  if (audio === 'stalled' || video === 'stalled') {
    const cause: 'audio' | 'video' | 'audio-video' =
      audio === 'stalled' && video === 'stalled'
        ? 'audio-video'
        : audio === 'stalled'
          ? 'audio'
          : 'video'
    return {
      level: 'alert',
      cause,
      actions:
        cause === 'audio'
          ? ['restart-audio']
          : cause === 'video'
            ? ['restart-video']
            : ['restart-audio', 'restart-video'],
      stream,
      title: alertTitle(cause),
      detail: alertDetail(cause, audio, video, input.control),
    }
  }

  let title = 'Connected'
  if (audio === 'off' && video === 'off') title = 'Audio and video off'
  else if (audio === 'off') title = 'Video only'
  else if (video === 'off') title = 'Audio only'

  return {
    level: 'ok',
    cause: null,
    actions: [],
    stream,
    title,
    detail: '',
  }
}
