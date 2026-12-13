<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth'
import EnrollmentPageHeader from '@/components/enrollment/shell/EnrollmentPageHeader.vue'
import EnrollmentTabs from '@/components/enrollment/shell/EnrollmentTabs.vue'
import EnrollmentAlert from '@/components/enrollment/shell/EnrollmentAlert.vue'
import EnrollmentEmptyState from '@/components/enrollment/shell/EnrollmentEmptyState.vue'
import EnrollmentReadOnlyNotice from '@/components/enrollment/shell/EnrollmentReadOnlyNotice.vue'
import EnrollmentConfirmDialog from '@/components/enrollment/shell/EnrollmentConfirmDialog.vue'
import CourseList from '@/components/enrollment/course/CourseList.vue'
import CourseFormDialog from '@/components/enrollment/course/CourseFormDialog.vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import Input from '@/components/ui/Input.vue'
import Label from '@/components/ui/Label.vue'
import Select from '@/components/ui/Select.vue'
import {
  apiStatus,
  enrollmentErrorMessage,
  fetchAllCourses,
  isEnrollmentManager,
  readList,
  readTotal,
  type AcademicCollege,
  type Course,
  type CourseCollege
} from '@/components/enrollment/shell/enrollment-ui'

definePageMeta({ layout: 'dashboard', requiresAuth: true, roles: ['super_admin', 'staff', 'client'] })

const auth = useAuthStore()
const canManage = computed(() => isEnrollmentManager(auth.user))

const PAGE_SIZE = 25

const courses = ref<Course[]>([])
const catalog = ref<Course[]>([])
const colleges = ref<AcademicCollege[]>([])
const referenceError = ref('')
const catalogError = ref('')
const loading = ref(true)
const error = ref('')
const errorStatus = ref(0)
const notice = ref('')
const noticeEl = ref<HTMLElement | null>(null)

const search = ref('')
const collegeId = ref('')
const statusFilter = ref('active')
const page = ref(1)
const total = ref(0)

const showForm = ref(false)
const editingCourse = ref<Course | null>(null)
const restoringId = ref('')

const archiving = ref<Course | null>(null)
const archiveBusy = ref(false)
const archiveError = ref('')

const collegeOptions = computed<CourseCollege[]>(() => colleges.value.map(college => ({
  id: college.id,
  code: college.code,
  name: college.name
})))

const hasFilters = computed(() => search.value.trim() !== '' || collegeId.value !== '' || statusFilter.value !== 'all')
const emptyDescription = computed(() => {
  if (hasFilters.value) return 'Try a different search or college, or include archived courses.'
  if (canManage.value) return 'Add the first course, then place it in a program curriculum.'
  return 'The catalog is empty. A super admin or settings manager can add the first course.'
})
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / PAGE_SIZE)))
const resultStart = computed(() => total.value === 0 ? 0 : (page.value - 1) * PAGE_SIZE + 1)
const resultEnd = computed(() => Math.min(page.value * PAGE_SIZE, total.value))

let courseLoadId = 0
let filterTimer: ReturnType<typeof setTimeout> | null = null

async function loadReference() {
  referenceError.value = ''
  try {
    const payload = await api.get<{ colleges: AcademicCollege[] }>('/reference/academic')
    colleges.value = payload.colleges ?? []
  } catch (err: unknown) {
    referenceError.value = enrollmentErrorMessage(err, 'Could not load colleges.')
  }
}

async function loadCatalog() {
  catalogError.value = ''
  try {
    catalog.value = await fetchAllCourses('all')
  } catch (err: unknown) {
    // The catalog feeds the prerequisite picker; the list below still works.
    catalog.value = []
    catalogError.value = enrollmentErrorMessage(err, 'Could not load the full course list for the prerequisite picker.')
  }
}

function applyLocalFilters(rows: Course[]): Course[] {
  const query = search.value.trim().toLowerCase()
  return rows.filter((course) => {
    if (query && !`${course.code} ${course.title}`.toLowerCase().includes(query)) return false
    if (collegeId.value && course.collegeId !== collegeId.value && course.college?.id !== collegeId.value) return false
    if (statusFilter.value === 'active' && course.archived) return false
    if (statusFilter.value === 'archived' && !course.archived) return false
    return true
  })
}

