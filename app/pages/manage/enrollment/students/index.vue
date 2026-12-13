<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth'
import { useDataTable, type DataTableColumn } from '@/composables/useDataTable'
import DataTable from '@/components/DataTable.vue'
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import EnrollmentPageHeader from '@/components/enrollment/shell/EnrollmentPageHeader.vue'
import StudentCreateDialog from '@/components/enrollment/student/StudentCreateDialog.vue'
import type { AcademicCollege } from '@/components/enrollment/offering/utils'
import { apiErrorMessage, readList } from '@/components/enrollment/offering/api'
import { isEnrollmentManager } from '@/components/enrollment/shell/enrollment-ui'
import type { StudentCreatePayload, StudentRow } from '@/components/enrollment/student/utils'
import {
  STUDENT_STATUS_TABS,
  profileOf,
  statusOf,
  studentNoOf,
  studentStatusLabel,
  studentStatusVariant,
  studentTypeLabel,
  typeOf
} from '@/components/enrollment/student/utils'

definePageMeta({ layout: 'dashboard', requiresAuth: true, roles: ['super_admin', 'staff', 'client'] })

const router = useRouter()
const auth = useAuthStore()

const canCreateStudent = computed(() =>
  isEnrollmentManager(auth.user) || auth.user?.role === 'staff'
)

const columns: DataTableColumn[] = [
  { key: 'name', label: 'Student' },
  { key: 'studentNo', label: 'Student no.' },
  { key: 'program', label: 'Program' },
  { key: 'yearLevel', label: 'Year' },
  { key: 'section', label: 'Section' },
  { key: 'type', label: 'Type' },
  { key: 'status', label: 'Status' },
  { key: 'actions', label: 'Actions', hideable: false }
]

const colleges = ref<AcademicCollege[]>([])
const referenceError = ref('')

const createDialogOpen = ref(false)
const createBusy = ref(false)
const createError = ref('')
const createNotice = ref('')

interface CreatedStudent {
  id: string
  studentNo: string
  name: string
  email: string
}

async function fetchStudents(query: Record<string, string>) {
  const status = query.status ?? ''
  const alumni = status === 'graduated'
  const params = new URLSearchParams(query)
  if (alumni) {
    params.delete('status')
    params.delete('sort')
    params.delete('dir')
  }
  try {
    const endpoint = alumni ? '/enrollment/alumni' : '/enrollment/students'
    const payload = await api.get<unknown>(`${endpoint}?${params.toString()}`)
    const list = readList<StudentRow>(payload, alumni ? 'alumni' : 'students', 'students')
    return { rows: list.rows, total: list.total, page: list.page, pageSize: list.pageSize }
  } catch (err: unknown) {
    throw new Error(apiErrorMessage(err, 'load the student list'), { cause: err })
  }
}

const table = useDataTable<StudentRow>({
  resource: 'enrollment-students',
  columns,
  filters: ['status', 'collegeId', 'programId', 'yearLevel', 'sectionId', 'studentType', 'graduationYear'],
  fetcher: fetchStudents
})

const activeTabKey = computed(() => {
  const value = String(table.filterValues.status ?? '')
  return STUDENT_STATUS_TABS.some(tab => tab.key === value) ? value : ''
})

const activeTab = computed(() =>
  STUDENT_STATUS_TABS.find(tab => tab.key === activeTabKey.value) ?? STUDENT_STATUS_TABS[0]
)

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

function tabId(key: string): string {
  return `student-tab-${key || 'all'}`
}

function selectTab(key: string) {
  table.setFilter('status', key)
  if (key !== 'graduated' && table.filterValues.graduationYear) {
    table.setFilter('graduationYear', '')
  }
  if (key === 'graduated') {
    for (const filter of ['yearLevel', 'sectionId', 'studentType']) {
      if (table.filterValues[filter]) table.setFilter(filter, '')
    }
  }
}

function onTabKeydown(event: KeyboardEvent, index: number) {
  let next = index
  if (event.key === 'ArrowRight') next = (index + 1) % STUDENT_STATUS_TABS.length
  else if (event.key === 'ArrowLeft') next = (index - 1 + STUDENT_STATUS_TABS.length) % STUDENT_STATUS_TABS.length
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = STUDENT_STATUS_TABS.length - 1
  else return
  event.preventDefault()
  const tab = STUDENT_STATUS_TABS[next]
  if (!tab) return
  selectTab(tab.key)
  void nextTick(() => document.getElementById(tabId(tab.key))?.focus())
}

