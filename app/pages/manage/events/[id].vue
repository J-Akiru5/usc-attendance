<script setup lang="ts">
import { onMounted, computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useEventStore } from '@/stores/events'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import Badge from '@/components/ui/Badge.vue'
import LocationPicker from '@/components/ui/LocationPicker.vue'
import { downloadAttendance, type ExportFormat } from '@/lib/download'
import EventAccessPanel from '@/components/EventAccessPanel.vue'
import CheckInWindowPanel from '@/components/CheckInWindowPanel.vue'
import GeofenceCalibration from '@/components/enrollment/GeofenceCalibration.vue'
import Input from '@/components/ui/Input.vue'
import Label from '@/components/ui/Label.vue'
import { useAuthStore } from '@/stores/auth'
import { api } from '@/lib/api'

definePageMeta({ layout: 'dashboard', requiresAuth: true, roles: ['super_admin', 'staff'] })

const route = useRoute()
const router = useRouter()
const events = useEventStore()
const auth = useAuthStore()

const eventId = computed(() => route.params.id as string)

// Cancellation (benchmark BC-7): a rained-out assembly must not fine anyone.
const cancelOpen = ref(false)
const cancelReason = ref('')
const cancelError = ref('')
const cancelNotice = ref('')

const cancelledInfo = computed(() => {
  const row = events.currentEvent as unknown as {
    status?: string | null
    cancelledAt?: string | null
    cancelReason?: string | null
    canceller?: { id: string, name: string } | null
  } | null
  if (!row || row.status !== 'cancelled') return null
  return {
    at: row.cancelledAt ?? null,
    reason: row.cancelReason ?? null,
    by: row.canceller?.name ?? null
  }
})

async function cancelEvent() {
  cancelError.value = ''
  cancelNotice.value = ''
  try {
    const result = await api.post<{ notified: number }>(`/events/${eventId.value}/cancel`, { reason: cancelReason.value.trim() || null })
    cancelNotice.value = `Cancelled. ${result.notified} ${result.notified === 1 ? 'person' : 'people'} were told.`
    cancelOpen.value = false
    cancelReason.value = ''
    await events.fetchEvent(eventId.value)
  } catch (err: unknown) {
    cancelError.value = err instanceof Error ? err.message : 'Could not cancel the event'
  }
}

// Who is coming (plan §8.2): seats, queue and the list behind them.
interface RegistrationRow {
  id: string
  status: string
  createdAt: string
  promotedAt: string | null
  user: { id: string, name: string, email: string, studentProfile: { studentNo: string, yearLevel: number | null } | null }
}
interface Registrations {
  capacity: number | null
  registered: number
  waitlisted: number
  seatsLeft: number | null
  registrations: RegistrationRow[]
}
const registrations = ref<Registrations | null>(null)
const registrationsError = ref('')

// The expected roster (benchmark BC-4): frozen at window close, or on demand.
interface SnapshotState {
  frozen: boolean
  frozenAt: string | null
  count: number
  source: string | null
  due: boolean
}
const snapshot = ref<SnapshotState | null>(null)
const snapshotError = ref('')
const freezeError = ref('')
const freezeNotice = ref('')
const freezing = ref(false)
// Registration events count registrants as "expected" on the dashboard, while
// the frozen audience still governs fines — say so rather than implying the two
// lists are always the same.
const registrationBasis = computed(() => {
  const row = events.currentEvent as unknown as { registrationRequired?: boolean } | null
  return row?.registrationRequired === true
})

async function loadSnapshot() {
  snapshotError.value = ''
  try {
    snapshot.value = await api.get<SnapshotState>(`/events/${eventId.value}/snapshot`)
  } catch (err: unknown) {
    snapshotError.value = err instanceof Error ? err.message : 'Could not read the roster state'
  }
}

