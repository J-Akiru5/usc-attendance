<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth'
import EnrollmentPageHeader from '@/components/enrollment/shell/EnrollmentPageHeader.vue'
import EnrollmentTabs from '@/components/enrollment/shell/EnrollmentTabs.vue'
import EnrollmentAlert from '@/components/enrollment/shell/EnrollmentAlert.vue'
import EnrollmentEmptyState from '@/components/enrollment/shell/EnrollmentEmptyState.vue'
import EnrollmentReadOnlyNotice from '@/components/enrollment/shell/EnrollmentReadOnlyNotice.vue'
import EnrollmentLoadingState from '@/components/enrollment/shell/EnrollmentLoadingState.vue'
import EnrollmentConfirmDialog from '@/components/enrollment/shell/EnrollmentConfirmDialog.vue'
import CurriculumMatrix from '@/components/enrollment/curriculum/CurriculumMatrix.vue'
import CurriculumAddDialog from '@/components/enrollment/curriculum/CurriculumAddDialog.vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import Label from '@/components/ui/Label.vue'
import Select from '@/components/ui/Select.vue'
import {
  TERMS,
  apiStatus,
  enrollmentErrorMessage,
  fetchAllCourses,
  isEnrollmentManager,
  readTermEntries,
  resolveEntryCourse,
  termLabel,
  type AcademicCollege,
  type AcademicProgram,
  type Course,
  type CurriculumColumn,
  type CurriculumEntry,
  type EnrollmentTerm
} from '@/components/enrollment/shell/enrollment-ui'

definePageMeta({ layout: 'dashboard', requiresAuth: true, roles: ['super_admin', 'staff', 'client'] })

const auth = useAuthStore()
const canManage = computed(() => isEnrollmentManager(auth.user))

const colleges = ref<AcademicCollege[]>([])
const courses = ref<Course[]>([])
const selectedProgramId = ref('')
const yearLevel = ref('1')
const columns = ref<CurriculumColumn[]>(TERMS.map(term => ({
  term: term.value,
  entries: [],
  loading: false,
  error: ''
})))

const loadingReference = ref(true)
const referenceError = ref('')
const errorStatus = ref(0)
const catalogError = ref('')
const notice = ref('')
const noticeEl = ref<HTMLElement | null>(null)
const busyId = ref('')

const showAdd = ref(false)
const addTerm = ref<EnrollmentTerm>('first')

const removing = ref<CurriculumEntry | null>(null)
const removeBusy = ref(false)
const removeError = ref('')

let matrixLoadId = 0
let suppressMatrixWatch = false
let bootstrapped = false

const programOptions = computed(() => colleges.value.flatMap(college => college.programs.map(program => ({
  ...program,
  collegeCode: college.code,
  collegeName: college.name
}))))

const selectedProgram = computed<AcademicProgram | null>(() =>
  programOptions.value.find(program => program.id === selectedProgramId.value) ?? null
)

const yearOptions = computed(() => {
  const count = Math.max(1, selectedProgram.value?.yearLevels ?? 1)
  return Array.from({ length: count }, (_, index) => index + 1)
})

const yearUnits = computed(() => columns.value.reduce(
  (yearTotal, column) => yearTotal + column.entries.reduce((sum, entry) => sum + (entry.course?.units ?? 0), 0),
  0
))

const emptyProgramDescription = computed(() => canManage.value
  ? 'Add a college and program in Academic Reference Data, then return here to build its curriculum.'
  : 'No programs are configured yet. A super admin or settings manager can add a college and program in Academic Reference Data.')

function hydrate(entries: CurriculumEntry[]): CurriculumEntry[] {
  return entries.map(entry => ({
    ...entry,
    course: resolveEntryCourse(entry, courses.value)
  }))
}

async function loadCourses() {
  catalogError.value = ''
  try {
    courses.value = await fetchAllCourses('all')
  } catch (err: unknown) {
    catalogError.value = enrollmentErrorMessage(err, 'Could not load the course catalog for the add dialog.')
  }
}

