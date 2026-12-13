<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth'
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import CardHeader from '@/components/ui/CardHeader.vue'
import Label from '@/components/ui/Label.vue'
import OfferingFormDialog from '@/components/enrollment/offering/OfferingFormDialog.vue'
import OfferingRosterPanel from '@/components/enrollment/offering/OfferingRosterPanel.vue'
import EnrollmentPageHeader from '@/components/enrollment/shell/EnrollmentPageHeader.vue'
import EnrollmentReadOnlyNotice from '@/components/enrollment/shell/EnrollmentReadOnlyNotice.vue'
import type {
  AcademicCollege,
  CourseOption,
  Meeting,
  Offering,
  OfferingPayload,
  Semester
} from '@/components/enrollment/offering/utils'
import {
  capacityLabel,
  conflictingOfferings,
  formatMeetings,
  offeringStatusLabel,
  offeringStatusVariant,
  semesterLabel,
  yearLabel
} from '@/components/enrollment/offering/utils'
import { apiErrorMessage, readList, unwrapRecord } from '@/components/enrollment/offering/api'
import { fetchAllCourses, isEnrollmentManager } from '@/components/enrollment/shell/enrollment-ui'

definePageMeta({ layout: 'dashboard', requiresAuth: true, roles: ['super_admin', 'staff', 'client'] })

const auth = useAuthStore()
const canManage = computed(() => isEnrollmentManager(auth.user))

const semesters = ref<Semester[]>([])
const selectedSemesterId = ref('')
const courses = ref<CourseOption[]>([])
const colleges = ref<AcademicCollege[]>([])
const offerings = ref<Offering[]>([])
const total = ref(0)
const loading = ref(true)
const error = ref('')
const notice = ref('')

const filters = ref({
  status: '',
  programId: '',
  yearLevel: '',
  sectionId: '',
  q: ''
})

const dialogOpen = ref(false)
const editing = ref<Offering | null>(null)
const saving = ref(false)
const formError = ref('')
let loadRequest = 0
let bootstrapped = false

const rosterOpen = ref(false)
const rosterOffering = ref<Offering | null>(null)

const selectedSemester = computed(() =>
  semesters.value.find(semester => semester.id === selectedSemesterId.value) ?? null
)

const programOptions = computed(() => colleges.value.flatMap(college =>
  college.programs.map(program => ({
    id: program.id,
    code: program.code,
    name: program.name
  }))
))

const sectionOptions = computed(() => colleges.value.flatMap(college =>
  college.programs.flatMap(program =>
    program.sections
      .filter(section =>
        (!filters.value.programId || program.id === filters.value.programId)
        && (!filters.value.yearLevel || String(section.yearLevel) === filters.value.yearLevel)
      )
      .map(section => ({
        id: section.id,
        name: section.name,
        yearLevel: section.yearLevel,
        programCode: program.code
      }))
  )
))

const truncated = computed(() => total.value > offerings.value.length)

const conflictNotes = computed(() => {
  const notes = new Map<string, string>()
  for (const offering of offerings.value) {
    const conflicts = conflictingOfferings(offering, offerings.value)
    if (conflicts.length === 0) continue
    const labels = conflicts.slice(0, 2).map(other =>
      `${other.course?.code ?? 'Class'}${other.section?.name ? ` ${other.section.name}` : ''}`
    )
    notes.set(
      offering.id,
      `Possible overlap with ${labels.join(', ')}${conflicts.length > 2 ? ` +${conflicts.length - 2} more` : ''}.`
    )
  }
  return notes
})

async function loadSemesters() {
  try {
    const payload = await api.get<unknown>('/enrollment/semesters')
    semesters.value = readList<Semester>(payload, 'semesters').rows
    const preferred = semesters.value.find(semester => semester.isCurrent)
      ?? semesters.value.find(semester => semester.status === 'open')
      ?? semesters.value[0]
    selectedSemesterId.value = preferred?.id ?? ''
  } catch (err: unknown) {
    error.value = apiErrorMessage(err, 'load the semesters')
  }
}

async function loadReference() {
  const [academic, courseList] = await Promise.allSettled([
    api.get<{ colleges: AcademicCollege[] }>('/reference/academic'),
    fetchAllCourses('false')
  ])
  if (academic.status === 'fulfilled') {
    colleges.value = academic.value.colleges ?? []
  }
  if (courseList.status === 'fulfilled') {
    courses.value = courseList.value
  }
}

