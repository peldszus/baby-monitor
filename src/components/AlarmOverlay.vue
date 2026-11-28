<script setup lang="ts">
import { computed } from 'vue'
import { mdiAlertOctagonOutline } from '@mdi/js'
import type { HealthAction } from '@/core/health'

const props = withDefaults(
  defineProps<{
    active: boolean
    muted: boolean
    reconnecting: boolean
    title?: string
    detail?: string
    actions?: HealthAction[]
    restartPending?: boolean
  }>(),
  {
    title: 'Connection lost',
    detail: 'The connection did not recover. Pair again.',
    actions: () => [],
  }
)

defineEmits<{
  silence: []
  stop: []
  'restart-audio': []
  'restart-video': []
  're-pair': []
}>()

const restartAudio = computed(() => props.actions.includes('restart-audio'))
const restartVideo = computed(() => props.actions.includes('restart-video'))
const repair = computed(() => props.actions.includes('re-pair'))
</script>

<template>
  <Teleport to="body">
    <div
      v-if="active"
      class="alarm-overlay"
      role="alertdialog"
      aria-modal="true"
      aria-live="assertive"
      data-testid="alarm-overlay"
    >
      <v-icon :icon="mdiAlertOctagonOutline" size="64" color="white" />
      <h1>{{ title }}</h1>
      <p>{{ detail }}</p>
      <p v-if="reconnecting" class="alarm-detail">Trying to reconnect…</p>
      <p v-if="muted" class="alarm-detail" data-testid="alarm-muted">Alarm sound is silenced.</p>
      <div class="alarm-actions">
        <v-btn
          v-if="restartVideo"
          color="white"
          variant="flat"
          :disabled="restartPending"
          data-testid="alarm-restart-video"
          @click="$emit('restart-video')"
        >
          Restart video
        </v-btn>
        <v-btn
          v-if="restartAudio"
          color="white"
          variant="flat"
          :disabled="restartPending"
          data-testid="alarm-restart-audio"
          @click="$emit('restart-audio')"
        >
          Restart audio
        </v-btn>
        <v-btn
          v-if="repair"
          color="white"
          variant="flat"
          data-testid="alarm-repair"
          @click="$emit('re-pair')"
        >
          Re-pair
        </v-btn>
        <v-btn
          v-if="!muted"
          color="white"
          variant="outlined"
          data-testid="alarm-silence"
          @click="$emit('silence')"
        >
          Silence alarm
        </v-btn>
        <v-btn color="white" variant="outlined" data-testid="alarm-stop" @click="$emit('stop')">
          Stop monitoring
        </v-btn>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.alarm-overlay {
  position: fixed;
  inset: 0;
  z-index: 4000;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 24px calc(24px + env(safe-area-inset-right)) calc(24px + env(safe-area-inset-bottom))
    calc(24px + env(safe-area-inset-left));
  background: #b3261e;
  color: #fff;
  text-align: center;
}

.alarm-overlay h1 {
  margin: 0;
  font-size: 1.75rem;
}

.alarm-overlay p {
  max-width: 32rem;
  margin: 0;
  font-size: 1.05rem;
}

.alarm-detail {
  opacity: 0.85;
}

.alarm-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 12px;
  margin-top: 8px;
}
</style>
