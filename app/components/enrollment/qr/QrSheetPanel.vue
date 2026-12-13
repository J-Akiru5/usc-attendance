<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { api, getSupabaseClient } from '@/lib/api'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import Button from '@/components/ui/Button.vue'
import Label from '@/components/ui/Label.vue'

/**
 * QR sheet generator (D-ENR-07, T-0024).
 *
 * A manager picks a semester/section/course and previews the printable Letter
 * PDF (3 × 8 labels); a single student can be exported as a PNG for a desk
 * reprint. The sheet contains name, student number, placement, QR and the line
 * "USC Student ID — scan in the portal" — never contact details or fines.
 *
 * The download is fetched with the officer's bearer token because a plain
 * `<a href>` would not carry it; the blob URL lives only for this page view.
 */
interface SemesterOption {
  id: string
  name: string
  academicYear: string | null
  term: string | null
  isCurrent: boolean
  status: string
}

interface SectionOption {
  id: string
  name: string
  yearLevel: number
  programCode: string
}

interface CourseOption { id: string, code: string, title: string }

interface StudentOption {
  id: string
  name: string
  studentProfile: { studentNo: string | null } | null
}

interface AcademicCollege {
  code: string
  programs: Array<{
    code: string
    sections: Array<{ id: string, name: string, yearLevel: number }>
  }>
}

const semesters = ref<SemesterOption[]>([])
const sections = ref<SectionOption[]>([])
const courses = ref<CourseOption[]>([])

const semesterId = ref('')
const sectionId = ref('')
const courseId = ref('')

const loading = ref(true)
const busy = ref('')
const error = ref('')
const notice = ref('')

const previewUrl = ref('')
const previewCount = ref(0)
const previewSkipped = ref(0)

const studentQuery = ref('')
const studentResults = ref<StudentOption[]>([])
const studentBusy = ref(false)
const singleUrl = ref('')
const singleName = ref('')

const sheetDescription = computed(() => {
  const parts: string[] = []
  const semester = semesters.value.find(row => row.id === semesterId.value)
  if (semester) parts.push(semesterLabel(semester))
  const section = sections.value.find(row => row.id === sectionId.value)
  if (section) parts.push(`${section.programCode} ${section.name}`)
  const course = courses.value.find(row => row.id === courseId.value)
  if (course) parts.push(`${course.code} — ${course.title}`)
  return parts.length > 0 ? parts.join(' · ') : 'All active students (narrow this if the campus is large)'
})

function semesterLabel(semester: SemesterOption): string {
  if (semester.academicYear || semester.term) {
    return [semester.academicYear, semester.term].filter(Boolean).join(' — ')
  }
  return semester.name
}

function releasePreview() {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = ''
}

function releaseSingle() {
  if (singleUrl.value) URL.revokeObjectURL(singleUrl.value)
  singleUrl.value = ''
  singleName.value = ''
}

async function authedFetch(path: string): Promise<Response> {
  const client = getSupabaseClient()
  const session = client ? (await client.auth.getSession()).data.session : null
  return fetch(path, {
    headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
    cache: 'no-store'
  })
}

async function errorFrom(response: Response): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null
  return body?.error || `Request failed (${response.status})`
}

async function loadReference() {
  loading.value = true
  error.value = ''
  try {
    const semestersRes = await api.get<{ semesters: SemesterOption[] }>('/enrollment/semesters')
    semesters.value = semestersRes.semesters
    // Default to no semester filter: a section sheet should include every
    // active student in the section even before an enrollment backfill. The
    // route still uses the current term when a course is picked without one.
    semesterId.value = ''

    const academic = await api.get<{ colleges: AcademicCollege[] }>('/reference/academic')
    sections.value = academic.colleges
      .flatMap(college => college.programs.flatMap(program =>
        program.sections.map(section => ({
          id: section.id,
          name: section.name,
          yearLevel: section.yearLevel,
          programCode: program.code
        }))
      ))
      .sort((a, b) =>
        a.programCode.localeCompare(b.programCode)
        || a.yearLevel - b.yearLevel
        || a.name.localeCompare(b.name)
      )

    // The course catalog ships in a later milestone; the sheet still works
    // without it, so a missing/forbidden route is not an error here.
    try {
      const courseRes = await api.get<{ courses: CourseOption[] }>('/enrollment/courses?pageSize=200')
      courses.value = Array.isArray(courseRes.courses) ? courseRes.courses : []
    } catch {
      courses.value = []
    }
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : 'Could not load the sheet filters'
  } finally {
    loading.value = false
  }
}