async function loadMatrix() {
  notice.value = ''
  if (!selectedProgram.value) {
    columns.value = TERMS.map(term => ({ term: term.value, entries: [], loading: false, error: '' }))
    return
  }

  const requestId = ++matrixLoadId
  const programId = selectedProgram.value.id
  const level = yearLevel.value
  columns.value = TERMS.map(term => ({ term: term.value, entries: [], loading: true, error: '' }))

  const results = await Promise.all(TERMS.map(async (term): Promise<CurriculumColumn> => {
    try {
      const params = new URLSearchParams({
        programId,
        yearLevel: String(level),
        term: term.value
      })
      const payload = await api.get<unknown>(`/enrollment/curriculum?${params.toString()}`)
      return {
        term: term.value,
        entries: hydrate(readTermEntries(payload, term.value)),
        loading: false,
        error: ''
      }
    } catch (err: unknown) {
      return {
        term: term.value,
        entries: [],
        loading: false,
        error: enrollmentErrorMessage(err, `Could not load ${term.label.toLowerCase()}.`)
      }
    }
  }))

  if (requestId !== matrixLoadId) return
  columns.value = results
}

async function bootstrap() {
  suppressMatrixWatch = true
  loadingReference.value = true
  referenceError.value = ''
  errorStatus.value = 0
  try {
    const payload = await api.get<{ colleges: AcademicCollege[] }>('/reference/academic')
    colleges.value = payload.colleges ?? []
    if (!programOptions.value.some(program => program.id === selectedProgramId.value)) {
      selectedProgramId.value = programOptions.value[0]?.id ?? ''
    }
    const maxYear = Math.max(1, selectedProgram.value?.yearLevels ?? 1)
    if (Number(yearLevel.value) > maxYear) yearLevel.value = '1'
    await loadCourses()
    await loadMatrix()
  } catch (err: unknown) {
    referenceError.value = enrollmentErrorMessage(err, 'Could not load programs.')
    errorStatus.value = apiStatus(err)
  } finally {
    suppressMatrixWatch = false
    loadingReference.value = false
    bootstrapped = true
  }
}

onMounted(bootstrap)

function go(to: string) {
  void navigateTo(to)
}

watch([selectedProgramId, yearLevel], () => {
  if (!bootstrapped || suppressMatrixWatch) return
  const maxYear = selectedProgram.value?.yearLevels ?? 1
  if (Number(yearLevel.value) > maxYear) {
    yearLevel.value = '1'
    return
  }
  loadMatrix()
})

async function showNotice(message: string) {
  notice.value = message
  await nextTick()
  noticeEl.value?.focus()
}

function openAdd(term: EnrollmentTerm) {
  addTerm.value = term
  showAdd.value = true
}

async function onSaved(message: string) {
  showAdd.value = false
  await loadMatrix()
  await showNotice(message)
}

function requestRemove(entry: CurriculumEntry) {
  removeError.value = ''
  removing.value = entry
}

async function confirmRemove() {
  if (!removing.value || removeBusy.value) return
  const entry = removing.value
  const label = entry.course ? `${entry.course.code} — ${entry.course.title}` : 'This course'
  removeBusy.value = true
  removeError.value = ''
  try {
    await api.delete(`/enrollment/curriculum/${entry.id}`)
    removing.value = null
    busyId.value = ''
    await loadMatrix()
    await showNotice(`${label} removed from ${termLabel(entry.term)}.`)
  } catch (err: unknown) {
    removeError.value = enrollmentErrorMessage(err, 'Could not remove the course from the curriculum.')
  } finally {
    removeBusy.value = false
  }
}
</script>

