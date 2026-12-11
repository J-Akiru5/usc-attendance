<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth'
import { useDataTable, type DataTableColumn } from '@/composables/useDataTable'
import DataTable from '@/components/DataTable.vue'
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import EnrollmentCreateDialog from '@/components/enrollment/enrollment/EnrollmentCreateDialog.vue'
import EnrollmentPageHeader from '@/components/enrollment/shell/EnrollmentPageHeader.vue'
import EnrollmentReadOnlyNotice from '@/components/enrollment/shell/EnrollmentReadOnlyNotice.vue'
import type { EnrollmentSummary } from '@/components/enrollment/enrollment/utils'
import {
  enrollmentStatusLabel,
  enrollmentStatusVariant,
  enrollmentStudentOf,
  enrollmentStudentProfile,
  formatDate,
  lineCountOf,
  studentNoOf
} from '@/components/enrollment/enrollment/utils'
import type { AcademicCollege, Semester } from '@/components/enrollment/offering/utils'
import { semesterLabel } from '@/components/enrollment/offering/utils'
import { apiErrorMessage, readList } from '@/components/enrollment/offering/api'
import { isEnrollmentManager } from '@/components/enrollment/shell/enrollment-ui'

definePageMeta({ layout: 'dashboard', requiresAuth: true, roles: ['super_admin', 'staff', 'client'] })

const auth = useAuthStore()
const router = useRouter()
const canManage = computed(() => isEnrollmentManager(auth.user))

const columns: DataTableColumn[] = [
  { key: 'student', label: 'Student' },
  { key: 'studentNo', label: 'Student no.' },
  { key: 'program', label: 'Program' },
  { key: 'yearLevel', label: 'Year' },
  { key: 'section', label: 'Section' },
  { key: 'status', label: 'Status' },
  { key: 'totalUnits', label: 'Units' },
  { key: 'lines', label: 'Courses' },
  { key: 'updatedAt', label: 'Updated' },
  { key: 'actions', label: 'Actions', hideable: false }
]

const semesters = ref<Semester[]>([])
const colleges = ref<AcademicCollege[]>([])
const ready = ref(false)
const pageError = ref('')
const notice = ref('')
const createOpen = ref(false)

async function fetchEnrollments(query: Record<string, string>) {
  if (!ready.value) {
    return { rows: [] as EnrollmentSummary[], total: 0, page: 1, pageSize: 25 }
  }
  try {
    const params = new URLSearchParams(query)
    const payload = await api.get<unknown>(`/enrollment/enrollments?${params.toString()}`)
    const list = readList<EnrollmentSummary>(payload, 'enrollments')
    return { rows: list.rows, total: list.total, page: list.page, pageSize: list.pageSize }
  } catch (err: unknown) {
    throw new Error(apiErrorMessage(err, 'load the enrollments'), { cause: err })
  }
}

const table = useDataTable<EnrollmentSummary>({
  resource: 'enrollments',
  columns,
  filters: ['semesterId', 'status', 'programId', 'yearLevel', 'sectionId'],
  fetcher: fetchEnrollments
})

const selectedSemesterId = computed(() => String(table.filterValues.semesterId ?? ''))

const defaultSemesterId = computed(() => {
  if (selectedSemesterId.value) return selectedSemesterId.value
  return semesters.value.find(semester => semester.isCurrent)?.id
    ?? semesters.value.find(semester => semester.status === 'open')?.id
    ?? semesters.value[0]?.id
    ?? ''
})

const programOptions = computed(() => colleges.value.flatMap(college =>
  college.programs.map(program => ({ id: program.id, code: program.code, name: program.name }))
))

const sectionOptions = computed(() => colleges.value.flatMap(college =>
  college.programs.flatMap(program =>
    program.sections
      .filter(section =>
        (!table.filterValues.programId || program.id === table.filterValues.programId)
        && (!table.filterValues.yearLevel || String(section.yearLevel) === table.filterValues.yearLevel)
      )
      .map(section => ({ id: section.id, name: section.name, programCode: program.code }))
  )
))

async function loadSemesters() {
  try {
    const payload = await api.get<unknown>('/enrollment/semesters')
    semesters.value = readList<Semester>(payload, 'semesters').rows
  } catch (err: unknown) {
    pageError.value = apiErrorMessage(err, 'load the semesters')
  }
}

async function loadReference() {
  try {
    const response = await api.get<{ colleges: AcademicCollege[] }>('/reference/academic')
    colleges.value = response.colleges ?? []
  } catch {
    colleges.value = []
  }
}