onMounted(async () => {
  if (table.filterValues.status && !STUDENT_STATUS_TABS.some(tab => tab.key === table.filterValues.status)) {
    table.setFilter('status', '')
  }
  try {
    const response = await api.get<{ colleges: AcademicCollege[] }>('/reference/academic')
    colleges.value = response.colleges ?? []
  } catch (err: unknown) {
    referenceError.value = apiErrorMessage(err, 'load the academic filters')
  }
})

function studentOf(row: unknown): StudentRow {
  return row as StudentRow
}

function programOf(row: unknown): string {
  const profile = profileOf(studentOf(row))
  return profile?.programRef?.code ?? profile?.programRef?.name ?? '—'
}

function yearOf(row: unknown): string {
  const year = profileOf(studentOf(row))?.yearLevel
  return year ? `Year ${year}` : '—'
}

function sectionOf(row: unknown): string {
  return profileOf(studentOf(row))?.section?.name ?? '—'
}

function openStudent(row: unknown) {
  void router.push(`/manage/enrollment/students/${studentOf(row).id}`)
}

async function exportCsv() {
  try {
    const count = await table.exportCsv('enrollment-students', (student) => {
      const profile = profileOf(student)
      return {
        name: student.name,
        studentNo: studentNoOf(student),
        college: profile?.college?.code ?? '',
        program: profile?.programRef?.code ?? '',
        yearLevel: profile?.yearLevel ?? '',
        section: profile?.section?.name ?? '',
        type: studentTypeLabel(typeOf(student)),
        status: studentStatusLabel(statusOf(student)),
        email: student.email ?? ''
      }
    })
    if (count === 0) referenceError.value = 'Nothing to export with the current filters.'
  } catch (err: unknown) {
    referenceError.value = apiErrorMessage(err, 'export the students')
  }
}

function saveView(name: string) {
  table.saveView(name).catch((err: unknown) => {
    referenceError.value = err instanceof Error ? err.message : 'Could not save the view'
  })
}

function openCreateStudent() {
  createError.value = ''
  createNotice.value = ''
  createDialogOpen.value = true
}

async function createStudent(payload: StudentCreatePayload) {
  if (createBusy.value) return
  createBusy.value = true
  createError.value = ''
  try {
    const created = await api.post<CreatedStudent>('/enrollment/students', payload)
    createDialogOpen.value = false
    createNotice.value = `${created.name} (${created.studentNo}) was added to the student list.`
    await table.refresh()
  } catch (err: unknown) {
    createError.value = apiErrorMessage(err, 'create the student')
  } finally {
    createBusy.value = false
  }
}

const filterInput = 'h-10 rounded-lg border border-line bg-white px-2 text-sm text-ink'
</script>

