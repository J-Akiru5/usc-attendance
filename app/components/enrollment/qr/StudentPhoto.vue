<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
import { getSupabaseClient } from '@/lib/api'

/**
 * One private student photo, loaded through the authenticated stream route.
 *
 * A plain `<img src>` would only work while the Supabase cookie session is
 * present; the scanner and the manager screens also run with a bearer token in
 * some flows, so the bytes are fetched with the same Authorization header as
 * every other API call and shown through a short-lived object URL. There is no
 * public photo URL on either side.
 */
const props = withDefaults(defineProps<{
  studentId: string
  /** Approved photos for rosters; pending/rejected for the review queue. */
  status?: 'approved' | 'pending' | 'rejected'
  alt: string
  imgClass?: string
}>(), {
  status: 'approved',
  imgClass: 'h-full w-full object-cover'
})

const emit = defineEmits<{ loaded: [found: boolean] }>()

const state = ref<'loading' | 'ready' | 'missing' | 'error'>('loading')
const url = ref('')
let objectUrl: string | null = null
let generation = 0

function cleanup() {
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl)
    objectUrl = null
  }
}

async function load() {
  // The API call is client-only; SSR keeps the loading placeholder so the
  // hydrated markup matches, then the browser fetches the private bytes.
  if (typeof window === 'undefined') return

  const current = ++generation
  cleanup()
  url.value = ''
  state.value = 'loading'

  if (!props.studentId) {
    state.value = 'missing'
    emit('loaded', false)
    return
  }

  try {
    const client = getSupabaseClient()
    const session = client ? (await client.auth.getSession()).data.session : null
    const response = await fetch(
      `/api/enrollment/students/${encodeURIComponent(props.studentId)}/photo?status=${props.status}`,
      {
        headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
        cache: 'no-store'
      }
    )
    if (current !== generation) return
    if (!response.ok) {
      state.value = response.status === 404 ? 'missing' : 'error'
      emit('loaded', false)
      return
    }
    const blob = await response.blob()
    if (current !== generation) return
    objectUrl = URL.createObjectURL(blob)
    url.value = objectUrl
    state.value = 'ready'
    emit('loaded', true)
  } catch {
    if (current === generation) {
      state.value = 'error'
      emit('loaded', false)
    }
  }
}

watch(() => [props.studentId, props.status], load, { immediate: true })

onUnmounted(() => {
  generation += 1
  cleanup()
})
</script>

<template>
  <img
    v-if="state === 'ready'"
    :src="url"
    :alt="alt"
    :class="imgClass"
  >
  <div
    v-else-if="state === 'missing'"
    class="flex h-full w-full items-center justify-center bg-paper px-1 text-center text-[10px] font-semibold uppercase tracking-wide text-slate"
  >
    No photo
  </div>
  <div
    v-else-if="state === 'error'"
    class="flex h-full w-full items-center justify-center bg-paper px-1 text-center text-[10px] font-semibold uppercase tracking-wide text-danger"
  >
    Photo unavailable
  </div>
  <div
    v-else
    class="flex h-full w-full animate-pulse items-center justify-center bg-paper text-xs text-slate"
  >
    Loading…
  </div>
</template>
