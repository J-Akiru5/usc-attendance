<script setup lang="ts">
import EnrollmentDialog from './EnrollmentDialog.vue'
import EnrollmentAlert from './EnrollmentAlert.vue'
import Button from '@/components/ui/Button.vue'

interface Props {
  title: string
  message: string
  confirmLabel?: string
  destructive?: boolean
  busy?: boolean
  error?: string
}

const props = withDefaults(defineProps<Props>(), {
  confirmLabel: 'Confirm',
  destructive: false,
  busy: false,
  error: ''
})

const emit = defineEmits<{
  confirm: []
  close: []
}>()
</script>

<template>
  <EnrollmentDialog
    :title="props.title"
    :busy="props.busy"
    size="sm"
    @close="emit('close')"
  >
    <p class="text-sm text-slate">
      {{ props.message }}
    </p>
    <EnrollmentAlert v-if="props.error" variant="error" class="mt-3">
      {{ props.error }}
    </EnrollmentAlert>

    <template #footer>
      <Button
        variant="outline"
        :disabled="props.busy"
        data-autofocus
        @click="emit('close')"
      >
        Cancel
      </Button>
      <Button
        :variant="props.destructive ? 'destructive' : 'default'"
        :disabled="props.busy"
        :aria-busy="props.busy"
        @click="emit('confirm')"
      >
        {{ props.busy ? 'Working…' : props.confirmLabel }}
      </Button>
    </template>
  </EnrollmentDialog>
</template>
