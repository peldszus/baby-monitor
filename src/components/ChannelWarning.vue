<script setup lang="ts">
defineProps<{
  title: string
  detail: string
  actionLabel?: string
}>()

defineEmits<{
  action: []
}>()
</script>

<template>
  <div class="channel-warning" role="status" data-testid="channel-warning">
    <div class="warning-copy">
      <strong>{{ title }}</strong>
      <span>{{ detail }}</span>
    </div>
    <v-btn
      v-if="actionLabel"
      variant="text"
      size="small"
      data-testid="channel-warning-action"
      @click="$emit('action')"
    >
      {{ actionLabel }}
    </v-btn>
  </div>
</template>

<style scoped>
.channel-warning {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 12px;
  background: rgb(var(--v-theme-warning-container));
  color: rgb(var(--v-theme-on-warning-container));
}

.warning-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 0.875rem;
}

.warning-copy strong {
  font-size: 0.95rem;
}
</style>