async function loadOfferings() {
  if (!selectedSemesterId.value) {
    loadRequest += 1
    offerings.value = []
    total.value = 0
    loading.value = false
    return
  }

  loading.value = true
  error.value = ''
  const request = ++loadRequest
  try {
    const base = new URLSearchParams({ semesterId: selectedSemesterId.value })
    if (filters.value.status) base.set('status', filters.value.status)
    if (filters.value.programId) base.set('programId', filters.value.programId)
    if (filters.value.yearLevel) base.set('yearLevel', filters.value.yearLevel)
    if (filters.value.sectionId) base.set('sectionId', filters.value.sectionId)
    if (filters.value.q.trim()) base.set('q', filters.value.q.trim())

    const rows: Offering[] = []
    let serverTotal = 0
    for (let page = 1; page <= 10; page += 1) {
      base.set('page', String(page))
      base.set('pageSize', '100')
      const payload = await api.get<unknown>(`/enrollment/offerings?${base.toString()}`)
      if (request !== loadRequest) return
      const list = readList<Offering>(payload, 'offerings')
      rows.push(...list.rows)
      serverTotal = list.total
      if (list.rows.length === 0 || rows.length >= list.total) break
    }

    const needle = filters.value.q.trim().toLowerCase()
    offerings.value = needle
      ? rows.filter(offering =>
          [offering.course?.code, offering.course?.title, offering.section?.name, offering.instructorName]
            .some(value => (value ?? '').toLowerCase().includes(needle))
        )
      : rows
    total.value = needle ? offerings.value.length : serverTotal
  } catch (err: unknown) {
    if (request !== loadRequest) return
    error.value = apiErrorMessage(err, 'load the class offerings')
    offerings.value = []
    total.value = 0
  } finally {
    if (request === loadRequest) loading.value = false
  }
}

const debouncedSearch = useDebounceFn(() => {
  void loadOfferings()
}, 300)

watch(selectedSemesterId, () => {
  if (!bootstrapped) return
  notice.value = ''
  void loadOfferings()
})

watch(() => [filters.value.status, filters.value.programId, filters.value.yearLevel, filters.value.sectionId], () => {
  void loadOfferings()
})

watch(() => filters.value.q, () => debouncedSearch())

watch(() => filters.value.programId, () => {
  if (filters.value.sectionId && !sectionOptions.value.some(section => section.id === filters.value.sectionId)) {
    filters.value.sectionId = ''
  }
})

watch(() => filters.value.yearLevel, () => {
  if (filters.value.sectionId && !sectionOptions.value.some(section => section.id === filters.value.sectionId)) {
    filters.value.sectionId = ''
  }
})

onMounted(async () => {
  await Promise.all([loadSemesters(), loadReference()])
  bootstrapped = true
  await loadOfferings()
})

function resetFilters() {
  filters.value = { status: '', programId: '', yearLevel: '', sectionId: '', q: '' }
}

function openCreate() {
  editing.value = null
  formError.value = ''
  dialogOpen.value = true
}

function openEdit(offering: Offering) {
  editing.value = offering
  formError.value = ''
  dialogOpen.value = true
}

function openRoster(offering: Offering) {
  rosterOffering.value = offering
  rosterOpen.value = true
}

function offeringBody(payload: OfferingPayload) {
  return {
    courseId: payload.courseId,
    sectionId: payload.sectionId,
    programId: payload.programId,
    collegeId: payload.collegeId,
    yearLevel: payload.yearLevel,
    instructorName: payload.instructorName,
    capacity: payload.capacity,
    status: payload.status,
    notes: payload.notes
  }
}

function meetingBody(meeting: Meeting) {
  return {
    dayOfWeek: meeting.dayOfWeek,
    startMinute: meeting.startMinute,
    endMinute: meeting.endMinute,
    room: meeting.room
  }
}

async function syncMeetings(offeringId: string, before: Meeting[], after: Meeting[]) {
  const existing = new Map<string, Meeting>(
    before
      .filter((meeting): meeting is Meeting & { id: string } => !!meeting.id)
      .map(meeting => [meeting.id, meeting] as const)
  )
  const afterIds = new Set(after.map(meeting => meeting.id).filter((id): id is string => !!id))
  for (const previous of before) {
    if (previous.id && !afterIds.has(previous.id)) {
      await api.delete(`/enrollment/offerings/${offeringId}/meetings/${previous.id}`)
    }
  }

  for (const meeting of after) {
    if (meeting.id && existing.has(meeting.id)) {
      const previous = existing.get(meeting.id)
      if (
        !previous
        || previous.dayOfWeek !== meeting.dayOfWeek
        || previous.startMinute !== meeting.startMinute
        || previous.endMinute !== meeting.endMinute
        || (previous.room ?? '') !== (meeting.room ?? '')
      ) {
        await api.patch(`/enrollment/offerings/${offeringId}/meetings/${meeting.id}`, meetingBody(meeting))
      }
    } else {
      await api.post(`/enrollment/offerings/${offeringId}/meetings`, meetingBody(meeting))
    }
  }
}

