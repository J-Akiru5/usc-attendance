<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue'
import { api } from '@/lib/api'
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import Label from '@/components/ui/Label.vue'
import ReasonDialog from './ReasonDialog.vue'
import type { EnrollmentLine, EnrollmentOffering } from './utils'
import type { Meeting } from '../offering/utils'
import {
  capacityLabel,
  formatMeetings,
  meetingsOverlap,
  offeringStatusLabel,
  offeringStatusVariant
} from '../offering/utils'
import { apiErrorMessage, asRecord, readList } from '../offering/api'

const props = withDefaults(defineProps<{
  enrollmentId: string
  semesterId: string
  existingLines?: EnrollmentLine[]
  disabled?: boolean
  canOverride?: boolean
}>(), {
  existingLines: () => [],
  disabled: false,
  canOverride: false
})

const emit = defineEmits<{
  added: [message: string]
}>()

const uid = useId()
const offerings = ref<EnrollmentOffering[]>([])
const loading = ref(true)
const loadError = ref('')
const search = ref('')
const selectedId = ref('')

const adding = ref(false)
const addError = ref('')
const preflightIssues = ref<LineIssue[]>([])
const overrideOpen = ref(false)
const overrideError = ref('')
let loadRequest = 0

interface LineIssue {
  code: string
  message: string
  overrideable: boolean
}

function toIssue(value: unknown): LineIssue | null {
  const row = asRecord(value)
  if (typeof row.message !== 'string') return null
  return {
    code: typeof row.code === 'string' ? row.code : '',
    message: row.message,
    overrideable: row.overrideable === true
  }
}

const selected = computed(() => offerings.value.find(offering => offering.id === selectedId.value) ?? null)

const existingOfferingIds = computed(() => new Set(
  props.existingLines
    .map(line => line.offering?.id)
    .filter((id): id is string => !!id)
))

const filtered = computed(() => {
  const needle = search.value.trim().toLowerCase()
  const rows = offerings.value.filter(offering => !offering.archived && offering.status !== 'cancelled')
  if (!needle) return rows
  return rows.filter(offering =>
    [offering.course?.code, offering.course?.title, offering.section?.name, offering.instructorName]
      .some(value => (value ?? '').toLowerCase().includes(needle))
  )
})

const selectedAlreadyAdded = computed(() => !!selected.value && existingOfferingIds.value.has(selected.value.id))

const selectedFull = computed(() => {
  const offering = selected.value
  if (!offering || typeof offering.capacity !== 'number' || typeof offering.enrolledCount !== 'number') return false
  return offering.enrolledCount >= offering.capacity
})

const selectedConflicts = computed(() => {
  const offering = selected.value
  if (!offering) return []
  const meetings = offering.meetings ?? []
  const conflicts: Array<{ code: string, meeting: Meeting }> = []
  for (const line of props.existingLines) {
    if (line.status !== 'enrolled' && line.status !== 'waitlisted') continue
    if (!line.offering) continue
    const otherMeetings = line.offering.meetings ?? []
    const meeting = meetings.find(one => otherMeetings.some(other => meetingsOverlap(one, other)))
    if (meeting) {
      conflicts.push({ code: line.offering.course?.code ?? 'another class', meeting })
    }
  }
  return conflicts
})

const canAttemptOverride = computed(() =>
  preflightIssues.value.length === 0 || preflightIssues.value.some(issue => issue.overrideable)
)

async function load() {
  if (!props.semesterId) {
    loadRequest += 1
    offerings.value = []
    loading.value = false
    return
  }
  loading.value = true
  loadError.value = ''
  const request = ++loadRequest
  try {
    const rows: EnrollmentOffering[] = []
    for (let page = 1; page <= 10; page += 1) {
      const params = new URLSearchParams({
        semesterId: props.semesterId,
        page: String(page),
        pageSize: '100'
      })
      const payload = await api.get<unknown>(`/enrollment/offerings?${params.toString()}`)
      if (request !== loadRequest) return
      const list = readList<EnrollmentOffering>(payload, 'offerings')
      rows.push(...list.rows)
      if (list.rows.length === 0 || rows.length >= list.total) break
    }
    offerings.value = rows
  } catch (err: unknown) {
    if (request !== loadRequest) return
    loadError.value = apiErrorMessage(err, 'load the class offerings')
    offerings.value = []
  } finally {
    if (request === loadRequest) loading.value = false
  }
}