<template>
  <div class="mx-auto max-w-6xl space-y-6">
    <EnrollmentPageHeader
      title="Curriculum"
      description="Which courses belong to each program, year level and term. The block-section enrollment can load this list automatically."
    >
      <template #actions>
        <Button variant="outline" @click="go('/manage/academics')">
          Academic reference
        </Button>
      </template>
    </EnrollmentPageHeader>

    <EnrollmentTabs />

    <EnrollmentAlert v-if="referenceError" variant="error">
      <div class="flex flex-wrap items-center gap-3">
        <span>{{ referenceError }}</span>
        <NuxtLink v-if="errorStatus === 401" to="/login" class="font-semibold underline">
          Go to sign in
        </NuxtLink>
        <Button
          v-else
          variant="outline"
          size="sm"
          @click="bootstrap"
        >
          Try again
        </Button>
      </div>
    </EnrollmentAlert>

    <div v-if="notice" ref="noticeEl" tabindex="-1">
      <EnrollmentAlert variant="success">
        {{ notice }}
      </EnrollmentAlert>
    </div>

    <EnrollmentReadOnlyNotice v-if="!canManage && errorStatus !== 403 && errorStatus !== 401" />

    <Card>
      <CardContent class="space-y-3 pt-6">
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <Label for="curriculum-program">Program</Label>
            <Select
              id="curriculum-program"
              v-model="selectedProgramId"
              :disabled="loadingReference || programOptions.length === 0"
            >
              <option v-if="loadingReference || programOptions.length === 0" value="">
                {{ loadingReference ? 'Loading programs…' : 'No programs available' }}
              </option>
              <optgroup
                v-for="college in colleges"
                :key="college.id"
                :label="`${college.code} — ${college.name}`"
              >
                <option v-for="program in college.programs" :key="program.id" :value="program.id">
                  {{ program.code }} — {{ program.name }}
                </option>
              </optgroup>
            </Select>
          </div>
          <div>
            <Label for="curriculum-year">Year level</Label>
            <Select
              id="curriculum-year"
              v-model="yearLevel"
              :disabled="loadingReference || !selectedProgram"
            >
              <option v-for="year in yearOptions" :key="year" :value="year">
                Year {{ year }}
              </option>
            </Select>
          </div>
        </div>
        <p v-if="selectedProgram" class="text-xs text-slate">
          {{ selectedProgram.code }} · Year {{ yearLevel }} · {{ yearUnits }} total units across the year
        </p>
      </CardContent>
    </Card>

    <EnrollmentAlert v-if="catalogError" variant="info">
      <div class="flex flex-wrap items-center gap-2">
        <span>{{ catalogError }} Curriculum entries that already include course details still display normally.</span>
        <Button variant="outline" size="sm" @click="loadCourses">
          Retry
        </Button>
      </div>
    </EnrollmentAlert>

    <div v-if="loadingReference" class="rounded-xl border border-line bg-paper-panel p-5">
      <EnrollmentLoadingState label="Loading programs and curriculum" :rows="4" />
    </div>

    <EnrollmentEmptyState
      v-else-if="programOptions.length === 0"
      title="No programs to show"
      :description="emptyProgramDescription"
    >
      <template #action>
        <Button variant="gold" @click="go('/manage/academics')">
          Open academic reference
        </Button>
      </template>
    </EnrollmentEmptyState>

    <CurriculumMatrix
      v-else-if="selectedProgram"
      :columns="columns"
      :can-manage="canManage"
      :busy-id="busyId"
      @add="openAdd"
      @remove="requestRemove"
      @retry="loadMatrix"
    />

    <CurriculumAddDialog
      v-if="showAdd && selectedProgram"
      :program="selectedProgram"
      :year-level="Number(yearLevel)"
      :default-term="addTerm"
      :courses="courses"
      :entries="columns.flatMap(column => column.entries)"
      @close="showAdd = false"
      @saved="onSaved"
    />

    <EnrollmentConfirmDialog
      v-if="removing"
      title="Remove this course from the curriculum?"
      :message="`${removing.course?.code ?? 'This course'} — ${removing.course?.title ?? ''} will be removed from ${termLabel(removing.term)} for Year ${yearLevel}. Existing offerings and enrollments are not changed.`"
      confirm-label="Remove from curriculum"
      destructive
      :busy="removeBusy"
      :error="removeError"
      @confirm="confirmRemove"
      @close="removing = null"
    />
  </div>
</template>