async function freezeRoster(refresh: boolean) {
  if (refresh && !window.confirm('Re-freeze the expected roster with the current audience? Reports and fines will use the new list from now on.')) return
  freezeError.value = ''
  freezeNotice.value = ''
  freezing.value = true
  try {
    const result = await api.post<{ count: number, written: boolean, created: number, removed: number, changed: number }>(
      `/events/${eventId.value}/snapshot`,
      { refresh }
    )
    freezeNotice.value = result.written
      ? `Frozen — ${result.count} ${result.count === 1 ? 'person' : 'people'}.`
      : 'The roster already matched what was frozen; nothing changed.'
    await loadSnapshot()
  } catch (err: unknown) {
    freezeError.value = err instanceof Error ? err.message : 'Could not freeze the roster'
  } finally {
    freezing.value = false
  }
}

// Required audience (plan §8.2) with the labels the API already resolved.
const audienceInfo = computed(() => {
  const row = events.currentEvent as unknown as {
    audienceType?: string | null
    audienceYearLevel?: number | null
    audienceCollege?: { code: string, name: string } | null
    audienceSection?: { name: string } | null
    audienceSemester?: { name: string } | null
    audienceCourse?: { code: string, title: string } | null
    audienceOffering?: { section?: { name: string } | null, course?: { code: string, title: string } | null } | null
  } | null
  if (!row || !row.audienceType || row.audienceType === 'all') return null
  if (row.audienceType === 'college') return row.audienceCollege ? `For ${row.audienceCollege.code || row.audienceCollege.name}` : 'For one college'
  if (row.audienceType === 'yearLevel') return `For year ${row.audienceYearLevel ?? '?'}`
  if (row.audienceType === 'course') {
    const course = row.audienceCourse ? `${row.audienceCourse.code} · ${row.audienceCourse.title}` : 'one course'
    return row.audienceSemester ? `For ${course} in ${row.audienceSemester.name}` : `For ${course}`
  }
  if (row.audienceType === 'offering') {
    const offering = row.audienceOffering?.course
      ? `${row.audienceOffering.course.code}${row.audienceOffering.section?.name ? ` · ${row.audienceOffering.section.name}` : ''}`
      : 'one offering'
    return row.audienceSemester ? `For ${offering} in ${row.audienceSemester.name}` : `For ${offering}`
  }
  return row.audienceSection ? `For ${row.audienceSection.name}` : 'For one section'
})

// ---------------------------------------------------------------------------
// Audience editor (T-0026): course/offering options plus the live count the
// same resolver returns to analytics and the fine run.
// ---------------------------------------------------------------------------
type AudienceDraftType = 'all' | 'college' | 'yearLevel' | 'section' | 'course' | 'offering'

interface AudienceSemesterOption { id: string, name: string, isCurrent: boolean, startsOn: string, endsOn: string }
interface AudienceCourseOption { id: string, code: string, title: string }
interface AudienceOfferingOption {
  id: string
  semesterId: string
  courseId: string
  courseCode: string
  courseTitle: string
  yearLevel: number | null
  section: { id: string, name: string } | null
}
interface AudienceOptions {
  semesters: AudienceSemesterOption[]
  courses: AudienceCourseOption[]
  offerings: AudienceOfferingOption[]
}
interface AcademicProgramOption {
  id: string
  code: string
  name: string
  sections: Array<{ id: string, name: string, yearLevel: number }>
}
interface AcademicCollegeOption { id: string, code: string, name: string, programs: AcademicProgramOption[] }
interface LiveAudience {
  eventId: string
  description: string
  count: number
  students: Array<{
    id: string
    name: string
    studentNo: string | null
    status: string | null
    college: { id: string, code: string, name: string } | null
    program: { id: string, code: string, name: string } | null
    yearLevel: number | null
    section: string | null
    courseCount: number
  }>
}

const audienceOptions = ref<AudienceOptions>({ semesters: [], courses: [], offerings: [] })
const audienceColleges = ref<AcademicCollegeOption[]>([])
const audienceOpen = ref(false)
const audienceSaving = ref(false)
const audienceError = ref('')
const audienceNotice = ref('')
const liveAudience = ref<LiveAudience | null>(null)
const liveAudienceError = ref('')
const audienceDraft = ref({
  type: 'all' as AudienceDraftType,
  collegeId: '',
  yearLevel: '',
  sectionId: '',
  semesterId: '',
  courseId: '',
  offeringId: ''
})