onMounted(load)
watch(() => props.semesterId, load)
watch(() => props.enrollmentId, () => {
  selectedId.value = ''
  addError.value = ''
  preflightIssues.value = []
  void load()
})

watch(selectedId, () => {
  addError.value = ''
  preflightIssues.value = []
})

function offeringLabel(offering: EnrollmentOffering): string {
  return `${offering.course?.code ?? 'Course'} — ${offering.course?.title ?? 'Untitled'}`
}

async function checkLine(offeringId: string, override: boolean): Promise<{ issues: LineIssue[], blocking: LineIssue[] } | null> {
  try {
    const payload = await api.post<unknown>(`/enrollment/enrollments/${props.enrollmentId}/validate`, {
      offeringIds: [offeringId],
      override
    })
    const body = asRecord(payload)
    const results = Array.isArray(body.results) ? body.results : []
    const first = asRecord(results[0])
    const issues = (Array.isArray(first.issues) ? first.issues : [])
      .map(toIssue)
      .filter((issue): issue is LineIssue => issue !== null)
    const blocking = (Array.isArray(first.blocking) ? first.blocking : [])
      .map(toIssue)
      .filter((issue): issue is LineIssue => issue !== null)
    return { issues, blocking }
  } catch {
    // The dry-run endpoint is advisory; a real add still enforces every rule.
    return null
  }
}

async function addLine(reason?: string) {
  const offering = selected.value
  if (!offering) return
  adding.value = true
  overrideError.value = ''
  addError.value = ''
  preflightIssues.value = []

  const preflight = await checkLine(offering.id, !!reason)
  if (preflight) {
    preflightIssues.value = preflight.issues
    if (preflight.blocking.length > 0) {
      const message = preflight.blocking.map(issue => issue.message).join(' ')
      if (overrideOpen.value) overrideError.value = message
      else addError.value = message
      adding.value = false
      return
    }
  }

  try {
    const body: Record<string, unknown> = { offeringId: offering.id }
    if (reason) body.overrideReason = reason
    const response = await api.post<unknown>(`/enrollment/enrollments/${props.enrollmentId}/lines`, body)
    const payload = asRecord(response)
    const line = asRecord(payload.line ?? payload.enrollmentCourse ?? response)
    const status = typeof line.status === 'string' ? line.status : ''
    emit(
      'added',
      status === 'waitlisted'
        ? `${offeringLabel(offering)} is full — the student was placed on the waitlist.`
        : `${offeringLabel(offering)} added.`
    )
    selectedId.value = ''
    overrideOpen.value = false
    preflightIssues.value = []
    await load()
  } catch (err: unknown) {
    const message = apiErrorMessage(err, 'add the course')
    if (overrideOpen.value) overrideError.value = message
    else addError.value = message
  } finally {
    adding.value = false
  }
}

function openOverride() {
  overrideError.value = ''
  overrideOpen.value = true
}

function confirmOverride(reason: string) {
  void addLine(reason)
}

const searchId = `${uid}-offering-search`
const legendId = `${uid}-offering-legend`
</script>