async function saveOffering(payload: OfferingPayload) {
  if (!selectedSemesterId.value) return
  saving.value = true
  formError.value = ''

  if (editing.value) {
    try {
      await api.patch(`/enrollment/offerings/${editing.value.id}`, offeringBody(payload))
    } catch (err: unknown) {
      formError.value = apiErrorMessage(err, 'save the offering')
      saving.value = false
      return
    }
    try {
      await syncMeetings(editing.value.id, editing.value.meetings ?? [], payload.meetings)
      notice.value = 'Offering updated.'
    } catch (err: unknown) {
      notice.value = `Offering details were saved, but the schedule could not be fully updated: ${apiErrorMessage(err, 'update the meetings')}`
    }
    dialogOpen.value = false
    saving.value = false
    await loadOfferings()
    return
  }

  let createdId = ''
  try {
    const response = await api.post<unknown>('/enrollment/offerings', {
      semesterId: selectedSemesterId.value,
      ...offeringBody(payload)
    })
    const created = unwrapRecord(response, 'offering')
    createdId = typeof created.id === 'string' ? created.id : ''
    if (!createdId) throw new Error('The offering was created, but the server did not return its id.')
  } catch (err: unknown) {
    formError.value = apiErrorMessage(err, 'create the offering')
    saving.value = false
    return
  }

  try {
    await syncMeetings(createdId, [], payload.meetings)
    notice.value = 'Offering created.'
  } catch (err: unknown) {
    notice.value = `Offering created, but some meetings could not be saved: ${apiErrorMessage(err, 'save the meetings')}`
  }

  dialogOpen.value = false
  saving.value = false
  await loadOfferings()
}
</script>