const audienceSections = computed(() => audienceColleges.value.flatMap(college =>
  college.programs.flatMap(program => program.sections.map(section => ({
    ...section,
    programName: program.name
  })))
))
const audienceOfferings = computed(() => audienceOptions.value.offerings.filter(offering =>
  !audienceDraft.value.semesterId || offering.semesterId === audienceDraft.value.semesterId
))
const audienceCourses = computed(() => {
  const ids = new Set(audienceOfferings.value.map(offering => offering.courseId))
  return audienceOptions.value.courses.filter(course => ids.has(course.id))
})
const currentSemesterOption = computed(() => audienceOptions.value.semesters.find(semester => semester.isCurrent) ?? null)

function setAudienceDraftFromEvent() {
  const row = events.currentEvent as unknown as {
    audienceType?: string | null
    audienceCollegeId?: string | null
    audienceYearLevel?: number | null
    audienceSectionId?: string | null
    audienceSemesterId?: string | null
    audienceCourseId?: string | null
    audienceOfferingId?: string | null
  } | null
  const type = (row?.audienceType ?? 'all') as AudienceDraftType
  audienceDraft.value = {
    type: ['all', 'college', 'yearLevel', 'section', 'course', 'offering'].includes(type) ? type : 'all',
    collegeId: row?.audienceCollegeId ?? '',
    yearLevel: row?.audienceYearLevel ? String(row.audienceYearLevel) : '',
    sectionId: row?.audienceSectionId ?? '',
    semesterId: row?.audienceSemesterId ?? currentSemesterOption.value?.id ?? audienceOptions.value.semesters[0]?.id ?? '',
    courseId: row?.audienceCourseId ?? '',
    offeringId: row?.audienceOfferingId ?? ''
  }
}

async function loadAudience() {
  liveAudienceError.value = ''
  try {
    liveAudience.value = await api.get<LiveAudience>(`/events/${eventId.value}/audience`)
  } catch (err: unknown) {
    liveAudienceError.value = err instanceof Error ? err.message : 'Could not read the expected audience'
  }
}

async function loadAudienceOptions() {
  try {
    const [options, academic] = await Promise.all([
      api.get<AudienceOptions>('/events/audience-options'),
      api.get<{ colleges: AcademicCollegeOption[] }>('/reference/academic')
    ])
    audienceOptions.value = {
      semesters: options.semesters ?? [],
      courses: options.courses ?? [],
      offerings: options.offerings ?? []
    }
    audienceColleges.value = academic.colleges ?? []
    if (!audienceDraft.value.semesterId) {
      audienceDraft.value.semesterId = currentSemesterOption.value?.id ?? audienceOptions.value.semesters[0]?.id ?? ''
    }
  } catch {
    // The picker stays empty; the current audience is still displayed.
  }
}

function audiencePayload(): Record<string, unknown> {
  const draft = audienceDraft.value
  if (draft.type === 'all') return { audienceType: 'all' }
  if (draft.type === 'college') return { audienceType: 'college', audienceCollegeId: draft.collegeId || null }
  if (draft.type === 'yearLevel') return { audienceType: 'yearLevel', audienceYearLevel: draft.yearLevel ? Number(draft.yearLevel) : null }
  if (draft.type === 'section') return { audienceType: 'section', audienceSectionId: draft.sectionId || null }
  if (draft.type === 'course') {
    return {
      audienceType: 'course',
      audienceSemesterId: draft.semesterId || null,
      audienceCourseId: draft.courseId || null
    }
  }
  return {
    audienceType: 'offering',
    audienceSemesterId: draft.semesterId || null,
    audienceOfferingId: draft.offeringId || null
  }
}

async function saveAudience() {
  audienceSaving.value = true
  audienceError.value = ''
  audienceNotice.value = ''
  try {
    await api.put(`/events/${eventId.value}`, audiencePayload())
    await Promise.all([events.fetchEvent(eventId.value), loadAudience()])
    setAudienceDraftFromEvent()
    audienceOpen.value = false
    audienceNotice.value = 'Audience saved. The expected roster now resolves from the canonical student placement.'
  } catch (err: unknown) {
    audienceError.value = err instanceof Error ? err.message : 'Could not save the audience'
  } finally {
    audienceSaving.value = false
  }
}