onMounted(async () => {
  await Promise.all([loadSemesters(), loadReference()])
  ready.value = true
  if (!table.filterValues.semesterId && defaultSemesterId.value) {
    table.setFilter('semesterId', defaultSemesterId.value)
    return
  }
  await table.refresh()
})

function studentOf(row: unknown): EnrollmentSummary {
  return row as EnrollmentSummary
}

function studentName(row: unknown): string {
  return enrollmentStudentOf(studentOf(row))?.name ?? 'Unknown student'
}

function programLabel(row: unknown): string {
  const enrollment = studentOf(row)
  return enrollmentStudentProfile(enrollment)?.programRef?.code
    ?? enrollment.program?.code
    ?? '—'
}

function yearOf(row: unknown): string {
  const enrollment = studentOf(row)
  const year = enrollmentStudentProfile(enrollment)?.yearLevel ?? enrollment.yearLevel
  return year ? `Year ${year}` : '—'
}

function sectionOf(row: unknown): string {
  const enrollment = studentOf(row)
  return enrollment.section?.name ?? enrollmentStudentProfile(enrollment)?.section?.name ?? '—'
}

function openEnrollment(row: unknown) {
  void router.push(`/manage/enrollment/enrollments/${studentOf(row).id}`)
}

function openCreate() {
  createOpen.value = true
  notice.value = ''
}

function onCreated(id: string) {
  createOpen.value = false
  notice.value = 'Enrollment created.'
  if (id) {
    void router.push(`/manage/enrollment/enrollments/${id}`)
  } else {
    void table.refresh()
  }
}

async function exportCsv() {
  try {
    const count = await table.exportCsv('enrollments', (enrollment) => {
      const profile = enrollmentStudentProfile(enrollment)
      const student = enrollmentStudentOf(enrollment)
      return {
        student: student?.name ?? '',
        studentNo: studentNoOf(enrollment),
        program: profile?.programRef?.code ?? enrollment.program?.code ?? '',
        yearLevel: profile?.yearLevel ?? enrollment.yearLevel ?? '',
        section: enrollment.section?.name ?? profile?.section?.name ?? '',
        status: enrollment.status,
        totalUnits: enrollment.totalUnits,
        lines: lineCountOf(enrollment),
        semester: enrollment.semester?.name ?? '',
        updatedAt: enrollment.updatedAt ?? ''
      }
    })
    if (count === 0) pageError.value = 'Nothing to export with the current filters.'
  } catch (err: unknown) {
    pageError.value = apiErrorMessage(err, 'export the enrollments')
  }
}

function saveView(name: string) {
  table.saveView(name).catch((err: unknown) => {
    pageError.value = err instanceof Error ? err.message : 'Could not save the view'
  })
}

const filterInput = 'h-10 rounded-lg border border-line bg-white px-2 text-sm text-ink'
</script>