function sheetQuery(): string {
  const params = new URLSearchParams({ format: 'pdf' })
  if (semesterId.value) params.set('semesterId', semesterId.value)
  if (sectionId.value) params.set('sectionId', sectionId.value)
  if (courseId.value) params.set('courseId', courseId.value)
  return params.toString()
}

async function generateSheet() {
  busy.value = 'pdf'
  error.value = ''
  notice.value = ''
  releasePreview()
  try {
    const response = await authedFetch(`/api/enrollment/qr-sheet?${sheetQuery()}`)
    if (!response.ok) throw new Error(await errorFrom(response))
    const blob = await response.blob()
    previewCount.value = Number(response.headers.get('X-Qr-Sheet-Count') ?? 0)
    previewSkipped.value = Number(response.headers.get('X-Qr-Sheet-Skipped-Revoked') ?? 0)
    previewUrl.value = URL.createObjectURL(blob)
    notice.value = `Sheet ready: ${previewCount.value} label${previewCount.value === 1 ? '' : 's'} for ${sheetDescription.value}.`
      + (previewSkipped.value > 0
        ? ` ${previewSkipped.value} revoked QR${previewSkipped.value === 1 ? ' was' : 's were'} skipped.`
        : '')
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : 'Could not generate the QR sheet'
  } finally {
    busy.value = ''
  }
}

async function searchStudents() {
  const query = studentQuery.value.trim()
  studentResults.value = []
  error.value = ''
  notice.value = ''
  if (query.length < 2) {
    error.value = 'Type at least two characters of a name or student number.'
    return
  }
  studentBusy.value = true
  try {
    const res = await api.get<{ students: StudentOption[] }>(
      `/enrollment/students?q=${encodeURIComponent(query)}&pageSize=20`
    )
    studentResults.value = res.students.filter(student => !!student.studentProfile)
    if (studentResults.value.length === 0) notice.value = 'No student matched that search.'
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : 'Could not search students'
  } finally {
    studentBusy.value = false
  }
}

async function loadSingleQr(student: StudentOption) {
  busy.value = student.id
  error.value = ''
  notice.value = ''
  releaseSingle()
  try {
    const response = await authedFetch(
      `/api/enrollment/qr-sheet?format=png&studentId=${encodeURIComponent(student.id)}`
    )
    if (!response.ok) throw new Error(await errorFrom(response))
    const blob = await response.blob()
    singleUrl.value = URL.createObjectURL(blob)
    singleName.value = student.name
    notice.value = `QR ready for ${student.name}.`
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : 'Could not generate the QR'
  } finally {
    busy.value = ''
  }
}

onMounted(loadReference)
onUnmounted(() => {
  releasePreview()
  releaseSingle()
})
</script>