async function loadCourses() {
  const requestId = ++courseLoadId
  loading.value = true
  error.value = ''
  errorStatus.value = 0
  notice.value = ''

  try {
    const params = new URLSearchParams()
    if (search.value.trim()) params.set('q', search.value.trim())
    if (collegeId.value) params.set('collegeId', collegeId.value)
    if (statusFilter.value === 'archived') params.set('archived', 'true')
    else if (statusFilter.value === 'active') params.set('archived', 'false')
    else params.set('archived', 'all')
    params.set('page', String(page.value))
    params.set('pageSize', String(PAGE_SIZE))

    const payload = await api.get<unknown>(`/enrollment/courses?${params.toString()}`)
    if (requestId !== courseLoadId) return

    let rows = readList<Course>(payload, 'courses')
    let reportedTotal = readTotal(payload, rows.length)

    const serverPaged = payload !== null
      && typeof payload === 'object'
      && !Array.isArray(payload)
      && typeof (payload as Record<string, unknown>).page === 'number'

    if (!serverPaged) {
      if (Array.isArray(payload) || rows.length > PAGE_SIZE) {
        rows = applyLocalFilters(rows)
        reportedTotal = rows.length
        rows = rows.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE)
      } else {
        reportedTotal = rows.length
      }
    }

    courses.value = rows
    total.value = reportedTotal

    const lastPage = Math.max(1, Math.ceil(reportedTotal / PAGE_SIZE))
    if (page.value > lastPage) {
      page.value = lastPage
      void loadCourses()
    }
  } catch (err: unknown) {
    if (requestId !== courseLoadId) return
    error.value = enrollmentErrorMessage(err, 'Could not load the course catalog.')
    errorStatus.value = apiStatus(err)
  } finally {
    if (requestId === courseLoadId) loading.value = false
  }
}

onMounted(() => {
  loadReference()
  loadCatalog()
  loadCourses()
})

watch([search, collegeId, statusFilter], () => {
  if (filterTimer) clearTimeout(filterTimer)
  filterTimer = setTimeout(() => {
    page.value = 1
    loadCourses()
  }, 250)
})

onBeforeUnmount(() => {
  if (filterTimer) clearTimeout(filterTimer)
})

function setPage(next: number) {
  if (next < 1 || next > pageCount.value || next === page.value) return
  page.value = next
  loadCourses()
}

function clearFilters() {
  search.value = ''
  collegeId.value = ''
  statusFilter.value = 'active'
  page.value = 1
}

async function showNotice(message: string) {
  notice.value = message
  await nextTick()
  noticeEl.value?.focus()
}

function openCreate() {
  editingCourse.value = null
  showForm.value = true
}

function openEdit(course: Course) {
  editingCourse.value = course
  showForm.value = true
}

async function refreshAfterWrite() {
  await Promise.all([loadCourses(), loadCatalog()])
}

async function onSaved(message: string) {
  showForm.value = false
  editingCourse.value = null
  await refreshAfterWrite()
  await showNotice(message)
}

function requestArchive(course: Course) {
  archiveError.value = ''
  archiving.value = course
}

async function confirmArchive() {
  if (!archiving.value || archiveBusy.value) return
  const target = archiving.value
  archiveBusy.value = true
  archiveError.value = ''
  try {
    await api.patch(`/enrollment/courses/${target.id}`, { archived: true })
    archiving.value = null
    await refreshAfterWrite()
    await showNotice(`${target.code} archived. It stays in existing enrollments and curriculum.`)
  } catch (err: unknown) {
    archiveError.value = enrollmentErrorMessage(err, 'Could not archive the course.')
  } finally {
    archiveBusy.value = false
  }
}

async function restore(course: Course) {
  if (restoringId.value) return
  restoringId.value = course.id
  error.value = ''
  try {
    await api.patch(`/enrollment/courses/${course.id}`, { archived: false })
    await refreshAfterWrite()
    await showNotice(`${course.code} restored to the active catalog.`)
  } catch (err: unknown) {
    error.value = enrollmentErrorMessage(err, 'Could not restore the course.')
    errorStatus.value = apiStatus(err)
  } finally {
    restoringId.value = ''
  }
}
</script>