<template>
  <section class="space-y-3" :aria-labelledby="legendId">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 :id="legendId" class="text-base font-semibold font-serif text-navy">
        Add a course
      </h2>
      <p class="text-xs text-slate">
        {{ offerings.length }} class{{ offerings.length === 1 ? '' : 'es' }} in this semester
      </p>
    </div>

    <p v-if="disabled" class="rounded-lg border border-line bg-paper px-4 py-3 text-sm text-slate">
      This enrollment is closed for changes. Create a new term enrollment if the student returns.
    </p>

    <template v-else>
      <div v-if="loading" class="text-sm text-slate" role="status">
        Loading classes…
      </div>
      <div v-else-if="loadError" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
        <p>{{ loadError }}</p>
        <Button
          variant="outline"
          size="sm"
          class="mt-2"
          @click="load"
        >
          Try again
        </Button>
      </div>
      <div v-else-if="offerings.length === 0" class="rounded-lg border border-dashed border-line bg-paper px-4 py-3 text-sm text-slate">
        No classes exist for this semester yet.
        <NuxtLink to="/manage/enrollment/offerings" class="font-semibold text-navy hover:underline">
          Create an offering
        </NuxtLink>
      </div>

      <template v-else>
        <div class="space-y-1">
          <Label :for="searchId">Find a class</Label>
          <input
            :id="searchId"
            v-model="search"
            type="search"
            placeholder="Course code, title, section or instructor"
            class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
          >
        </div>

        <div v-if="filtered.length === 0" class="rounded-lg border border-line bg-paper px-4 py-3 text-sm text-slate">
          No classes match “{{ search.trim() }}”.
        </div>

        <fieldset v-else class="max-h-64 space-y-1 overflow-auto rounded-lg border border-line bg-white p-2">
          <legend class="sr-only">
            Course offerings
          </legend>
          <label
            v-for="offering in filtered"
            :key="offering.id"
            class="flex cursor-pointer items-start gap-3 rounded-md px-2 py-2 text-sm hover:bg-paper"
            :class="selectedId === offering.id ? 'bg-paper' : ''"
          >
            <input
              v-model="selectedId"
              type="radio"
              :name="`${uid}-offering`"
              :value="offering.id"
              class="mt-1"
            >
            <span class="min-w-0 flex-1">
              <span class="flex flex-wrap items-center gap-2">
                <span class="font-medium text-navy">{{ offeringLabel(offering) }}</span>
                <Badge :variant="offeringStatusVariant(offering.status ?? 'open')">
                  {{ offeringStatusLabel(offering.status ?? 'open') }}
                </Badge>
                <Badge v-if="existingOfferingIds.has(offering.id)" variant="default">
                  Already added
                </Badge>
              </span>
              <span class="mt-0.5 block text-xs text-slate">
                {{ offering.section?.name ?? 'No block section' }}
                · {{ offering.course?.units ?? 0 }} unit{{ (offering.course?.units ?? 0) === 1 ? '' : 's' }}
                · {{ formatMeetings(offering.meetings) }}
                · {{ capacityLabel(offering) }}
              </span>
              <span v-if="offering.instructorName" class="block text-xs text-slate">
                {{ offering.instructorName }}
              </span>
            </span>
          </label>
        </fieldset>

        <div v-if="selected" class="space-y-2 rounded-lg border border-line bg-paper p-3">
          <p class="text-sm font-medium text-navy">
            {{ offeringLabel(selected) }}
          </p>
          <p class="text-xs text-slate">
            {{ selected.section?.name ?? 'No block section' }} · {{ selected.course?.units ?? 0 }} units ·
            {{ formatMeetings(selected.meetings) }}
          </p>

          <p v-if="selectedAlreadyAdded" class="text-xs font-medium text-danger">
            This class is already in the student's term. Use Re-add on the dropped line instead of adding it again.
          </p>
          <p v-else-if="selectedFull" class="text-xs font-medium text-gold-dark">
            This class is full. Adding it will place the student on the waitlist.
          </p>
          <p v-for="conflict in selectedConflicts" :key="`${conflict.code}-${conflict.meeting.startMinute}`" class="text-xs font-medium text-gold-dark">
            The schedule overlaps {{ conflict.code }}. The server will refuse it unless a manager records an override.
          </p>
        </div>

        <div v-if="addError || preflightIssues.length > 0" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
          <p v-if="addError">
            {{ addError }}
          </p>
          <ul v-if="preflightIssues.length > 0" class="mt-1 list-disc space-y-1 pl-5">
            <li v-for="issue in preflightIssues" :key="`${issue.code}-${issue.message}`">
              {{ issue.message }}
              <span v-if="!issue.overrideable" class="font-semibold"> (cannot be overridden)</span>
            </li>
          </ul>
          <p v-if="canOverride" class="mt-1 text-xs">
            Conflicts, unit limits, prerequisites and year level can be overridden with a recorded reason.
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <Button
            variant="gold"
            :disabled="!selected || adding || selectedAlreadyAdded"
            @click="addLine()"
          >
            {{ adding ? 'Adding…' : 'Add course' }}
          </Button>
          <Button
            v-if="canOverride"
            variant="outline"
            :disabled="!selected || adding || selectedAlreadyAdded || !canAttemptOverride"
            @click="openOverride"
          >
            Add with override…
          </Button>
        </div>

        <ReasonDialog
          :open="overrideOpen"
          title="Override the enrollment check"
          description="Add this course even though the server reports a conflict. The reason is stored on the line and in the audit log."
          label="Override reason"
          confirm-label="Add with override"
          tone="gold"
          :busy="adding"
          :error="overrideError"
          @close="overrideOpen = false"
          @confirm="confirmOverride"
        />
      </template>
    </template>
  </section>
</template>
