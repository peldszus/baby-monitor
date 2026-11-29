import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import {
  createEnd,
  createHello,
  createNegotiate,
  createPing,
  createPong,
  createRestartMedia,
  createSetAudio,
  createSetScreen,
  createSetVideo,
  createStatus,
  decodeControlMessage,
  encodeControlMessage,
  type ControlMessage,
  type RestartMediaMessage,
  type SetAudioMessage,
  type SetScreenMessage,
  type SetVideoMessage,
  type StatusMessage,
} from '@/core/control'
import { WebAudioAlarm } from '@/core/alarm'
import { listVideoInputs, preferNormalCamera, type CameraDevice } from '@/core/camera'
import { evaluateHealth, type ControlHealth, type HealthVerdict } from '@/core/health'
import { HeartbeatMonitor } from '@/core/heartbeat'
import { ChildMediaController, stopStream } from '@/core/media-child'
import { MediaFlowMonitor } from '@/core/media-flow'
import {
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_VIDEO_SETTINGS,
  type AudioSettings,
  type VideoSettings,
} from '@/core/media-settings'
import type { MediaStatus } from '@/core/media-stats'
import type { NegotiationDescription } from '@/core/negotiation'
import { PeerSession, type PeerRole } from '@/core/peer'
import { enterAppFullscreen, exitAppFullscreen, ScreenWakeLock } from '@/core/power'
import {
  decodeSignal,
  encodeSignal,
  SignalChunkCollector,
  type SignalFailure,
} from '@/core/signaling-qr'
import { formatRemoteEndNotice } from '@/core/notice'
import { deriveShortCode } from '@/core/short-code'
import { transition, type SessionEvent, type SessionState } from '@/core/state'
import { showNotice } from '@/composables/useAppNotice'

function messageForFailure(reason: SignalFailure): string {
  switch (reason) {
    case 'empty':
      return 'The pairing code is empty.'
    case 'incomplete':
      return 'This pairing code is split across several QR codes. Scan all of them.'
    case 'checksum':
      return 'The pairing code is damaged. Scan it again.'
    case 'decompression':
    case 'invalid-payload':
      return 'The pairing code could not be read.'
    case 'expired':
      return 'The pairing code has expired. Create a new one.'
    default:
      return 'This pairing code is not valid.'
  }
}

interface BatteryLike {
  level: number
  charging: boolean
}

async function readBattery(): Promise<{ battery: number | null; charging: boolean | null }> {
  const getBattery = (navigator as Navigator & { getBattery?: () => Promise<BatteryLike> })
    .getBattery
  if (typeof getBattery !== 'function') return { battery: null, charging: null }
  try {
    const battery = await getBattery.call(navigator)
    return {
      battery: Math.min(100, Math.max(0, Math.round(battery.level * 100))),
      charging: battery.charging,
    }
  } catch {
    return { battery: null, charging: null }
  }
}

function detectCapabilities(): string[] {
  const caps: string[] = []
  if ('wakeLock' in navigator) caps.push('wake-lock')
  if ('BarcodeDetector' in globalThis) caps.push('barcode-detector')
  if (document.pictureInPictureEnabled) caps.push('picture-in-picture')
  if (typeof HTMLCanvasElement !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype) {
    caps.push('canvas-capture-stream')
  }
  if ('MediaStreamTrackProcessor' in globalThis) caps.push('media-stream-track-processor')
  if (typeof RTCRtpSender !== 'undefined' && 'setParameters' in RTCRtpSender.prototype) {
    caps.push('rtp-parameters')
  }
  return caps
}

