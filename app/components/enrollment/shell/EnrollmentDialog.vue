<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { cn } from '@/lib/utils'

interface Props {
  title: string
  description?: string
  busy?: boolean
  size?: 'sm' | 'md' | 'lg'
}

const props = withDefaults(defineProps<Props>(), {
  description: '',
  busy: false,
  size: 'md'
})

const emit = defineEmits<{
  close: []
}>()

const uid = useId()
const titleId = `enrollment-dialog-title-${uid}`
const descriptionId = `enrollment-dialog-description-${uid}`
const panel = ref<HTMLElement | null>(null)
let previousFocus: HTMLElement | null = null
let previousOverflow = ''

const focusableSelector = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ')

const sizes = {
  sm: 'max-w-sm',
  md: 'max-w-lg',
  lg: 'max-w-2xl'
}

function visibleFocusable(): HTMLElement[] {
  if (!panel.value) return []
  return Array.from(panel.value.querySelectorAll<HTMLElement>(focusableSelector))
    .filter(element => element.getClientRects().length > 0)
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    if (props.busy) return
    event.stopPropagation()
    emit('close')
    return
  }
  if (event.key !== 'Tab') return

  const elements = visibleFocusable()
  if (elements.length === 0) {
    event.preventDefault()
    panel.value?.focus()
    return
  }

  const first = elements[0]
  const last = elements[elements.length - 1]
  if (!first || !last) return

  if (document.activeElement === panel.value || !panel.value?.contains(document.activeElement)) {
    event.preventDefault()
    ;(event.shiftKey ? last : first).focus()
    return
  }

  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

function requestClose() {
  if (props.busy) return
  emit('close')
}

onMounted(async () => {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  previousOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'

  await nextTick()
  const preferred = panel.value?.querySelector<HTMLElement>('[data-autofocus]')
    ?? panel.value?.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), textarea:not([disabled])')
    ?? visibleFocusable()[0]
    ?? panel.value
  preferred?.focus()
})

onBeforeUnmount(() => {
  document.body.style.overflow = previousOverflow
  if (previousFocus?.isConnected) previousFocus.focus()
})
</script>

<template>
  <Teleport to="body">
    <div
      class="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-navy-deep/60 p-3 sm:items-center sm:p-6"
      @click.self="requestClose"
      @keydown="onKeydown"
    >
      <div
        ref="panel"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="titleId"
        :aria-describedby="description ? descriptionId : undefined"
        :aria-busy="busy"
        tabindex="-1"
        :class="cn('relative my-4 w-full rounded-2xl bg-white shadow-xl sm:my-0', sizes[size])"
      >
        <div class="flex items-start justify-between gap-3 border-b border-line p-4 sm:p-5">
          <div class="min-w-0">
            <h2 :id="titleId" class="text-lg font-bold font-serif text-navy">
              {{ title }}
            </h2>
            <p v-if="description" :id="descriptionId" class="mt-1 text-sm text-slate">
              {{ description }}
            </p>
          </div>
          <button
            type="button"
            class="-mr-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate transition-colors hover:bg-paper hover:text-navy focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy disabled:cursor-not-allowed disabled:opacity-50"
            :disabled="busy"
            aria-label="Close dialog"
            @click="requestClose"
          >
            <span aria-hidden="true" class="text-xl leading-none">×</span>
          </button>
        </div>

        <div class="max-h-[calc(100vh-12rem)] overflow-y-auto p-4 sm:p-5">
          <slot />
        </div>

        <div v-if="$slots.footer" class="flex flex-wrap justify-end gap-2 border-t border-line p-4 sm:p-5">
          <slot name="footer" />
        </div>
      </div>
    </div>
  </Teleport>
</template>
