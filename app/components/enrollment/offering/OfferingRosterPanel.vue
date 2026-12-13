<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue'
import { api } from '@/lib/api'
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import type { Offering, OfferingStudent, RosterEntry } from './utils'
import { asRecord, apiErrorMessage, readList } from './api'
import { courseLabel, formatMeetings } from './utils'

const props = defineProps<{
  open: boolean
  offering: Offering | null
}>()

const emit = defineEmits<{
  close: []
}>()

const dialog = ref<HTMLDialogElement | null>(null)
const loading = ref(false)
const error = ref('')
const rows = ref<RosterEntry[]>([])
const counts = ref<{ enrolled: number, waitlisted: number, capacity: number | null } | null>(null)
const titleId = `roster-${useId()}`

const heading = computed(() => props.offering ? courseLabel(props.offering.course) : 'Class roster')

async function show() {
  await nextTick()
  if (dialog.value && !dialog.value.open) dialog.value.showModal()
}

async function load() {
  const offering = props.offering
  if (!offering) {
    rows.value = []
    return
  }
  loading.value = true
  error.value = ''
  rows.value = []
  counts.value = null
  try {
    const payload = await api.get<unknown>(`/enrollment/offerings/${offering.id}/roster`)
    const body = asRecord(payload)
    const nested = asRecord(body.roster)
    const source = Object.keys(nested).length > 0 ? nested : body
    const rawCounts = asRecord(source.counts ?? body.counts)
    counts.value = {
      enrolled: typeof rawCounts.enrolled === 'number' ? rawCounts.enrolled : 0,
      waitlisted: typeof rawCounts.waitlisted === 'number' ? rawCounts.waitlisted : 0,
      capacity: typeof rawCounts.capacity === 'number' ? rawCounts.capacity : null
    }
    const combined: RosterEntry[] = []

    if (Array.isArray(source.enrolled)) {
      for (const entry of source.enrolled) {
        combined.push({ ...(asRecord(entry) as unknown as RosterEntry), lineStatus: 'enrolled' })
      }
    }
    if (Array.isArray(source.waitlisted)) {
      for (const entry of source.waitlisted) {
        combined.push({ ...(asRecord(entry) as unknown as RosterEntry), lineStatus: 'waitlisted' })
      }
    }
    rows.value = combined.length > 0
      ? combined
      : readList<RosterEntry>(source, 'roster', 'students').rows
  } catch (err: unknown) {
    error.value = apiErrorMessage(err, 'load the class roster')
    rows.value = []
  } finally {
    loading.value = false
  }
}

watch(() => props.open, (open) => {
  if (open) {
    void show()
    void load()
  } else if (dialog.value?.open) {
    dialog.value.close()
  }
})

onMounted(() => {
  if (props.open) {
    void show()
    void load()
  }
})

function studentOf(entry: RosterEntry): OfferingStudent | null {
  return entry.student ?? entry.user ?? null
}

function studentName(entry: RosterEntry): string {
  return entry.name ?? studentOf(entry)?.name ?? 'Unknown student'
}

function studentId(entry: RosterEntry): string {
  return entry.studentId ?? studentOf(entry)?.id ?? ''
}

function studentNo(entry: RosterEntry): string {
  return entry.studentNo
    ?? studentOf(entry)?.studentProfile?.studentNo
    ?? studentOf(entry)?.studentNo
    ?? ''
}

function yearLevel(entry: RosterEntry): string {
  const year = entry.yearLevel ?? studentOf(entry)?.studentProfile?.yearLevel
  return year ? `Year ${year}` : '—'
}

function sectionName(entry: RosterEntry): string {
  return entry.section ?? studentOf(entry)?.studentProfile?.section?.name ?? '—'
}

function lineStatus(entry: RosterEntry): string {
  return entry.lineStatus ?? entry.status ?? 'enrolled'
}

function lineStatusVariant(status: string): 'default' | 'success' | 'warning' | 'danger' {
  if (status === 'enrolled') return 'success'
  if (status === 'waitlisted') return 'warning'
  if (status === 'dropped') return 'danger'
  return 'default'
}

function close() {
  emit('close')
}
</script>

<template>
  <dialog
    ref="dialog"
    class="w-full max-w-3xl rounded-2xl border border-line bg-white p-0 text-ink shadow-xl backdrop:bg-black/50"
    :aria-labelledby="titleId"
    :aria-busy="loading"
    @cancel.prevent="close"
    @click.self="close"
  >
    <div class="max-h-screen space-y-4 overflow-y-auto p-5">
      <div class="flex items-start justify-between gap-3">
        <div>
          <h2 :id="titleId" class="text-xl font-bold font-serif text-navy">
            {{ heading }}
          </h2>
          <p class="text-sm text-slate">
            <span v-if="offering?.section">{{ offering.section.name }} · </span>
            {{ formatMeetings(offering?.meetings) }}
          </p>
          <p v-if="counts" class="mt-1 text-xs text-slate">
            {{ counts.enrolled }} enrolled · {{ counts.waitlisted }} waitlisted
            <span v-if="counts.capacity !== null"> · {{ counts.capacity }} seat{{ counts.capacity === 1 ? '' : 's' }}</span>
          </p>
        </div>
        <button
          type="button"
          class="rounded-lg p-2 text-slate hover:bg-paper hover:text-navy"
          aria-label="Close roster"
          @click="close"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>

      <div v-if="loading" class="rounded-lg border border-line bg-paper px-4 py-6 text-center text-sm text-slate" role="status">
        Loading the roster…
      </div>

      <div v-else-if="error" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
        <p>{{ error }}</p>
        <Button
          variant="outline"
          size="sm"
          class="mt-2"
          @click="load"
        >
          Try again
        </Button>
      </div>

      <div v-else-if="rows.length === 0" class="rounded-lg border border-dashed border-line bg-paper px-4 py-6 text-center text-sm text-slate">
        No students are enrolled or waitlisted in this class yet.
      </div>

      <div
        v-else
        class="overflow-x-auto rounded-xl border border-line"
        tabindex="0"
        role="region"
        aria-label="Class roster"
      >
        <table class="w-full text-sm">
          <caption class="sr-only">
            Students enrolled or waitlisted in this offering
          </caption>
          <thead class="bg-paper">
            <tr>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Student
              </th>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Student no.
              </th>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Year
              </th>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Section
              </th>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Status
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(entry, index) in rows" :key="entry.lineId ?? entry.id ?? studentId(entry) ?? index" class="border-t border-line align-top">
              <td class="px-3 py-2">
                <NuxtLink
                  v-if="studentId(entry)"
                  :to="`/manage/enrollment/students/${studentId(entry)}`"
                  class="font-medium text-navy hover:underline"
                >
                  {{ studentName(entry) }}
                </NuxtLink>
                <span v-else class="text-slate">{{ studentName(entry) }}</span>
              </td>
              <td class="px-3 py-2 font-mono text-xs text-slate">
                {{ studentNo(entry) || '—' }}
              </td>
              <td class="px-3 py-2 text-slate">
                {{ yearLevel(entry) }}
              </td>
              <td class="px-3 py-2 text-slate">
                {{ sectionName(entry) }}
              </td>
              <td class="px-3 py-2">
                <Badge :variant="lineStatusVariant(lineStatus(entry))">
                  {{ lineStatus(entry) }}
                </Badge>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </dialog>
</template>