<template>
  <div class="space-y-4">
    <Card>
      <CardContent class="space-y-3 p-4">
        <div>
          <h2 class="text-sm font-bold uppercase tracking-wide text-slate">
            Printable QR sheet
          </h2>
          <p class="text-xs text-slate">
            Letter PDF, 3 × 8 labels. Each label has the student's name, number, program/year/section,
            QR and “USC Student ID — scan in the portal”. No contact details or fines.
          </p>
        </div>

        <p v-if="loading" class="text-sm text-slate">
          Loading filters…
        </p>

        <div v-else class="grid gap-3 sm:grid-cols-3">
          <div class="space-y-1">
            <Label for="qr-sheet-semester">
              Semester
            </Label>
            <select id="qr-sheet-semester" v-model="semesterId" class="w-full rounded-lg border border-line px-3 py-2 text-sm text-ink">
              <option value="">
                Any semester
              </option>
              <option v-for="semester in semesters" :key="semester.id" :value="semester.id">
                {{ semesterLabel(semester) }}{{ semester.isCurrent ? ' (current)' : '' }}
              </option>
            </select>
          </div>
          <div class="space-y-1">
            <Label for="qr-sheet-section">
              Section
            </Label>
            <select id="qr-sheet-section" v-model="sectionId" class="w-full rounded-lg border border-line px-3 py-2 text-sm text-ink">
              <option value="">
                Any section
              </option>
              <option v-for="section in sections" :key="section.id" :value="section.id">
                {{ section.programCode }} {{ section.name }} (Year {{ section.yearLevel }})
              </option>
            </select>
          </div>
          <div class="space-y-1">
            <Label for="qr-sheet-course">
              Course
            </Label>
            <select id="qr-sheet-course" v-model="courseId" class="w-full rounded-lg border border-line px-3 py-2 text-sm text-ink">
              <option value="">
                Any course
              </option>
              <option v-for="course in courses" :key="course.id" :value="course.id">
                {{ course.code }} — {{ course.title }}
              </option>
            </select>
          </div>
        </div>

        <p class="text-xs text-slate">
          {{ sheetDescription }}
        </p>

        <p v-if="error" role="alert" class="rounded-lg border-l-4 border-danger bg-danger/10 px-3 py-2 text-xs font-semibold text-danger">
          {{ error }}
        </p>
        <p v-if="notice" role="status" class="rounded-lg border-l-4 border-success bg-success/10 px-3 py-2 text-xs font-semibold text-success">
          {{ notice }}
        </p>

        <div class="flex flex-wrap items-center gap-2">
          <Button :disabled="!!busy" @click="generateSheet">
            {{ busy === 'pdf' ? 'Generating…' : 'Generate QR sheet' }}
          </Button>
          <a
            v-if="previewUrl"
            :href="previewUrl"
            download="student-qr-sheet.pdf"
            class="inline-flex h-10 items-center rounded-lg border border-line px-4 text-sm font-medium text-ink hover:bg-paper"
          >
            Download PDF
          </a>
          <a
            v-if="previewUrl"
            :href="previewUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex h-10 items-center px-2 text-sm font-semibold text-navy hover:underline"
          >
            Open in a new tab
          </a>
        </div>

        <div v-if="previewUrl" class="overflow-hidden rounded-lg border border-line bg-white">
          <iframe
            :src="previewUrl"
            title="QR sheet PDF preview"
            class="h-[520px] w-full"
          />
        </div>
      </CardContent>
    </Card>

    <Card>
      <CardContent class="space-y-3 p-4">
        <div>
          <h2 class="text-sm font-bold uppercase tracking-wide text-slate">
            Single student QR (PNG)
          </h2>
          <p class="text-xs text-slate">
            For a desk reprint. A revoked QR is refused here — regenerate it on the student record first.
          </p>
        </div>

        <form class="flex gap-2" @submit.prevent="searchStudents">
          <label for="qr-student-search" class="sr-only">Search a student</label>
          <input
            id="qr-student-search"
            v-model="studentQuery"
            type="search"
            class="min-w-0 flex-1 rounded-lg border border-line px-3 py-2 text-sm text-ink"
            placeholder="Name or student number"
          >
          <Button type="submit" :disabled="studentBusy">
            {{ studentBusy ? 'Searching…' : 'Search' }}
          </Button>
        </form>

        <ul v-if="studentResults.length > 0" class="divide-y divide-line">
          <li v-for="student in studentResults" :key="student.id" class="flex items-center gap-3 py-2">
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-semibold text-navy">
                {{ student.name }}
              </p>
              <p class="font-mono text-xs text-slate">
                {{ student.studentProfile?.studentNo || 'No student number' }}
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              :disabled="!!busy"
              @click="loadSingleQr(student)"
            >
              {{ busy === student.id ? 'Preparing…' : 'QR PNG' }}
            </Button>
          </li>
        </ul>

        <div v-if="singleUrl" class="flex flex-wrap items-center gap-3">
          <img
            :src="singleUrl"
            :alt="`Student ID QR for ${singleName}`"
            class="h-40 w-40 rounded-lg border border-line bg-white p-2"
          >
          <a
            :href="singleUrl"
            download="student-qr.png"
            class="inline-flex h-10 items-center rounded-lg border border-line px-4 text-sm font-medium text-ink hover:bg-paper"
          >
            Download PNG
          </a>
        </div>
      </CardContent>
    </Card>
  </div>
</template>