function openAudienceEditor() {
  setAudienceDraftFromEvent()
  audienceError.value = ''
  audienceNotice.value = ''
  audienceOpen.value = true
}

// Recurring series (plan §8.2): the master carries the rule, an instance links
// back to it. The caption reads "Instance 3 of 12".
const seriesInfo = computed(() => {
  const row = events.currentEvent as unknown as {
    id?: string
    seriesId?: string | null
    rrule?: string | null
    recurrenceIndex?: number | null
    series?: { id: string, date: string, rrule: string | null, _count: { occurrences: number } } | null
    _count?: { occurrences?: number }
  } | null
  if (!row) return null
  const total = row.series ? row.series._count.occurrences + 1 : (row._count?.occurrences ?? 0) + 1
  const rule = row.rrule ?? row.series?.rrule ?? null
  if (row.seriesId) {
    return { isSeries: true, caption: `Instance ${(row.recurrenceIndex ?? 0) + 1} of ${total}`, rule, masterId: row.seriesId }
  }
  if (row.rrule) {
    return { isSeries: true, caption: `Repeats — ${total} occurrences`, rule: row.rrule, masterId: row.id }
  }
  return null
})

async function loadRegistrations() {
  try {
    registrations.value = await api.get<Registrations>(`/events/${eventId.value}/registrations`)
  } catch (err: unknown) {
    registrationsError.value = err instanceof Error ? err.message : 'Could not load registrations'
  }
}

onMounted(async () => {
  await Promise.all([
    events.fetchEvent(eventId.value),
    events.fetchAttendance(eventId.value),
    loadAudienceOptions()
  ])
  setAudienceDraftFromEvent()
  void loadRegistrations()
  void loadSnapshot()
  void loadAudience()
})

function formatDate(dateStr: string) {
  return new Date(dateStr).toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  })
}

function formatTime(dateStr: string) {
  return new Date(dateStr).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  })
}

function formatCheckInTime(dateStr: string) {
  return new Date(dateStr).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  })
}