export function usePeerSession(role: PeerRole) {
  const router = useRouter()
  const state = ref<SessionState>('idle')
  const error = ref<string | null>(null)
  const pairingProgress = ref<string | null>(null)
  const localStream = shallowRef<MediaStream | null>(null)
  const remoteStream = shallowRef<MediaStream | null>(null)
  const videoDevices = ref<CameraDevice[]>([])
  const selectedVideoDeviceId = ref('')
  const offerChunks = ref<string[]>([])
  const answerChunks = ref<string[]>([])
  const offerExpiresAt = ref<number | null>(null)
  const answerExpiresAt = ref<number | null>(null)
  const shortCode = ref<string | null>(null)
  const rttMs = ref<number | null>(null)
  const peerState = ref<RTCPeerConnectionState>('new')
  const channelOpen = ref(false)
  const videoSettings = ref<VideoSettings>({ ...DEFAULT_VIDEO_SETTINGS })
  const audioSettings = ref<AudioSettings>({ ...DEFAULT_AUDIO_SETTINGS })
  const volume = ref(1)
  const mediaStatus = ref<MediaStatus | null>(null)
  const batteryLevel = ref<number | null>(null)
  const charging = ref<boolean | null>(null)
  const screenDark = ref(false)
  const alarmActive = ref(false)
  const alarmMuted = ref(false)
  const reconnecting = ref(false)
  const wakeLockActive = ref(false)
  const wakeLockSupported = ref(false)
  const health = ref<HealthVerdict>(
    evaluateHealth({
      control: 'ok',
      graceActive: true,
      sessionLost: false,
      audio: { wanted: false, confirmed: false, flowing: false },
      video: { wanted: false, confirmed: false, flowing: false },
    })
  )
  const warningActive = ref(false)
  const controlStalled = ref(false)
  const audioFlowing = ref(false)
  const videoFlowing = ref(false)
  const restartPending = ref(false)

  const unlockAlarm = (): void => {
    void alarm?.unlock()
  }
  if (role === 'parent') {
    window.addEventListener('pointerdown', unlockAlarm, { once: true })
  }
  window.addEventListener('pagehide', onPageHide)

  let peer: PeerSession | null = null
  let media: ChildMediaController | null = null
  let statusTimer: ReturnType<typeof setInterval> | null = null
  let pingTimer: ReturnType<typeof setInterval> | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let healthTimer: ReturnType<typeof setInterval> | null = null
  let flowTimer: ReturnType<typeof setInterval> | null = null
  let reconnectTimer: ReturnType<typeof setInterval> | null = null
  let reconnectAttempts = 0
  let statusInFlight = false
  let flowInFlight = false
  let connectedAt: number | null = null
  let initialMediaReady = false
  let flowResumeGraceUntil = 0
  let mediaChangeGraceUntil = 0
  let restartStatuses = 0
  let restartTimer: ReturnType<typeof setTimeout> | null = null
  let restartTimedOut = false
  let batterySample: { battery: number | null; charging: boolean | null; at: number } | null = null
  const flow = new MediaFlowMonitor()
  let channel: RTCDataChannel | null = null
  let offerSdp = ''
  let answerSdp = ''
  let closedByUs = false
  let mediaStarted = false
  let mediaReady = false

  function onDeviceChange(): void {
    void refreshVideoDevices()
  }
  if (role === 'child') {
    navigator.mediaDevices?.addEventListener('devicechange', onDeviceChange)
  }

  const offerCollector = new SignalChunkCollector()
  const answerCollector = new SignalChunkCollector()
  const heartbeat = new HeartbeatMonitor()
  const alarm = role === 'parent' ? new WebAudioAlarm() : null
  const wakeLock = new ScreenWakeLock(undefined, undefined, (active) => {
    wakeLockActive.value = active
  })
  wakeLockSupported.value = wakeLock.supported

  function send(event: SessionEvent): void {
    const next = transition(state.value, event)
    if (next) state.value = next
  }

  function stopStatusLoop(): void {
    if (statusTimer) clearInterval(statusTimer)
    statusTimer = null
  }

  function stopPingLoop(): void {
    if (pingTimer) clearInterval(pingTimer)
    pingTimer = null
  }

  function stopHeartbeat(): void {
    if (heartbeatTimer) clearInterval(heartbeatTimer)
    heartbeatTimer = null
    heartbeat.stop()
  }

  function startHeartbeat(): void {
    stopHeartbeat()
    heartbeat.start()
    heartbeatTimer = setInterval(() => {
      if (role !== 'parent' || !(state.value === 'connected' || state.value === 'degraded')) return
      if (!heartbeat.isStale()) return
      if (initialMediaReady && state.value === 'connected') {
        send('degraded')
        scheduleReconnect()
      }
      refreshHealth()
    }, 1000)
  }

  function clearAlarm(): void {
    alarmActive.value = false
    alarmMuted.value = false
    alarm?.stop()
  }

  function applyHealthVerdict(verdict: HealthVerdict): void {
    health.value = verdict
    warningActive.value = verdict.level === 'warning'
    if (verdict.level === 'alert' || verdict.level === 'lost') {
      if (!alarmActive.value) {
        alarmActive.value = true
        alarmMuted.value = false
        void wakeLock.acquire()
        alarm?.start()
      }
    } else if (alarmActive.value) {
      clearAlarm()
    }
  }

  function clearRestartTimeout(): void {
    if (restartTimer) clearTimeout(restartTimer)
    restartTimer = null
    restartTimedOut = false
  }

  function refreshHealth(): void {
    if (role !== 'parent') return
    // Status messages can arrive before connectionState reaches connected.
    // Keep the verdict neutral until the session has actually started.
    if (state.value !== 'lost' && connectedAt === null) {
      controlStalled.value = false
      applyHealthVerdict(
        evaluateHealth({
          control: 'ok',
          graceActive: true,
          sessionLost: false,
          audio: { wanted: false, confirmed: false, flowing: false },
          video: { wanted: false, confirmed: false, flowing: false },
        })
      )
      return
    }
    const now = performance.now()
    const control: ControlHealth =
      state.value === 'lost' || !channel || channel.readyState !== 'open'
        ? 'closed'
        : heartbeat.isStale()
          ? 'delayed'
          : 'ok'
    controlStalled.value = control !== 'ok'
    const flowState = flow.state(now)
    audioFlowing.value = flowState.audioFlowing
    videoFlowing.value = flowState.videoFlowing
    if (!initialMediaReady) {
      const audioReady = !audioSettings.value.enabled || flowState.audioFlowing
      const videoReady = !videoSettings.value.enabled || flowState.videoFlowing
      if (audioReady && videoReady) initialMediaReady = true
    }
    const status = mediaStatus.value
    let verdict = evaluateHealth({
      control,
      graceActive:
        (connectedAt !== null && now - connectedAt < 8000) ||
        now < flowResumeGraceUntil ||
        now < mediaChangeGraceUntil,
      sessionLost:
        state.value === 'lost' || peerState.value === 'failed' || peerState.value === 'closed',
      audio: {
        wanted: audioSettings.value.enabled,
        confirmed: status?.audioEnabled ?? false,
        flowing: flowState.audioFlowing,
      },
      video: {
        wanted: videoSettings.value.enabled,
        confirmed: status?.videoEnabled ?? false,
        flowing: flowState.videoFlowing,
      },
    })
    if (verdict.level !== 'alert' && verdict.level !== 'lost') clearRestartTimeout()
    if (restartTimedOut && verdict.level === 'alert' && control === 'delayed') {
      verdict = {
        ...verdict,
        actions: verdict.actions.includes('re-pair')
          ? verdict.actions
          : [...verdict.actions, 're-pair'],
        detail: `${verdict.detail} Restart did not get through.`,
      }
    }
    applyHealthVerdict(verdict)
  }

  function stopHealthLoop(): void {
    if (healthTimer) clearInterval(healthTimer)
    healthTimer = null
  }

  function startHealthLoop(): void {
    if (role !== 'parent') return
    stopHealthLoop()
    refreshHealth()
    healthTimer = setInterval(refreshHealth, 1000)
  }

  function stopFlowLoop(): void {
    if (flowTimer) clearInterval(flowTimer)
    flowTimer = null
    flowInFlight = false
    flow.reset()
    audioFlowing.value = false
    videoFlowing.value = false
  }

  async function sampleInboundFlow(): Promise<void> {
    if (role !== 'parent' || !peer || flowInFlight) return
    flowInFlight = true
    try {
      flow.record(await peer.getInboundStats())
      const state = flow.state()
      audioFlowing.value = state.audioFlowing
      videoFlowing.value = state.videoFlowing
    } catch {
      // A closed connection can reject getStats(); the next sample stops.
    } finally {
      flowInFlight = false
    }
  }

  function startFlowLoop(): void {
    if (role !== 'parent') return
    stopFlowLoop()
    void sampleInboundFlow()
    flowTimer = setInterval(() => {
      void sampleInboundFlow()
    }, 2000)
  }

  function resetHealth(): void {
    stopHealthLoop()
    stopFlowLoop()
    connectedAt = null
    initialMediaReady = false
    flowResumeGraceUntil = 0
    mediaChangeGraceUntil = 0
    restartPending.value = false
    restartStatuses = 0
    clearRestartTimeout()
    health.value = evaluateHealth({
      control: 'ok',
      graceActive: true,
      sessionLost: false,
      audio: { wanted: false, confirmed: false, flowing: false },
      video: { wanted: false, confirmed: false, flowing: false },
    })
    warningActive.value = false
    controlStalled.value = false
  }

  function onVisibilityChange(): void {
    if (role !== 'parent' || document.visibilityState !== 'visible') return
    heartbeat.start()
    flow.reset()
    flowResumeGraceUntil = performance.now() + 2500
    void sampleInboundFlow().then(refreshHealth)
  }
  document.addEventListener('visibilitychange', onVisibilityChange)

  function silenceAlarm(): void {
    if (!alarmActive.value) return
    alarmMuted.value = true
    alarm?.stop()
  }

  function stopReconnect(): void {
    if (reconnectTimer) clearInterval(reconnectTimer)
    reconnectTimer = null
    reconnectAttempts = 0
    reconnecting.value = false
  }

  function attemptReconnect(): void {
    if (state.value !== 'degraded' && state.value !== 'connected') {
      stopReconnect()
      return
    }
    if (reconnectAttempts >= 3) {
      stopReconnect()
      return
    }
    reconnectAttempts += 1
    try {
      peer?.restartIce()
    } catch {
      // The peer may already be closed; the state handler will finish the cleanup.
    }
  }

  function scheduleReconnect(): void {
    if (reconnectTimer) return
    reconnecting.value = true
    reconnectAttempts = 0
    attemptReconnect()
    reconnectTimer = setInterval(attemptReconnect, 4000)
  }

  function startPingLoop(): void {
    stopPingLoop()
    void sendPing()
    pingTimer = setInterval(() => {
      void sendPing()
    }, 2000)
  }

  function cleanupPeer(): void {
    closedByUs = true
    stopStatusLoop()
    stopPingLoop()
    stopHeartbeat()
    stopReconnect()
    stopHealthLoop()
    stopFlowLoop()
    if (!(role === 'parent' && alarmActive.value)) void wakeLock.release()
    if (screenDark.value) {
      screenDark.value = false
      void exitAppFullscreen()
    }
    media?.stop()
    media = null
    if (peer) {
      peer.close()
      peer = null
    }
    channel = null
    channelOpen.value = false
    mediaStarted = false
    mediaReady = false
    stopStream(localStream.value)
    localStream.value = null
    remoteStream.value = null
    peerState.value = 'new'
    mediaStatus.value = null
    batteryLevel.value = null
    charging.value = null
    batterySample = null
    clearRestartTimeout()
    rttMs.value = null
    videoSettings.value = { ...DEFAULT_VIDEO_SETTINGS }
    audioSettings.value = { ...DEFAULT_AUDIO_SETTINGS }
    volume.value = 1
  }

  function clearPairing(): void {
    offerChunks.value = []
    answerChunks.value = []
    offerExpiresAt.value = null
    answerExpiresAt.value = null
    shortCode.value = null
    rttMs.value = null
    offerSdp = ''
    answerSdp = ''
    offerCollector.reset()
    answerCollector.reset()
  }

  function fail(cause: unknown, fallback: string): void {
    error.value = cause instanceof Error ? cause.message : fallback
    send('lost')
    refreshHealth()
    cleanupPeer()
  }

  function maybeConnected(): void {
    if (!mediaReady || peerState.value !== 'connected') return
    const entering = state.value === 'connecting'
    if (entering) send('connected')
    else if (state.value === 'degraded') send('recovered')
    else return
    stopReconnect()
    startHeartbeat()
    if (entering) {
      connectedAt = performance.now()
      startFlowLoop()
      startHealthLoop()
    } else {
      refreshHealth()
    }
    void wakeLock.acquire()
    void alarm?.unlock()
    pairingProgress.value = null
    void refreshShortCode()
  }

  function sendControl(message: ControlMessage): boolean {
    if (!channel || channel.readyState !== 'open') return false
    try {
      channel.send(encodeControlMessage(message))
      return true
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Could not send the command.'
      return false
    }
  }

  function waitForChannelFlush(target: RTCDataChannel): Promise<void> {
    if (target.bufferedAmount === 0) return Promise.resolve()
    return new Promise((resolve) => {
      const started = performance.now()
      const check = (): void => {
        if (
          target.readyState !== 'open' ||
          target.bufferedAmount === 0 ||
          performance.now() - started >= 250
        ) {
          resolve()
          return
        }
        setTimeout(check, 10)
      }
      setTimeout(check, 10)
    })
  }

  function sendEnd(): void {
    sendControl(createEnd())
  }

  async function endSession(): Promise<void> {
    const target = channel
    if (!target || target.readyState !== 'open') return
    if (!sendControl(createEnd())) return
    await waitForChannelFlush(target)
    // bufferedAmount only means handed to the transport; give the SCTP
    // association a brief moment before the caller closes the peer.
    await new Promise((resolve) => setTimeout(resolve, 50))
  }

  function onPageHide(): void {
    sendEnd()
  }

  function startStatusLoop(): void {
    stopStatusLoop()
    statusTimer = setInterval(() => {
      void sendStatus()
    }, 1000)
  }

  async function refreshVideoDevices(autoSwitch = false): Promise<void> {
    if (role !== 'child' || !media) return
    let devices: CameraDevice[] = []
    try {
      devices = await listVideoInputs()
    } catch {
      devices = []
    }
    videoDevices.value = devices
    const currentId = media.videoTrack?.getSettings().deviceId ?? ''
    const preferred = preferNormalCamera(devices, currentId)
    if (autoSwitch && preferred && preferred !== currentId && media.settings.video.enabled) {
      try {
        await media.setVideoDevice(preferred)
      } catch {
        // Keep the current camera; the picker is still available.
      }
    }
    const actualId = media.videoTrack?.getSettings().deviceId ?? ''
    selectedVideoDeviceId.value = actualId || selectedVideoDeviceId.value || preferred
    localStream.value = media.stream
  }

  async function switchVideoDevice(deviceId: string): Promise<void> {
    if (role !== 'child' || !media || !peer) return
    if (!deviceId || deviceId === selectedVideoDeviceId.value) return
    error.value = null
    try {
      const track = await media.setVideoDevice(deviceId)
      if (peer) await peer.replaceVideoTrack(track)
      selectedVideoDeviceId.value = media.videoTrack?.getSettings().deviceId ?? deviceId
      localStream.value = media.stream
      await sendStatus()
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Could not switch the camera.'
      if (peer) await peer.replaceVideoTrack(media.videoTrack)
      localStream.value = media.stream
      await refreshVideoDevices()
    }
  }

  async function readBatteryCached(): Promise<{
    battery: number | null
    charging: boolean | null
  }> {
    const now = performance.now()
    if (batterySample && now - batterySample.at < 30_000) return batterySample
    const next = await readBattery()
    batterySample = { ...next, at: now }
    return next
  }

  async function sendStatus(): Promise<void> {
    if (role !== 'child' || !peer || !channel || channel.readyState !== 'open') return
    if (statusInFlight) return
    statusInFlight = true
    const settings = media?.settings ?? {
      video: videoSettings.value,
      audio: audioSettings.value,
    }
    const size = media?.videoSize ?? { width: 0, height: 0 }
    try {
      const stats = await peer.getMediaStats({
        videoEnabled: settings.video.enabled,
        audioEnabled: settings.audio.enabled,
        gain: settings.audio.gain,
        noiseSuppression: settings.audio.noiseSuppression,
        autoGainControl: settings.audio.autoGainControl,
        fallbackWidth: size.width,
        fallbackHeight: size.height,
      })
      mediaStatus.value = stats
      const battery = await readBatteryCached()
      batteryLevel.value = battery.battery
      charging.value = battery.charging
      if (channel?.readyState !== 'open') return
      channel.send(
        encodeControlMessage(
          createStatus({
            battery: battery.battery,
            charging: battery.charging,
            screenDark: screenDark.value,
            ...stats,
          })
        )
      )
    } catch {
      // The connection can close while stats are being read; the next tick stops.
    } finally {
      statusInFlight = false
    }
  }

  async function applySetVideo(message: SetVideoMessage): Promise<void> {
    if (!media || !peer) return
    error.value = null
    try {
      const track = await media.setVideoEnabled(message.enabled)
      await peer.replaceVideoTrack(track)
      const settings: VideoSettings = {
        enabled: message.enabled,
        fps: message.fps,
        scaleDownBy: message.scaleDownBy,
        maxBitrate: message.maxBitrate,
      }
      await media.setVideoSettings(settings)
      await peer.applyVideoParameters(settings)
      videoSettings.value = settings
      localStream.value = media.stream
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Could not change the video.'
    } finally {
      await sendStatus()
    }
  }

  async function applySetAudio(message: SetAudioMessage): Promise<void> {
    if (!media || !peer) return
    error.value = null
    try {
      const track = await media.setAudioEnabled(message.enabled)
      await peer.replaceAudioTrack(track)
      const settings: AudioSettings = {
        enabled: message.enabled,
        gain: message.gain,
        noiseSuppression: message.noiseSuppression,
        autoGainControl: message.autoGainControl,
      }
      await media.setAudioSettings(settings)
      audioSettings.value = settings
      localStream.value = media.stream
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Could not change the audio.'
    } finally {
      await sendStatus()
    }
  }

  function updateVideoSettings(partial: Partial<VideoSettings>): void {
    if (role !== 'parent') return
    if (partial.enabled === true && !videoSettings.value.enabled) {
      mediaChangeGraceUntil = performance.now() + 6000
    }
    videoSettings.value = { ...videoSettings.value, ...partial }
    sendControl(createSetVideo(videoSettings.value))
  }

  function updateAudioSettings(partial: Partial<AudioSettings>): void {
    if (role !== 'parent') return
    if (partial.enabled === true && !audioSettings.value.enabled) {
      mediaChangeGraceUntil = performance.now() + 6000
    }
    audioSettings.value = { ...audioSettings.value, ...partial }
    sendControl(createSetAudio(audioSettings.value))
  }

  function setVolume(value: number): void {
    volume.value = Math.min(1, Math.max(0, value))
  }

  async function setScreenDark(enabled: boolean): Promise<void> {
    if (role === 'parent') {
      screenDark.value = enabled
      if (!sendControl(createSetScreen(enabled))) screenDark.value = !enabled
      return
    }
    screenDark.value = enabled
    if (enabled) {
      await enterAppFullscreen()
    } else {
      await exitAppFullscreen()
    }
    await sendStatus()
  }

  async function applySetScreen(message: SetScreenMessage): Promise<void> {
    if (role !== 'child') return
    await setScreenDark(message.dark)
  }

  async function wakeScreen(): Promise<void> {
    if (role !== 'child' || !screenDark.value) return
    await setScreenDark(false)
  }

  function restartMedia(request: { audio: boolean; video: boolean }): boolean {
    if (role !== 'parent') return false
    if (!channel || channel.readyState !== 'open') {
      error.value = 'The control channel is closed. Re-pair to restart the stream.'
      return false
    }
    if (!sendControl(createRestartMedia(request))) return false
    restartPending.value = true
    restartStatuses = 0
    clearRestartTimeout()
    restartTimer = setTimeout(() => {
      restartTimedOut = true
      refreshHealth()
    }, 15_000)
    return true
  }

  async function applyRestartMedia(message: RestartMediaMessage): Promise<void> {
    if (role !== 'child' || !media || !peer) return
    error.value = null
    if (message.video) {
      try {
        const track = await media.restartVideo()
        await peer.replaceVideoTrack(track)
        await peer.applyVideoParameters(media.settings.video)
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : 'Could not restart the video.'
      } finally {
        videoSettings.value = { ...media.settings.video }
      }
    }
    if (message.audio) {
      try {
        const track = await media.restartAudio()
        await peer.replaceAudioTrack(track)
        await media.setAudioSettings(media.settings.audio)
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : 'Could not restart the audio.'
      } finally {
        audioSettings.value = { ...media.settings.audio }
      }
    }
    localStream.value = media.stream
    await sendStatus()
  }

  function rePair(): void {
    reset()
  }

  async function handleControl(raw: unknown): Promise<void> {
    const result = decodeControlMessage(raw)
    if (!result.ok) return
    const message = result.message

    if (message.type === 'end') {
      const endedBy = role === 'child' ? 'parent' : 'child'
      showNotice(formatRemoteEndNotice(endedBy, new Date()))
      reset()
      void router.replace('/')
      return
    }
    if (message.type === 'ping') {
      if (channel?.readyState === 'open') {
        channel.send(encodeControlMessage(createPong(message.t)))
      }
      return
    }
    if (message.type === 'pong') {
      heartbeat.markSeen()
      if (state.value === 'degraded' && peerState.value === 'connected') maybeConnected()
      rttMs.value = Math.max(0, Math.round(performance.now() - message.t))
      refreshHealth()
      return
    }
    if (message.type === 'set-video') {
      if (role === 'child') await applySetVideo(message)
      return
    }
    if (message.type === 'set-audio') {
      if (role === 'child') await applySetAudio(message)
      return
    }
    if (message.type === 'set-screen') {
      if (role === 'child') await applySetScreen(message)
      return
    }
    if (message.type === 'restart-media') {
      if (role === 'child') await applyRestartMedia(message)
      return
    }
    if (message.type === 'status') {
      if (role === 'parent') {
        const status: StatusMessage = message
        mediaStatus.value = {
          fps: status.fps,
          width: status.width,
          height: status.height,
          bitrate: status.bitrate,
          audioLevel: status.audioLevel,
          gain: status.gain,
          videoEnabled: status.videoEnabled,
          audioEnabled: status.audioEnabled,
          noiseSuppression: status.noiseSuppression,
          autoGainControl: status.autoGainControl,
        }
        batteryLevel.value = status.battery
        charging.value = status.charging
        screenDark.value = status.screenDark
        if (restartPending.value) {
          restartStatuses += 1
          if (restartStatuses >= 2) restartPending.value = false
        }
        refreshHealth()
      }
      return
    }
    if (message.type === 'negotiate') {
      if (!peer) return
      try {
        await peer.handleNegotiation(message.description)
        mediaReady = true
        maybeConnected()
      } catch (cause) {
        fail(cause, 'Could not negotiate audio and video.')
      }
    }
  }

  async function onChannelReady(): Promise<void> {
    if (role === 'parent') {
      pairingProgress.value = 'Connecting media…'
      return
    }
    if (mediaStarted) return
    mediaStarted = true
    pairingProgress.value = 'Starting camera and microphone…'
    try {
      const onTrackEnded = (kind: 'audio' | 'video'): void => {
        if (!media) return
        if (kind === 'video') videoSettings.value = { ...media.settings.video }
        else audioSettings.value = { ...media.settings.audio }
        localStream.value = media.stream
        void sendStatus()
      }
      media = new ChildMediaController({}, { onTrackEnded })
      await media.start()
      if (closedByUs || !peer) {
        media.stop()
        media = null
        return
      }
      localStream.value = media.stream
      videoSettings.value = { ...media.settings.video }
      audioSettings.value = { ...media.settings.audio }
      await refreshVideoDevices(true)
      if (closedByUs || !peer || !media) return
      pairingProgress.value = 'Connecting media…'
      peer.startMedia(media.stream)
      startStatusLoop()
      void sendStatus()
    } catch (cause) {
      fail(cause, 'Could not start the camera and microphone.')
    }
  }

  function attachChannel(nextChannel: RTCDataChannel): void {
    channel = nextChannel
    channelOpen.value = nextChannel.readyState === 'open'
    let announced = false

    const announce = () => {
      if (announced || nextChannel.readyState !== 'open') return
      announced = true
      channelOpen.value = true
      try {
        nextChannel.send(encodeControlMessage(createHello(role, detectCapabilities())))
      } catch (cause) {
        fail(cause, 'Could not send the control handshake.')
        return
      }
      startPingLoop()
      void onChannelReady()
    }

    nextChannel.onopen = announce
    nextChannel.onclose = () => {
      channelOpen.value = false
      stopPingLoop()
      stopStatusLoop()
    }
    nextChannel.onmessage = (event) => {
      void handleControl(event.data)
    }

    if (nextChannel.readyState === 'open') announce()
  }

  async function refreshShortCode(): Promise<void> {
    const offer = offerSdp
    const answer = answerSdp
    if (!offer || !answer) return
    const code = await deriveShortCode(offer, answer)
    if (code && offer === offerSdp && answer === answerSdp) shortCode.value = code
  }

  function createPeer(): PeerSession {
    closedByUs = false
    mediaStarted = false
    mediaReady = false
    return new PeerSession(role, {
      onTrack: (stream) => {
        remoteStream.value = stream
      },
      onStateChange: (nextState) => {
        if (closedByUs) return
        peerState.value = nextState
        if (nextState === 'connected') {
          stopReconnect()
          maybeConnected()
        } else if (nextState === 'disconnected') {
          if (initialMediaReady) send('degraded')
          scheduleReconnect()
          refreshHealth()
        } else if (nextState === 'failed' || nextState === 'closed') {
          stopReconnect()
          error.value = 'The connection was lost. Pair again.'
          send('lost')
          refreshHealth()
          cleanupPeer()
        }
      },
      onChannel: attachChannel,
      onNegotiation: (description: NegotiationDescription) => {
        if (!channel || channel.readyState !== 'open') {
          if (closedByUs || state.value === 'idle') return
          fail(
            new Error('The control channel is not open for media negotiation.'),
            'Could not negotiate audio and video.'
          )
          return
        }
        try {
          channel.send(encodeControlMessage(createNegotiate(description)))
        } catch (cause) {
          fail(cause, 'Could not negotiate audio and video.')
        }
      },
      onNegotiationError: (cause) => {
        if (!closedByUs) fail(cause, 'Could not negotiate audio and video.')
      },
    })
  }

  async function startChild(): Promise<boolean> {
    if (state.value !== 'idle' && state.value !== 'lost') return false
    clearAlarm()
    error.value = null
    pairingProgress.value = null
    cleanupPeer()
    resetHealth()
    clearPairing()
    send('start-pairing')

    try {
      peer = createPeer()
      offerSdp = await peer.createDataOffer()
      const encoded = await encodeSignal('offer', offerSdp)
      offerChunks.value = encoded.chunks
      offerExpiresAt.value = encoded.expiresAt
      return true
    } catch (cause) {
      fail(cause, 'Could not create the pairing code.')
      return false
    }
  }

  async function acceptOffer(text: string): Promise<boolean> {
    if (state.value !== 'idle' && state.value !== 'lost') {
      error.value = 'Start over before accepting another pairing code.'
      return false
    }
    clearAlarm()
    resetHealth()
    void wakeLock.release()
    error.value = null

    const collected = offerCollector.addMany(text)
    if (collected.status === 'partial') {
      pairingProgress.value = `Scanned ${collected.received} of ${collected.total} codes`
      return false
    }
    if (collected.status === 'invalid') {
      error.value = messageForFailure(collected.reason)
      return false
    }

    const decoded = await decodeSignal(collected.text)
    if (!decoded.ok) {
      error.value = messageForFailure(decoded.reason)
      return false
    }
    if (decoded.payload.kind !== 'offer') {
      error.value = 'This is not a child pairing code.'
      return false
    }

    send('start-pairing')
    offerSdp = decoded.payload.sdp
    offerExpiresAt.value = decoded.payload.expiresAt
    answerChunks.value = []
    answerExpiresAt.value = null
    shortCode.value = null

    try {
      peer = createPeer()
      answerSdp = await peer.acceptDataOffer(offerSdp)
      const encoded = await encodeSignal('answer', answerSdp)
      answerChunks.value = encoded.chunks
      answerExpiresAt.value = encoded.expiresAt
      send('connect')
      pairingProgress.value = null
      void refreshShortCode()
      return true
    } catch (cause) {
      fail(cause, 'Could not create the answer.')
      return false
    }
  }

  async function acceptAnswer(text: string): Promise<boolean> {
    if (!peer) {
      error.value = 'Start pairing before scanning the answer.'
      return false
    }
    if (state.value !== 'pairing') {
      error.value = 'This device is not waiting for an answer.'
      return false
    }
    error.value = null

    const collected = answerCollector.addMany(text)
    if (collected.status === 'partial') {
      pairingProgress.value = `Scanned ${collected.received} of ${collected.total} codes`
      return false
    }
    if (collected.status === 'invalid') {
      error.value = messageForFailure(collected.reason)
      return false
    }

    const decoded = await decodeSignal(collected.text)
    if (!decoded.ok) {
      error.value = messageForFailure(decoded.reason)
      return false
    }
    if (decoded.payload.kind !== 'answer') {
      error.value = 'This is not a parent answer code.'
      return false
    }

    try {
      answerSdp = decoded.payload.sdp
      await peer.acceptDataAnswer(answerSdp)
      send('connect')
      pairingProgress.value = 'Connecting media…'
      void refreshShortCode()
      return true
    } catch (cause) {
      fail(cause, 'Could not complete the connection.')
      return false
    }
  }

  function sendPing(): boolean {
    if (!channel || channel.readyState !== 'open') return false
    channel.send(encodeControlMessage(createPing(performance.now())))
    return true
  }

  function reset(): void {
    clearAlarm()
    cleanupPeer()
    resetHealth()
    send('reset')
    if (state.value !== 'idle') state.value = 'idle'
    error.value = null
    pairingProgress.value = null
    clearPairing()
  }

  onBeforeUnmount(() => {
    sendEnd()
    window.removeEventListener('pagehide', onPageHide)
    window.removeEventListener('visibilitychange', onVisibilityChange)
    if (role === 'parent') {
      window.removeEventListener('pointerdown', unlockAlarm)
    } else {
      navigator.mediaDevices?.removeEventListener('devicechange', onDeviceChange)
    }
    cleanupPeer()
    clearAlarm()
    void wakeLock.dispose()
    void alarm?.dispose()
  })

  return {
    state,
    error,
    pairingProgress,
    localStream,
    remoteStream,
    videoDevices,
    selectedVideoDeviceId,
    offerChunks,
    answerChunks,
    offerExpiresAt,
    answerExpiresAt,
    shortCode,
    rttMs,
    peerState,
    channelOpen,
    videoSettings,
    audioSettings,
    volume,
    mediaStatus,
    batteryLevel,
    charging,
    screenDark,
    alarmActive,
    alarmMuted,
    reconnecting,
    wakeLockActive,
    wakeLockSupported,
    health,
    warningActive,
    controlStalled,
    audioFlowing,
    videoFlowing,
    restartPending,
    startChild,
    acceptOffer,
    acceptAnswer,
    switchVideoDevice,
    updateVideoSettings,
    updateAudioSettings,
    setVolume,
    setScreenDark,
    wakeScreen,
    restartMedia,
    rePair,
    silenceAlarm,
    endSession,
    reset,
  }
}