<template>
  <div class="mx-auto max-w-6xl space-y-4">
    <EnrollmentPageHeader
      title="Class offerings"
      description="The classes students can enroll in for a semester: course, block section, instructor, capacity and meeting schedule."
    >
      <template #actions>
        <Button
          v-if="canManage"
          variant="gold"
          :disabled="!selectedSemesterId || !selectedSemester"
          @click="openCreate"
        >
          New offering
        </Button>
      </template>
    </EnrollmentPageHeader>

    <EnrollmentReadOnlyNotice v-if="!canManage" />

    <div v-if="error" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
      {{ error }}
    </div>
    <div v-if="notice" class="rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm text-success" role="status">
      {{ notice }}
    </div>

    <Card>
      <CardHeader class="pb-3">
        <h2 class="text-base font-semibold leading-none tracking-tight text-navy">
          Semester
        </h2>
      </CardHeader>
      <CardContent class="space-y-4">
        <div v-if="semesters.length === 0 && !loading" class="rounded-lg border border-line bg-paper px-4 py-3 text-sm text-slate">
          No semesters are configured yet. Create a semester before adding classes.
          <NuxtLink to="/manage/enrollment/semesters" class="font-semibold text-navy hover:underline">
            Go to semesters
          </NuxtLink>
        </div>

        <div v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div class="space-y-1">
            <Label for="offering-semester">Semester</Label>
            <select
              id="offering-semester"
              v-model="selectedSemesterId"
              class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
              :disabled="loading || semesters.length === 0"
            >
              <option value="">
                Choose a semester
              </option>
              <option v-for="semester in semesters" :key="semester.id" :value="semester.id">
                {{ semesterLabel(semester) }}{{ semester.isCurrent ? ' (current)' : '' }}
              </option>
            </select>
          </div>
          <p class="self-end text-xs text-slate">
            <span v-if="selectedSemester">
              {{ selectedSemester.isCurrent ? 'Current term' : 'Selected term' }} · max
              {{ selectedSemester.maxUnits }} units per student
            </span>
            <span v-else>
              Pick the term you want to schedule.
            </span>
          </p>
        </div>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div class="space-y-1">
            <Label for="offering-search">Search</Label>
            <input
              id="offering-search"
              v-model="filters.q"
              type="search"
              placeholder="Course code or title"
              class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
            >
          </div>
          <div class="space-y-1">
            <Label for="offering-status">Status</Label>
            <select
              id="offering-status"
              v-model="filters.status"
              class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
            >
              <option value="">
                All statuses
              </option>
              <option value="open">
                Open
              </option>
              <option value="closed">
                Closed
              </option>
              <option value="cancelled">
                Cancelled
              </option>
            </select>
          </div>
          <div class="space-y-1">
            <Label for="offering-program">Program</Label>
            <select
              id="offering-program"
              v-model="filters.programId"
              class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
            >
              <option value="">
                All programs
              </option>
              <option v-for="program in programOptions" :key="program.id" :value="program.id">
                {{ program.code }}
              </option>
            </select>
          </div>
          <div class="space-y-1">
            <Label for="offering-year">Year</Label>
            <select
              id="offering-year"
              v-model="filters.yearLevel"
              class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
            >
              <option value="">
                All years
              </option>
              <option v-for="year in [1, 2, 3, 4, 5, 6]" :key="year" :value="String(year)">
                Year {{ year }}
              </option>
            </select>
          </div>
          <div class="space-y-1">
            <Label for="offering-section">Section</Label>
            <select
              id="offering-section"
              v-model="filters.sectionId"
              class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
            >
              <option value="">
                All sections
              </option>
              <option v-for="section in sectionOptions" :key="section.id" :value="section.id">
                {{ section.programCode }} {{ section.name }}
              </option>
            </select>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2">
          <p class="text-xs text-slate">
            {{ total }} class{{ total === 1 ? '' : 'es' }}<span v-if="truncated"> · showing the first {{ offerings.length }}; narrow the filters</span>
          </p>
          <Button
            v-if="filters.q || filters.status || filters.programId || filters.yearLevel || filters.sectionId"
            variant="ghost"
            size="sm"
            @click="resetFilters"
          >
            Clear filters
          </Button>
        </div>
      </CardContent>
    </Card>

    <div
      class="overflow-x-auto rounded-xl border border-line bg-white"
      tabindex="0"
      role="region"
      aria-label="Class offerings"
    >
      <table class="w-full text-sm">
        <caption class="sr-only">
          Class offerings for the selected semester
        </caption>
        <thead class="bg-paper">
          <tr>
            <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
              Course
            </th>
            <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
              Section
            </th>
            <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
              Program / year
            </th>
            <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
              Schedule
            </th>
            <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
              Instructor
            </th>
            <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
              Seats
            </th>
            <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
              Status
            </th>
            <th scope="col" class="px-3 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-slate">
              Actions
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading">
            <td colspan="8" class="px-3 py-8 text-center text-slate" role="status">
              Loading classes…
            </td>
          </tr>
          <tr v-else-if="offerings.length === 0">
            <td colspan="8" class="px-3 py-8 text-center text-slate">
              <template v-if="!selectedSemesterId">
                Choose a semester to see its classes.
              </template>
              <template v-else>
                No classes match the current filters.
                <span v-if="canManage"> Create the first offering for this term.</span>
              </template>
            </td>
          </tr>
          <tr
            v-for="offering in offerings"
            v-else
            :key="offering.id"
            class="border-t border-line align-top"
          >
            <td class="px-3 py-2">
              <div class="font-medium text-navy">
                {{ offering.course?.code ?? 'Course' }}
              </div>
              <div class="text-xs text-slate">
                {{ offering.course?.title ?? offering.courseId }}
              </div>
            </td>
            <td class="px-3 py-2 text-slate">
              {{ offering.section?.name ?? 'No block' }}
            </td>
            <td class="px-3 py-2 text-slate">
              {{ offering.program?.code ?? '—' }}
              <div class="text-xs">
                {{ yearLabel(offering.yearLevel) }}
              </div>
            </td>
            <td class="px-3 py-2 text-slate">
              <div>{{ formatMeetings(offering.meetings) }}</div>
              <div v-if="conflictNotes.get(offering.id)" class="mt-1 text-xs font-medium text-gold-dark">
                {{ conflictNotes.get(offering.id) }}
              </div>
            </td>
            <td class="px-3 py-2 text-slate">
              {{ offering.instructorName ?? '—' }}
            </td>
            <td class="px-3 py-2 text-slate">
              {{ capacityLabel(offering) }}
            </td>
            <td class="px-3 py-2">
              <Badge :variant="offeringStatusVariant(offering.status)">
                {{ offeringStatusLabel(offering.status) }}
              </Badge>
            </td>
            <td class="px-3 py-2">
              <div class="flex flex-wrap justify-end gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  :aria-label="`Open roster for ${offering.course?.code ?? 'class'}`"
                  @click="openRoster(offering)"
                >
                  Roster
                </Button>
                <Button
                  v-if="canManage"
                  variant="ghost"
                  size="sm"
                  :aria-label="`Edit ${offering.course?.code ?? 'class'}`"
                  @click="openEdit(offering)"
                >
                  Edit
                </Button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <p v-if="offerings.length > 0" class="text-xs text-slate">
      Showing {{ offerings.length }} of {{ total }} class{{ total === 1 ? '' : 'es' }}
      for {{ selectedSemester ? semesterLabel(selectedSemester) : 'the selected term' }}.
    </p>

    <OfferingFormDialog
      :open="dialogOpen"
      :semester="selectedSemester"
      :offering="editing"
      :courses="courses"
      :colleges="colleges"
      :other-offerings="offerings"
      :saving="saving"
      :server-error="formError"
      @close="dialogOpen = false"
      @save="saveOffering"
    />

    <OfferingRosterPanel
      :open="rosterOpen"
      :offering="rosterOffering"
      @close="rosterOpen = false"
    />
  </div>
</template>