function formatSnapshotTime(dateStr: string | null) {
  if (!dateStr) return 'an unknown time'
  return new Date(dateStr).toLocaleString('en-PH', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

const exporting = ref<ExportFormat | null>(null)
const exportError = ref('')

async function exportAs(format: ExportFormat) {
  exportError.value = ''
  exporting.value = format
  try {
    await downloadAttendance(eventId.value, format, events.currentEvent?.title)
  } catch (err: unknown) {
    exportError.value = err instanceof Error ? err.message : 'Export failed'
  } finally {
    exporting.value = null
  }
}

function methodLabel(method: string) {
  if (method === 'self') return 'Self'
  if (method === 'qr') return 'QR'
  return 'Manual'
}

function methodBadgeVariant(method: string) {
  if (method === 'self') return 'success'
  if (method === 'qr') return 'default'
  return 'warning'
}
</script>

<template>
  <div class="max-w-4xl mx-auto space-y-6">
    <button class="text-sm text-navy hover:underline" @click="router.push('/manage/events')">
      &larr; Back to events
    </button>

    <div v-if="events.loading" class="text-center text-slate py-12">
      Loading...
    </div>

    <template v-else-if="events.currentEvent">
      <!-- Event Header -->
      <div class="rounded-2xl bg-gradient-to-br from-navy-deep via-navy to-navy-light p-6 md:p-8 text-white relative overflow-hidden">
        <div class="absolute -right-10 -top-10 w-40 h-40 border border-white/10 rounded-full" />
        <div class="text-xs tracking-widest uppercase text-gold-soft font-mono mb-2">
          Event
        </div>
        <h1 class="text-2xl md:text-3xl font-bold font-serif">
          {{ events.currentEvent.title }}
        </h1>
        <p class="text-white/60 text-sm mt-2">
          {{ formatDate(events.currentEvent.date) }} · {{ formatTime(events.currentEvent.date) }}
        </p>
        <p v-if="seriesInfo" class="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <span class="rounded-full bg-white/10 px-2.5 py-1 font-semibold text-gold-soft">
            {{ seriesInfo.caption }}
          </span>
          <span class="font-mono text-white/40">{{ seriesInfo.rule }}</span>
        </p>
        <p v-if="audienceInfo" class="mt-2 text-xs">
          <span class="rounded-full bg-white/10 px-2.5 py-1 font-semibold text-gold-soft">
            {{ audienceInfo }}
          </span>
        </p>
        <p v-if="cancelledInfo" class="mt-2 text-xs">
          <span class="rounded-full bg-danger px-2.5 py-1 font-semibold text-white">
            Cancelled
          </span>
          <span v-if="cancelledInfo.reason" class="ml-2 text-white/60">“{{ cancelledInfo.reason }}”</span>
          <span v-if="cancelledInfo.by" class="ml-2 text-white/40">by {{ cancelledInfo.by }}</span>
        </p>
        <p class="text-white/40 text-xs mt-1">
          Radius: {{ events.currentEvent.radiusMeters }}m
        </p>
      </div>

      <!-- Venue Map -->
      <Card>
        <CardContent class="p-4">
          <div class="text-xs font-mono uppercase tracking-wider text-gold-dark mb-3">
            Venue Location
          </div>
          <LocationPicker
            :model-lat="events.currentEvent.lat"
            :model-lng="events.currentEvent.lng"
            :radius-meters="events.currentEvent.radiusMeters"
            :readonly="true"
            height="220px"
          />
          <!--
            Geofence calibration mount point (T-0025 / QR agent).
            app/components/enrollment/GeofenceCalibration.vue is owned by the QR
            stream; mount it here as <GeofenceCalibration :event-id="eventId" />
            once that component exists. This integration build must not create it.
          -->
        </CardContent>
      </Card>

      <!-- Required audience (T-0026): canonical placement, course/offering aware. -->
      <Card>
        <CardContent class="p-6 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="font-semibold text-navy font-serif">
              Who must attend
            </div>
            <Badge :variant="liveAudience && liveAudience.count > 0 ? 'success' : 'default'">
              {{ liveAudience ? `${liveAudience.count} expected` : 'Reading roster…' }}
            </Badge>
          </div>
          <p class="text-sm text-slate">
            {{ liveAudience?.description ?? audienceInfo ?? 'All students' }}
          </p>
          <p v-if="liveAudienceError" class="text-sm text-danger">
            {{ liveAudienceError }}
          </p>
          <p v-else-if="liveAudience" class="text-xs text-slate">
            Resolved from the current term's enrollment, falling back to the student profile.
            Graduated, transferred, dropped and inactive students keep their history but are excluded
            from this roster.
          </p>
          <div v-if="audienceError" class="text-sm text-danger">
            {{ audienceError }}
          </div>
          <div v-if="audienceNotice" class="text-sm text-success">
            {{ audienceNotice }}
          </div>

          <button
            v-if="auth.isStaff && !audienceOpen"
            type="button"
            class="text-xs font-semibold text-navy underline hover:underline"
            @click="openAudienceEditor"
          >
            Edit audience…
          </button>

          <div v-if="audienceOpen" class="space-y-3 border-t border-line pt-3">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div class="space-y-1">
                <Label for="event-audience-edit-type">Audience</Label>
                <select
                  id="event-audience-edit-type"
                  v-model="audienceDraft.type"
                  class="w-full rounded-lg border border-line px-3 py-2 text-sm"
                >
                  <option value="all">
                    All students
                  </option>
                  <option value="college">
                    One college
                  </option>
                  <option value="yearLevel">
                    One year level
                  </option>
                  <option value="section">
                    One section
                  </option>
                  <option value="course">
                    One course
                  </option>
                  <option value="offering">
                    One offering
                  </option>
                </select>
              </div>
              <div v-if="audienceDraft.type === 'college'" class="space-y-1">
                <Label for="event-audience-edit-college">College</Label>
                <select
                  id="event-audience-edit-college"
                  v-model="audienceDraft.collegeId"
                  class="w-full rounded-lg border border-line px-3 py-2 text-sm"
                >
                  <option value="">
                    Pick a college…
                  </option>
                  <option v-for="college in audienceColleges" :key="college.id" :value="college.id">
                    {{ college.code ? `${college.code} · ${college.name}` : college.name }}
                  </option>
                </select>
              </div>
              <div v-if="audienceDraft.type === 'yearLevel'" class="space-y-1">
                <Label for="event-audience-edit-year">Year level</Label>
                <select
                  id="event-audience-edit-year"
                  v-model="audienceDraft.yearLevel"
                  class="w-full rounded-lg border border-line px-3 py-2 text-sm"
                >
                  <option value="">
                    Pick a year…
                  </option>
                  <option v-for="year in [1, 2, 3, 4, 5, 6]" :key="year" :value="String(year)">
                    Year {{ year }}
                  </option>
                </select>
              </div>
              <div v-if="audienceDraft.type === 'section'" class="space-y-1">
                <Label for="event-audience-edit-section">Section</Label>
                <select
                  id="event-audience-edit-section"
                  v-model="audienceDraft.sectionId"
                  class="w-full rounded-lg border border-line px-3 py-2 text-sm"
                >
                  <option value="">
                    Pick a section…
                  </option>
                  <option v-for="section in audienceSections" :key="section.id" :value="section.id">
                    {{ section.name }} (Year {{ section.yearLevel }} · {{ section.programName }})
                  </option>
                </select>
              </div>
              <div v-if="audienceDraft.type === 'course' || audienceDraft.type === 'offering'" class="space-y-1">
                <Label for="event-audience-edit-semester">Semester</Label>
                <select
                  id="event-audience-edit-semester"
                  v-model="audienceDraft.semesterId"
                  class="w-full rounded-lg border border-line px-3 py-2 text-sm"
                >
                  <option value="">
                    Current term
                  </option>
                  <option v-for="semester in audienceOptions.semesters" :key="semester.id" :value="semester.id">
                    {{ semester.name }}{{ semester.isCurrent ? ' · current' : '' }}
                  </option>
                </select>
              </div>
              <div v-if="audienceDraft.type === 'course'" class="space-y-1">
                <Label for="event-audience-edit-course">Course</Label>
                <select
                  id="event-audience-edit-course"
                  v-model="audienceDraft.courseId"
                  class="w-full rounded-lg border border-line px-3 py-2 text-sm"
                >
                  <option value="">
                    Pick a course…
                  </option>
                  <option v-for="course in audienceCourses" :key="course.id" :value="course.id">
                    {{ course.code }} · {{ course.title }}
                  </option>
                </select>
              </div>
              <div v-if="audienceDraft.type === 'offering'" class="space-y-1">
                <Label for="event-audience-edit-offering">Offering</Label>
                <select
                  id="event-audience-edit-offering"
                  v-model="audienceDraft.offeringId"
                  class="w-full rounded-lg border border-line px-3 py-2 text-sm"
                >
                  <option value="">
                    Pick an offering…
                  </option>
                  <option v-for="offering in audienceOfferings" :key="offering.id" :value="offering.id">
                    {{ offering.courseCode }}{{ offering.section ? ` · ${offering.section.name}` : '' }}
                    {{ offering.yearLevel ? `· Year ${offering.yearLevel}` : '' }}
                  </option>
                </select>
              </div>
            </div>
            <p class="text-xs text-slate">
              Course audiences resolve every student with an enrolled line in any offering of that
              course; offering audiences resolve only that class.
            </p>
            <div class="flex items-center gap-3">
              <Button variant="default" :disabled="audienceSaving" @click="saveAudience">
                {{ audienceSaving ? 'Saving…' : 'Save audience' }}
              </Button>
              <button
                type="button"
                class="text-xs text-slate hover:underline"
                @click="audienceOpen = false"
              >
                Cancel
              </button>
            </div>
          </div>
        </CardContent>
      </Card>

      <!-- Actions -->
      <div v-if="exportError" class="rounded-lg border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger">
        {{ exportError }}
      </div>
      <div class="flex gap-3 flex-wrap">
        <Button variant="gold" @click="router.push(`/check-in/${eventId}`)">
          Check In
        </Button>
        <Button variant="outline" :disabled="exporting !== null" @click="exportAs('pdf')">
          {{ exporting === 'pdf' ? 'Preparing…' : 'Export PDF' }}
        </Button>
        <Button variant="outline" :disabled="exporting !== null" @click="exportAs('xlsx')">
          {{ exporting === 'xlsx' ? 'Preparing…' : 'Export Excel' }}
        </Button>
        <Button variant="outline" :disabled="exporting !== null" @click="exportAs('csv')">
          {{ exporting === 'csv' ? 'Preparing…' : 'Export CSV' }}
        </Button>
        <Button variant="outline" @click="router.push(`/attendance/${eventId}`)">
          Full List
        </Button>
      </div>

      <CheckInWindowPanel
        v-if="auth.canManageSettings"
        :event-id="eventId"
        :opens-at="events.currentEvent.checkInOpensAt"
        :closes-at="events.currentEvent.checkInClosesAt"
      />

      <GeofenceCalibration
        v-if="auth.canManageSettings && events.currentEvent"
        :event-id="eventId"
        :lat="events.currentEvent.lat"
        :lng="events.currentEvent.lng"
        :radius-meters="events.currentEvent.radiusMeters"
        @saved="events.fetchEvent(eventId)"
      />

      <!-- Expected roster (benchmark BC-4): the population reports and fines read. -->
      <Card>
        <CardContent class="p-6 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="font-semibold text-navy font-serif">
              Expected roster
            </div>
            <Badge v-if="snapshot" :variant="snapshot.frozen ? 'success' : 'default'">
              {{ snapshot.frozen ? 'Frozen' : 'Live' }}
            </Badge>
          </div>
          <p v-if="snapshotError" class="text-sm text-danger">
            {{ snapshotError }}
          </p>
          <p v-else-if="!snapshot" class="text-sm text-slate">
            Checking the roster…
          </p>
          <p v-else-if="snapshot.frozen" class="text-sm text-slate">
            Frozen at <span class="font-medium text-navy">{{ formatSnapshotTime(snapshot.frozenAt) }}</span>
            — {{ snapshot.count }} {{ snapshot.count === 1 ? 'person' : 'people' }}.
            Fines read this list, so a later transfer cannot change who was charged.
            <template v-if="registrationBasis">
              The dashboard counts registrants for this event, because it takes registrations.
            </template>
          </p>
          <p v-else class="text-sm text-slate">
            Not frozen yet. Until the check-in window closes the roster is resolved live; the fine run
            freezes it at the close. You can freeze it early once the audience is final.
          </p>
          <div v-if="freezeError" class="text-sm text-danger">
            {{ freezeError }}
          </div>
          <div v-if="freezeNotice" class="text-sm text-success">
            {{ freezeNotice }}
          </div>
          <div class="flex items-center gap-3">
            <Button
              v-if="snapshot && !snapshot.frozen"
              variant="outline"
              :disabled="freezing"
              @click="freezeRoster(false)"
            >
              {{ freezing ? 'Freezing…' : 'Freeze the roster now' }}
            </Button>
            <button
              v-else-if="snapshot?.frozen"
              class="text-xs text-slate hover:underline disabled:opacity-50"
              :disabled="freezing"
              @click="freezeRoster(true)"
            >
              {{ freezing ? 'Re-freezing…' : 'Re-freeze with the current audience…' }}
            </button>
          </div>
        </CardContent>
      </Card>

      <!-- Calling it off (benchmark BC-7): a cancelled event is inert. -->
      <Card v-if="!cancelledInfo">
        <CardContent class="p-6 space-y-3">
          <div class="font-semibold text-navy font-serif">
            Cancel this event
          </div>
          <p class="text-sm text-slate">
            Use this when the event will not happen. Reminders stop, check-ins are refused, and no fines are
            generated for it — everyone expected was told so nobody shows up to an empty venue. Cancelling is
            final; call a new event if it is rescheduled.
          </p>
          <div v-if="cancelError" class="text-sm text-danger">
            {{ cancelError }}
          </div>
          <div v-if="cancelNotice" class="text-sm text-success">
            {{ cancelNotice }}
          </div>
          <div v-if="cancelOpen" class="space-y-2">
            <Label>Why? (optional — it goes in the notice)</Label>
            <Input v-model="cancelReason" placeholder="Typhoon signal 3" />
            <div class="flex items-center gap-2">
              <button class="rounded-lg bg-danger px-3 py-1.5 text-xs font-semibold text-white" @click="cancelEvent">
                Cancel the event
              </button>
              <button class="text-xs text-slate hover:underline" @click="cancelOpen = false">
                Keep it
              </button>
            </div>
          </div>
          <button v-else class="text-xs font-semibold text-danger hover:underline" @click="cancelOpen = true">
            Cancel event…
          </button>
        </CardContent>
      </Card>

      <EventAccessPanel
        v-if="auth.user?.canDelegate || auth.isSuperAdmin"
        :event-id="eventId"
        :can-grant="!!auth.user?.canDelegate"
      />

      <!-- Registrations (plan §8.2) -->
      <Card>
        <CardContent class="p-6 space-y-3">
          <div class="flex items-center justify-between">
            <div class="font-semibold text-navy">
              Registrations
            </div>
            <div v-if="registrations" class="text-xs text-slate">
              <span class="font-mono">{{ registrations.registered }}</span> registered ·
              <span class="font-mono">{{ registrations.waitlisted }}</span> waitlisted ·
              <span v-if="registrations.capacity !== null">
                capacity <span class="font-mono">{{ registrations.capacity }}</span>
              </span>
              <span v-else>no capacity limit</span>
            </div>
          </div>

          <div v-if="registrationsError" class="text-sm text-danger">
            {{ registrationsError }}
          </div>
          <div v-else-if="!registrations" class="text-sm text-slate">
            Loading…
          </div>
          <div v-else-if="registrations.registrations.length === 0" class="text-sm text-slate">
            Nobody has registered yet.
          </div>
          <ul v-else class="divide-y divide-line text-sm">
            <li
              v-for="row in registrations.registrations"
              :key="row.id"
              class="flex items-center justify-between gap-3 py-2"
            >
              <span class="min-w-0">
                <span class="font-medium text-navy">{{ row.user.name }}</span>
                <span v-if="row.user.studentProfile" class="ml-2 font-mono text-xs text-slate">{{ row.user.studentProfile.studentNo }}</span>
              </span>
              <span class="flex items-center gap-2">
                <Badge :variant="row.status === 'registered' ? 'success' : 'warning'">
                  {{ row.status === 'registered' ? 'Seat' : 'Waitlist' }}
                </Badge>
                <span v-if="row.promotedAt" class="text-[10px] text-slate">promoted</span>
              </span>
            </li>
          </ul>
        </CardContent>
      </Card>

      <!-- Attendance Summary -->
      <Card>
        <CardContent class="p-6">
          <div class="flex items-center justify-between mb-4">
            <h2 class="text-lg font-semibold text-navy">
              Attendance
            </h2>
            <Badge variant="success">
              {{ events.attendance.length }} checked in
            </Badge>
          </div>

          <div v-if="events.attendance.length === 0" class="text-sm text-slate text-center py-8">
            No attendance records yet
          </div>
          <div v-else class="space-y-2">
            <div
              v-for="record in events.attendance"
              :key="record.id"
              class="flex items-center justify-between py-2 border-b border-line last:border-b-0"
            >
              <div>
                <div class="font-medium text-navy">
                  {{ record.user?.name }}
                </div>
                <div class="text-xs text-slate">
                  {{ record.user?.position }}
                </div>
              </div>
              <div class="text-right">
                <Badge :variant="methodBadgeVariant(record.method)">
                  {{ methodLabel(record.method) }}
                </Badge>
                <div class="text-xs text-slate mt-1">
                  <div>In: {{ formatCheckInTime(record.createdAt) }}</div>
                  <div v-if="record.checkOutAt" class="text-success font-medium">
                    Out: {{ formatCheckInTime(record.checkOutAt) }}
                  </div>
                  <div v-else class="text-slate">
                    Out: —
                  </div>
                </div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
    </template>
  </div>
</template>