<template>
  <div class="mx-auto max-w-6xl space-y-4">
    <EnrollmentPageHeader
      title="Term enrollments"
      description="One record per student per semester. Open a record to add or drop courses, override a check, complete the term or drop it with a reason."
    >
      <template #actions>
        <Button v-if="canManage" variant="gold" @click="openCreate">
          New enrollment
        </Button>
      </template>
    </EnrollmentPageHeader>

    <EnrollmentReadOnlyNotice v-if="!canManage" />

    <div v-if="pageError" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
      {{ pageError }}
    </div>
    <div v-if="notice" class="rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm text-success" role="status">
      {{ notice }}
    </div>

    <DataTable
      title="Term enrollments"
      :columns="columns"
      :rows="table.rows.value"
      :total="table.total.value"
      :loading="table.loading.value"
      :error="table.error.value"
      :page="table.page.value"
      :page-count="table.pageCount.value"
      :page-size="table.pageSize.value"
      :sort="String(table.sort.value)"
      :dir="table.dir.value === 'desc' ? 'desc' : 'asc'"
      :q="String(table.q.value)"
      :visible-columns="table.visibleColumns.value"
      :views="table.views.value"
      :has-filters="table.hasFilters.value"
      empty-text="No enrollments match the current filters."
      @update:q="table.q.value = $event"
      @sort="table.toggleSort"
      @page="table.setPage"
      @toggle-column="table.toggleColumn"
      @clear-filters="table.clearFilters"
      @save-view="saveView"
      @apply-view="table.applyView"
      @update-view="table.updateView"
      @delete-view="table.deleteView"
      @export="exportCsv"
    >
      <template #filters>
        <label class="sr-only" for="enrollments-semester">Semester</label>
        <select
          id="enrollments-semester"
          :value="table.filterValues.semesterId"
          :class="filterInput"
          @change="table.setFilter('semesterId', ($event.target as HTMLSelectElement).value)"
        >
          <option value="">
            All semesters
          </option>
          <option v-for="semester in semesters" :key="semester.id" :value="semester.id">
            {{ semesterLabel(semester) }}{{ semester.isCurrent ? ' (current)' : '' }}
          </option>
        </select>

        <label class="sr-only" for="enrollments-status">Status</label>
        <select
          id="enrollments-status"
          :value="table.filterValues.status"
          :class="filterInput"
          @change="table.setFilter('status', ($event.target as HTMLSelectElement).value)"
        >
          <option value="">
            All statuses
          </option>
          <option value="draft">
            Draft
          </option>
          <option value="enrolled">
            Enrolled
          </option>
          <option value="dropped">
            Dropped
          </option>
          <option value="completed">
            Completed
          </option>
          <option value="cancelled">
            Cancelled
          </option>
        </select>

        <label class="sr-only" for="enrollments-program">Program</label>
        <select
          id="enrollments-program"
          :value="table.filterValues.programId"
          :class="filterInput"
          @change="table.setFilter('programId', ($event.target as HTMLSelectElement).value)"
        >
          <option value="">
            All programs
          </option>
          <option v-for="program in programOptions" :key="program.id" :value="program.id">
            {{ program.code }}
          </option>
        </select>

        <label class="sr-only" for="enrollments-year">Year</label>
        <select
          id="enrollments-year"
          :value="table.filterValues.yearLevel"
          :class="filterInput"
          @change="table.setFilter('yearLevel', ($event.target as HTMLSelectElement).value)"
        >
          <option value="">
            All years
          </option>
          <option v-for="year in [1, 2, 3, 4, 5, 6]" :key="year" :value="String(year)">
            Year {{ year }}
          </option>
        </select>

        <label class="sr-only" for="enrollments-section">Section</label>
        <select
          id="enrollments-section"
          :value="table.filterValues.sectionId"
          :class="filterInput"
          @change="table.setFilter('sectionId', ($event.target as HTMLSelectElement).value)"
        >
          <option value="">
            All sections
          </option>
          <option v-for="section in sectionOptions" :key="section.id" :value="section.id">
            {{ section.programCode }} {{ section.name }}
          </option>
        </select>
      </template>

      <template #cell-student="{ row }">
        <NuxtLink :to="`/manage/enrollment/enrollments/${studentOf(row).id}`" class="font-medium text-navy hover:underline">
          {{ studentName(row) }}
        </NuxtLink>
        <div class="text-xs text-slate">
          {{ studentOf(row).semester ? semesterLabel(studentOf(row).semester) : '—' }}
        </div>
      </template>
      <template #cell-studentNo="{ row }">
        <span class="font-mono text-xs text-slate">{{ studentNoOf(studentOf(row)) || '—' }}</span>
      </template>
      <template #cell-program="{ row }">
        <span class="text-slate">{{ programLabel(row) }}</span>
      </template>
      <template #cell-yearLevel="{ row }">
        <span class="text-slate">{{ yearOf(row) }}</span>
      </template>
      <template #cell-section="{ row }">
        <span class="text-slate">{{ sectionOf(row) }}</span>
      </template>
      <template #cell-status="{ row }">
        <Badge :variant="enrollmentStatusVariant(studentOf(row).status)">
          {{ enrollmentStatusLabel(studentOf(row).status) }}
        </Badge>
      </template>
      <template #cell-totalUnits="{ row }">
        <span class="text-slate">{{ studentOf(row).totalUnits }} unit{{ studentOf(row).totalUnits === 1 ? '' : 's' }}</span>
      </template>
      <template #cell-lines="{ row }">
        <span class="text-slate">{{ lineCountOf(studentOf(row)) }}</span>
      </template>
      <template #cell-updatedAt="{ row }">
        <span class="text-slate">{{ formatDate(studentOf(row).updatedAt) }}</span>
      </template>
      <template #cell-actions="{ row }">
        <span class="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            :aria-label="`Open enrollment for ${studentName(row)}`"
            @click="openEnrollment(row)"
          >
            Open
          </Button>
        </span>
      </template>
    </DataTable>

    <EnrollmentCreateDialog
      :open="createOpen"
      :semesters="semesters"
      :colleges="colleges"
      :default-semester-id="defaultSemesterId"
      @close="createOpen = false"
      @created="onCreated"
    />
  </div>
</template>