<template>
  <div class="mx-auto max-w-6xl space-y-6">
    <EnrollmentPageHeader
      title="Courses"
      description="The campus course catalog. Codes are unique; a course can belong to one college or stay open to every program."
    >
      <template #actions>
        <Button v-if="canManage" variant="gold" @click="openCreate">
          New course
        </Button>
      </template>
    </EnrollmentPageHeader>

    <EnrollmentTabs />

    <EnrollmentAlert v-if="error" variant="error">
      <div class="flex flex-wrap items-center gap-3">
        <span>{{ error }}</span>
        <NuxtLink v-if="errorStatus === 401" to="/login" class="font-semibold underline">
          Go to sign in
        </NuxtLink>
        <Button
          v-else
          variant="outline"
          size="sm"
          @click="loadCourses"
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
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div class="sm:col-span-2">
            <Label for="course-search">Search courses</Label>
            <Input
              id="course-search"
              v-model="search"
              type="search"
              placeholder="Code or title"
              autocomplete="off"
            />
          </div>
          <div>
            <Label for="course-college">College</Label>
            <Select id="course-college" v-model="collegeId">
              <option value="">
                All colleges
              </option>
              <option v-for="college in collegeOptions" :key="college.id" :value="college.id">
                {{ college.code }} — {{ college.name }}
              </option>
            </Select>
          </div>
          <div>
            <Label for="course-status">Status</Label>
            <Select id="course-status" v-model="statusFilter">
              <option value="active">
                Active only
              </option>
              <option value="archived">
                Archived only
              </option>
              <option value="all">
                All courses
              </option>
            </Select>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2">
          <p class="text-xs text-slate" role="status">
            {{ total }} {{ total === 1 ? 'course' : 'courses' }} in this view
          </p>
          <Button
            v-if="hasFilters"
            variant="ghost"
            size="sm"
            @click="clearFilters"
          >
            Clear filters
          </Button>
        </div>

        <EnrollmentAlert v-if="referenceError" variant="error">
          <div class="flex flex-wrap items-center gap-2">
            <span>{{ referenceError }} The college filter and picker are unavailable until this loads.</span>
            <Button variant="outline" size="sm" @click="loadReference">
              Retry
            </Button>
          </div>
        </EnrollmentAlert>

        <EnrollmentAlert v-if="catalogError" variant="info">
          <div class="flex flex-wrap items-center gap-2">
            <span>{{ catalogError }}</span>
            <Button variant="outline" size="sm" @click="loadCatalog">
              Retry
            </Button>
          </div>
        </EnrollmentAlert>
      </CardContent>
    </Card>

    <CourseList
      v-if="loading || courses.length > 0"
      :courses="courses"
      :loading="loading"
      :can-manage="canManage"
      :busy-id="restoringId"
      @edit="openEdit"
      @archive="requestArchive"
      @restore="restore"
    />

    <EnrollmentEmptyState
      v-else-if="!error"
      :title="hasFilters ? 'No courses match these filters' : 'No courses yet'"
      :description="emptyDescription"
    >
      <template #action>
        <Button v-if="hasFilters" variant="outline" @click="clearFilters">
          Clear filters
        </Button>
        <Button v-else-if="canManage" variant="gold" @click="openCreate">
          Create the first course
        </Button>
      </template>
    </EnrollmentEmptyState>

    <div
      v-if="total > PAGE_SIZE"
      class="flex flex-wrap items-center justify-between gap-2 text-xs text-slate"
    >
      <span>{{ resultStart }}–{{ resultEnd }} of {{ total }}</span>
      <div class="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          :disabled="page <= 1 || loading"
          @click="setPage(page - 1)"
        >
          Previous
        </Button>
        <span>Page {{ page }} of {{ pageCount }}</span>
        <Button
          variant="outline"
          size="sm"
          :disabled="page >= pageCount || loading"
          @click="setPage(page + 1)"
        >
          Next
        </Button>
      </div>
    </div>

    <CourseFormDialog
      v-if="showForm"
      :course="editingCourse"
      :courses="catalog"
      :colleges="collegeOptions"
      @close="showForm = false"
      @saved="onSaved"
    />

    <EnrollmentConfirmDialog
      v-if="archiving"
      title="Archive this course?"
      :message="`${archiving.code} — ${archiving.title} will leave the active catalog and cannot be added to new curriculum entries or offerings. Existing records keep their history.`"
      confirm-label="Archive course"
      destructive
      :busy="archiveBusy"
      :error="archiveError"
      @confirm="confirmArchive"
      @close="archiving = null"
    />
  </div>
</template>
