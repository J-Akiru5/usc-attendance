<script setup lang="ts">
import { nextTick, ref, useId, watch } from 'vue'
import Button from '@/components/ui/Button.vue'
import Label from '@/components/ui/Label.vue'

const props = withDefaults(defineProps<{
  open: boolean
  title: string
  description?: string
  label?: string
  placeholder?: string
  confirmLabel?: string
  busy?: boolean
  error?: string
  tone?: 'gold' | 'destructive'
}>(), {
  description: '',
  label: 'Reason',
  placeholder: 'Explain why this change is needed',
  confirmLabel: 'Confirm',
  busy: false,
  error: '',
  tone: 'destructive'
})

const emit = defineEmits<{
  close: []
  confirm: [reason: string]
}>()

const dialog = ref<HTMLDialogElement | null>(null)
const textarea = ref<HTMLTextAreaElement | null>(null)
const reason = ref('')
const fieldError = ref('')
const uid = useId()
const titleId = `${uid}-title`
const descriptionId = `${uid}-description`
const fieldId = `${uid}-reason`
const fieldErrorId = `${uid}-reason-error`

async function show() {
  await nextTick()
  if (dialog.value && !dialog.value.open) dialog.value.showModal()
  textarea.value?.focus()
}

watch(() => props.open, (open) => {
  if (open) {
    reason.value = ''
    fieldError.value = ''
    void show()
  } else if (dialog.value?.open) {
    dialog.value.close()
  }
})

function close() {
  if (props.busy) return
  emit('close')
}

function confirm() {
  const value = reason.value.trim()
  if (value.length < 3) {
    fieldError.value = 'Give a short reason of at least 3 characters.'
    textarea.value?.focus()
    return
  }
  fieldError.value = ''
  emit('confirm', value)
}
</script>

<template>
  <dialog
    ref="dialog"
    class="w-full max-w-md rounded-2xl border border-line bg-white p-0 text-ink shadow-xl backdrop:bg-black/50"
    :aria-labelledby="titleId"
    :aria-describedby="descriptionId"
    @cancel.prevent="close"
    @click.self="close"
  >
    <form class="space-y-4 p-5" novalidate @submit.prevent="confirm">
      <div>
        <h2 :id="titleId" class="text-lg font-bold font-serif text-navy">
          {{ title }}
        </h2>
        <p :id="descriptionId" class="mt-1 text-sm text-slate">
          {{ description }}
        </p>
      </div>

      <div v-if="error" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
        {{ error }}
      </div>

      <div class="space-y-1">
        <Label :for="fieldId">{{ label }}</Label>
        <textarea
          :id="fieldId"
          ref="textarea"
          v-model="reason"
          rows="3"
          maxlength="500"
          :placeholder="placeholder"
          class="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
          :disabled="busy"
          :aria-invalid="!!fieldError"
          :aria-describedby="fieldError ? fieldErrorId : descriptionId"
        />
        <p v-if="fieldError" :id="fieldErrorId" class="text-xs text-danger">
          {{ fieldError }}
        </p>
        <p v-else class="text-xs text-slate">
          This reason is recorded in the audit log.
        </p>
      </div>

      <div class="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          :disabled="busy"
          @click="close"
        >
          Cancel
        </Button>
        <Button type="submit" :variant="tone" :disabled="busy">
          {{ busy ? 'Saving…' : confirmLabel }}
        </Button>
      </div>
    </form>
  </dialog>
</template>