<template>
  <div class="mx-auto max-w-6xl space-y-4">
    <EnrollmentPageHeader
      title="Students"
      description="The canonical student list used by enrollment, events, attendance, fines and clearance. Graduated students appear under Alumni; transferees carry their previous-school credits."
    >
      <template #actions>
        <Button v-if="canCreateStudent" variant="gold" @click="openCreateStudent">
          New student
        </Button>
      </template>
    </EnrollmentPageHeader>

    <div v-if="referenceError" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
      {{ referenceError }}
    </div>

    <div v-if="createNotice" class="rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm text-success" role="status">
      {{ createNotice }}
    </div>

    <div class="flex flex-wrap gap-1 border-b border-line" role="tablist" aria-label="Filter students by status">
      <button
        v-for="(tab, index) in STUDENT_STATUS_TABS"
        :id="tabId(tab.key)"
        :key="tab.key"
        type="button"
        role="tab"
        :aria-selected="activeTabKey === tab.key"
        :aria-controls="`students-panel`"
        :tabindex="activeTabKey === tab.key ? 0 : -1"
        class="-mb-px min-h-10 rounded-t-lg border-b-2 px-3 py-2 text-sm font-medium"
        :class="activeTabKey === tab.key
          ? 'border-navy text-navy'
          : 'border-transparent text-slate hover:text-navy'"
        @click="selectTab(tab.key)"
        @keydown="onTabKeydown($event, index)"
      >
        {{ tab.label }}
      </button>
    </div>

    <div
      id="students-panel"
      role="tabpanel"
      :aria-labelledby="tabId(activeTab?.key ?? '')"
      tabindex="0"
    >
      <DataTable
        title="Students"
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
        empty-text="No students match this status and filter combination."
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
          <label class="sr-only" for="students-college">College</label>
          <select
            id="students-college"
            :value="table.filterValues.collegeId"
            :class="filterInput"
            @change="table.setFilter('collegeId', ($event.target as HTMLSelectElement).value)"
          >
            <option value="">
              All colleges
            </option>
            <option v-for="college in colleges" :key="college.id" :value="college.id">
              {{ college.code }}
            </option>
          </select>

          <label class="sr-only" for="students-program">Program</label>
          <select
            id="students-program"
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

          <label v-if="activeTabKey !== 'graduated'" class="sr-only" for="students-year">Year</label>
          <select
            v-if="activeTabKey !== 'graduated'"
            id="students-year"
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

          <label v-if="activeTabKey !== 'graduated'" class="sr-only" for="students-section">Section</label>
          <select
            v-if="activeTabKey !== 'graduated'"
            id="students-section"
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

          <label v-if="activeTabKey !== 'graduated'" class="sr-only" for="students-type">Student type</label>
          <select
            v-if="activeTabKey !== 'graduated'"
            id="students-type"
            :value="table.filterValues.studentType"
            :class="filterInput"
            @change="table.setFilter('studentType', ($event.target as HTMLSelectElement).value)"
          >
            <option value="">
              All types
            </option>
            <option value="regular">
              Regular
            </option>
            <option value="irregular">
              Irregular
            </option>
            <option value="transferee">
              Transferee
            </option>
          </select>

          <label v-if="activeTabKey === 'graduated'" class="sr-only" for="students-graduation-year">Graduation year</label>
          <input
            v-if="activeTabKey === 'graduated'"
            id="students-graduation-year"
            :value="table.filterValues.graduationYear"
            type="text"
            inputmode="numeric"
            maxlength="4"
            placeholder="Graduation year"
            :class="filterInput"
            @change="table.setFilter('graduationYear', ($event.target as HTMLInputElement).value)"
          >
        </template>

        <template #cell-name="{ row }">
          <NuxtLink :to="`/manage/enrollment/students/${studentOf(row).id}`" class="font-medium text-navy hover:underline">
            {{ studentOf(row).name }}
          </NuxtLink>
          <div class="text-xs text-slate">
            {{ studentOf(row).email ?? 'No email' }}
          </div>
        </template>
        <template #cell-studentNo="{ row }">
          <span class="font-mono text-xs text-slate">{{ studentNoOf(studentOf(row)) || '—' }}</span>
        </template>
        <template #cell-program="{ row }">
          <span class="text-slate">{{ programOf(row) }}</span>
        </template>
        <template #cell-yearLevel="{ row }">
          <span class="text-slate">{{ yearOf(row) }}</span>
        </template>
        <template #cell-section="{ row }">
          <span class="text-slate">{{ sectionOf(row) }}</span>
        </template>
        <template #cell-type="{ row }">
          <Badge :variant="typeOf(studentOf(row)) === 'transferee' ? 'warning' : 'default'">
            {{ studentTypeLabel(typeOf(studentOf(row))) }}
          </Badge>
        </template>
        <template #cell-status="{ row }">
          <Badge :variant="studentStatusVariant(statusOf(studentOf(row)))">
            {{ studentStatusLabel(statusOf(studentOf(row))) }}
          </Badge>
        </template>
        <template #cell-actions="{ row }">
          <span class="flex justify-end">
            <Button
              variant="outline"
              size="sm"
              :aria-label="`Open ${studentOf(row).name}`"
              @click="openStudent(row)"
            >
              Open
            </Button>
          </span>
        </template>
      </DataTable>
    </div>

    <StudentCreateDialog
      :open="createDialogOpen"
      :colleges="colleges"
      :busy="createBusy"
      :error="createError"
      @close="createDialogOpen = false"
      @submit="createStudent"
    />
  </div>
</template>
