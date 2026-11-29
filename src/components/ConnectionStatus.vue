<script setup lang="ts">
import { computed } from 'vue'
import type { SessionState } from '@/core/state'

const props = defineProps<{
  state: SessionState
  peerState: string
  rttMs: number | null
  reconnecting?: boolean
  wakeLockActive?: boolean
  wakeLockSupported?: boolean
  videoMissing?: boolean
  audioMissing?: boolean
  controlStalled?: boolean
  starting?: boolean
}>()

const labels: Record<SessionState, string> = {
  idle: 'Idle',
  pairing: 'Waiting for pairing',
  connecting: 'Connecting',
  connected: 'Connected',
  degraded: 'Connection unstable',
  lost: 'Connection lost',
}

const colors: Record<SessionState, string> = {
  idle: 'on-surface-muted',
  pairing: 'info',
  connecting: 'info',
  connected: 'success',
  degraded: 'warning',
  lost: 'error',
}

const displayState = computed<SessionState>(() =>
  props.starting && props.state === 'degraded' ? 'connecting' : props.state
)
const label = computed(() => labels[displayState.value])
const color = computed(() => colors[displayState.value])
const peerLabel = computed(() =>
  props.starting && props.peerState !== 'connected' ? 'connecting' : props.peerState
)
</script>

<template>
  <div class="status-row">
    <v-chip :color="color" variant="tonal" data-testid="connection-state">{{ label }}</v-chip>
    <v-chip v-if="videoMissing" size="small" color="error" variant="tonal" data-testid="video-lost">
      No video
    </v-chip>
    <v-chip v-if="audioMissing" size="small" color="error" variant="tonal" data-testid="audio-lost">
      No audio
    </v-chip>
    <v-chip
      v-if="controlStalled && !starting"
      size="small"
      color="warning"
      variant="tonal"
      data-testid="control-stalled"
    >
      Control channel unresponsive
    </v-chip>
    <span class="peer-state">WebRTC: {{ peerLabel }}</span>
    <v-chip v-if="rttMs !== null" size="small" variant="text" data-testid="rtt">
      {{ rttMs }} ms
    </v-chip>
    <v-chip
      v-if="reconnecting && !starting"
      size="small"
      color="warning"
      variant="tonal"
      data-testid="reconnecting"
    >
      Reconnecting…
    </v-chip>
    <v-chip v-if="wakeLockActive" size="small" variant="text" data-testid="wake-lock">
      Screen awake
    </v-chip>
    <v-chip
      v-else-if="wakeLockSupported === false"
      size="small"
      variant="text"
      data-testid="wake-lock-unavailable"
    >
      Wake lock unavailable
    </v-chip>
    <v-chip
      v-else-if="wakeLockSupported"
      size="small"
      variant="text"
      data-testid="wake-lock-inactive"
    >
      Wake lock inactive
    </v-chip>
  </div>
</template>

<style scoped>
.status-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.peer-state {
  font-size: 0.875rem;
  color: rgb(var(--v-theme-on-surface-muted));
}
</style>
