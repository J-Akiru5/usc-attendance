<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth'
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import CardHeader from '@/components/ui/CardHeader.vue'
import CardTitle from '@/components/ui/CardTitle.vue'
import PlacementEditor from '@/components/enrollment/student/PlacementEditor.vue'
import StatusChangeDialog from '@/components/enrollment/student/StatusChangeDialog.vue'
import TransfereeEditor from '@/components/enrollment/student/TransfereeEditor.vue'
import type { Student360 } from '@/components/enrollment/student/utils'
import {
  formatDate,
  formatDateTime,
  historyStatusLabel,
  historyStatusVariant,
  profileOf,
  readStudent360,
  statusOf,
  studentNoOf,
  studentStatusLabel,
  studentStatusVariant,
  studentTypeLabel,
  typeOf
} from '@/components/enrollment/student/utils'
import type { AcademicCollege, CourseOption } from '@/components/enrollment/offering/utils'
import { semesterLabel } from '@/components/enrollment/offering/utils'
import { apiErrorMessage } from '@/components/enrollment/offering/api'
import { fetchAllCourses, isEnrollmentManager } from '@/components/enrollment/shell/enrollment-ui'

definePageMeta({ layout: 'dashboard', requiresAuth: true, roles: ['super_admin', 'staff', 'client'] })

const route = useRoute()
const auth = useAuthStore()
const canManage = computed(() => isEnrollmentManager(auth.user))
const studentId = computed(() => String(route.params.id ?? ''))

const data = ref<Student360 | null>(null)
const colleges = ref<AcademicCollege[]>([])
const courses = ref<CourseOption[]>([])
const loading = ref(true)
const error = ref('')
const notice = ref('')

const statusDialogOpen = ref(false)
const statusBusy = ref(false)
const statusError = ref('')

const student = computed(() => data.value?.student ?? null)
const profile = computed(() => profileOf(student.value))
const status = computed(() => statusOf(student.value))
const studentType = computed(() => typeOf(student.value))

const initials = computed(() => {
  const name = student.value?.name ?? ''
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part.charAt(0).toUpperCase())
    .join('') || '?'
})

const history = computed(() => {
  const rows = data.value?.enrollments ?? []
  return [...rows].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
})

const finances = computed(() => data.value?.finances ?? null)
const qr = computed(() => data.value?.qr ?? null)
const fineCount = computed(() => finances.value?.fines?.length ?? 0)

const financeLabel = computed(() => {
  const summary = finances.value
  if (!summary) return ''
  if (summary.cleared) return 'Cleared'
  if (summary.unpaidPesos) return `${summary.unpaidPesos} unpaid`
  if (typeof summary.unpaidCentavos === 'number') {
    return `₱${(summary.unpaidCentavos / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} unpaid`
  }
  return 'Outstanding items'
})

const clearanceLabel = computed(() => {
  const clearance = finances.value?.clearance
  if (!clearance) return ''
  if (clearance.revokedAt) return `Certificate ${clearance.code ?? ''} was revoked`
  return `Clearance ${clearance.code ?? 'issued'}`
})

async function load() {
  loading.value = !data.value
  error.value = ''
  try {
    const payload = await api.get<unknown>(`/enrollment/students/${studentId.value}`)
    const parsed = readStudent360(payload)
    if (!parsed) throw new Error('The student record was empty.')
    data.value = parsed
  } catch (err: unknown) {
    error.value = apiErrorMessage(err, 'load the student record')
  } finally {
    loading.value = false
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

async function loadCourses() {
  try {
    courses.value = await fetchAllCourses('false')
  } catch {
    courses.value = []
  }
}

onMounted(async () => {
  await Promise.all([load(), loadReference(), loadCourses()])
})

watch(studentId, () => {
  data.value = null
  notice.value = ''
  statusDialogOpen.value = false
  void load()
})

async function reload() {
  await load()
}

function openStatusDialog() {
  statusError.value = ''
  statusDialogOpen.value = true
}

async function changeStatus(payload: { status: string, reason: string, graduationYear: string | null }) {
  statusBusy.value = true
  statusError.value = ''
  try {
    await api.patch(`/enrollment/students/${studentId.value}/status`, payload)
    statusDialogOpen.value = false
    notice.value = `Status changed to ${studentStatusLabel(payload.status)}.`
    await reload()
  } catch (err: unknown) {
    statusError.value = apiErrorMessage(err, 'change the student status')
  } finally {
    statusBusy.value = false
  }
}

function onSaved() {
  notice.value = 'Student record updated.'
  void reload()
}

function historyCourses(row: Student360['enrollments'][number]): number {
  return row.lines?.length ?? row._count?.lines ?? 0
}

function printProfile() {
  window.print()
}
</script>

<template>
  <div class="mx-auto max-w-5xl space-y-4">
    <div>
      <NuxtLink to="/manage/enrollment/students" class="text-xs font-semibold text-navy hover:underline">
        ← All students
      </NuxtLink>
    </div>

    <div v-if="loading" class="rounded-xl border border-line bg-white px-4 py-12 text-center text-slate" role="status">
      Loading the student…
    </div>

    <div v-else-if="error" class="space-y-3">
      <div class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
        {{ error }}
      </div>
      <Button variant="outline" @click="load">
        Try again
      </Button>
    </div>

    <template v-else-if="data && student">
      <div class="rounded-2xl bg-gradient-to-br from-navy-deep via-navy to-navy-light p-5 text-white">
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div class="flex items-start gap-4">
            <div class="flex h-16 w-16 shrink-0 items-center justify-center rounded-full border border-white/20 bg-white/10 text-xl font-bold" aria-hidden="true">
              {{ initials }}
            </div>
            <div class="min-w-0">
              <div class="text-xs font-bold uppercase tracking-widest text-gold-soft">
                Student 360
              </div>
              <h1 class="mt-1 text-2xl font-bold font-serif">
                {{ student.name }}
              </h1>
              <div class="mt-2 flex flex-wrap items-center gap-3 text-xs text-white/70">
                <span class="font-mono">{{ studentNoOf(student) || 'No student number' }}</span>
                <span>{{ profile?.college?.code ?? 'No college' }}</span>
                <span>{{ profile?.programRef?.code ?? 'No program' }}</span>
                <span>{{ profile?.yearLevel ? `Year ${profile.yearLevel}` : 'Year —' }}</span>
                <span>{{ profile?.section?.name ?? 'No section' }}</span>
                <span class="break-all">{{ student.email ?? 'No email' }}</span>
              </div>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <Badge :variant="studentStatusVariant(status)" class="bg-white/15 text-white">
              {{ studentStatusLabel(status) }}
            </Badge>
            <Badge variant="default" class="bg-white/15 text-white">
              {{ studentTypeLabel(studentType) }}
            </Badge>
          </div>
        </div>

        <div class="mt-4 flex flex-wrap gap-2">
          <Button
            v-if="canManage"
            variant="gold"
            size="sm"
            @click="openStatusDialog"
          >
            Change status…
          </Button>
          <NuxtLink
            :to="`/manage/enrollment/id-qr?student=${student.id}`"
            class="rounded-lg border border-white/30 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/10"
          >
            Photo &amp; ID QR
          </NuxtLink>
          <NuxtLink
            :to="`/manage/students/${student.id}`"
            class="rounded-lg border border-white/30 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/10"
          >
            Attendance &amp; fines 360
          </NuxtLink>
          <Button
            variant="outline"
            size="sm"
            class="border-white/30 text-white hover:bg-white/10"
            @click="printProfile"
          >
            Print
          </Button>
        </div>
      </div>

      <div v-if="notice" class="rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm text-success" role="status">
        {{ notice }}
      </div>

      <div class="grid grid-cols-1 gap-3 md:grid-cols-3">
        <Card>
          <CardContent class="p-4">
            <div class="text-xs uppercase tracking-wide text-slate">
              Status note
            </div>
            <p class="mt-1 text-sm text-navy">
              {{ profile?.statusNote ?? 'No note recorded.' }}
            </p>
            <p v-if="profile?.statusChangedAt" class="mt-1 text-xs text-slate">
              Changed {{ formatDateTime(profile.statusChangedAt) }}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent class="p-4">
            <div class="text-xs uppercase tracking-wide text-slate">
              Graduation
            </div>
            <p class="mt-1 text-sm text-navy">
              {{ profile?.graduationYear ?? (profile?.graduatedAt ? formatDate(profile.graduatedAt) : 'Not graduated') }}
            </p>
            <p class="mt-1 text-xs text-slate">
              Graduated students move to Alumni and leave live audiences.
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent class="p-4">
            <div class="text-xs uppercase tracking-wide text-slate">
              Contact
            </div>
            <p class="mt-1 text-sm text-navy">
              {{ profile?.contactNumber ?? 'No contact number' }}
            </p>
            <p class="mt-1 text-xs text-slate">
              {{ student.email ?? 'No email on file' }}
            </p>
          </CardContent>
        </Card>
      </div>

      <PlacementEditor
        :student-id="student.id"
        :profile="profile"
        :colleges="colleges"
        :can-manage="canManage"
        @saved="onSaved"
      />

      <Card>
        <CardHeader class="flex flex-wrap items-center justify-between gap-2 pb-3">
          <CardTitle class="text-base">
            Enrollment history
          </CardTitle>
          <Badge variant="default">
            {{ history.length }} term{{ history.length === 1 ? '' : 's' }}
          </Badge>
        </CardHeader>
        <CardContent>
          <div v-if="history.length === 0" class="rounded-lg border border-dashed border-line bg-paper px-4 py-6 text-center text-sm text-slate">
            No term enrollments yet.
          </div>
          <div
            v-else
            class="overflow-x-auto rounded-xl border border-line"
            tabindex="0"
            role="region"
            aria-label="Enrollment history"
          >
            <table class="w-full text-sm">
              <caption class="sr-only">
                Term enrollments for this student
              </caption>
              <thead class="bg-paper">
                <tr>
                  <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                    Semester
                  </th>
                  <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                    Status
                  </th>
                  <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                    Units
                  </th>
                  <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                    Courses
                  </th>
                  <th scope="col" class="px-3 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-slate">
                    <span class="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in history" :key="row.id" class="border-t border-line align-top">
                  <td class="px-3 py-2">
                    <NuxtLink :to="`/manage/enrollment/enrollments/${row.id}`" class="font-medium text-navy hover:underline">
                      {{ row.semester ? semesterLabel(row.semester) : 'Semester' }}
                    </NuxtLink>
                    <Badge v-if="data.currentEnrollment?.id === row.id" variant="success" class="ml-2">
                      Current
                    </Badge>
                    <div class="text-xs text-slate">
                      {{ row.createdAt ? formatDate(row.createdAt) : '—' }}
                    </div>
                  </td>
                  <td class="px-3 py-2">
                    <Badge :variant="historyStatusVariant(row.status)">
                      {{ historyStatusLabel(row.status) }}
                    </Badge>
                  </td>
                  <td class="px-3 py-2 text-slate">
                    {{ row.totalUnits ?? 0 }}
                  </td>
                  <td class="px-3 py-2 text-slate">
                    {{ historyCourses(row) }}
                  </td>
                  <td class="px-3 py-2">
                    <div class="flex justify-end">
                      <NuxtLink
                        :to="`/manage/enrollment/enrollments/${row.id}`"
                        class="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-navy hover:bg-paper"
                        :aria-label="`Open ${row.semester ? semesterLabel(row.semester) : 'enrollment'} record`"
                      >
                        Open
                      </NuxtLink>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <TransfereeEditor
        :student-id="student.id"
        :record="data.transferee"
        :courses="courses"
        :can-manage="canManage"
        @saved="onSaved"
      />

      <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Card>
          <CardHeader class="pb-3">
            <CardTitle class="text-base">
              Photo &amp; ID QR
            </CardTitle>
          </CardHeader>
          <CardContent class="space-y-3 text-sm text-slate">
            <p>
              The student photo and the signed ID-QR are private. Managers manage uploads, approval and QR
              regeneration from the ID/QR workspace; scanners get a photo confirmation step.
            </p>
            <p v-if="qr" class="text-navy">
              Credential version {{ qr.version ?? 1 }}
              <span v-if="qr.revokedAt"> · revoked {{ formatDate(qr.revokedAt) }}</span>
              <span v-else-if="qr.active !== false"> · active</span>
            </p>
            <p v-else class="text-xs">
              No QR state was returned for this record yet.
            </p>
            <NuxtLink
              :to="`/manage/enrollment/id-qr?student=${student.id}`"
              class="inline-flex font-semibold text-navy hover:underline"
            >
              Manage photo and QR
            </NuxtLink>
          </CardContent>
        </Card>

        <Card>
          <CardHeader class="pb-3">
            <CardTitle class="text-base">
              Fines &amp; clearance
            </CardTitle>
          </CardHeader>
          <CardContent class="space-y-3 text-sm text-slate">
            <template v-if="finances">
              <div class="flex flex-wrap items-center gap-2">
                <Badge :variant="finances.cleared ? 'success' : 'warning'">
                  {{ financeLabel }}
                </Badge>
                <span v-if="fineCount > 0" class="text-xs">
                  {{ fineCount }} fine record{{ fineCount === 1 ? '' : 's' }}
                </span>
              </div>
              <p v-if="clearanceLabel" class="text-navy">
                {{ clearanceLabel }}
              </p>
              <p v-else class="text-xs">
                No clearance certificate in the summary.
              </p>
            </template>
            <p v-else>
              Fines and clearance summary will appear here once the integration is available. The attendance 360
              already shows the current money view.
            </p>
            <NuxtLink
              :to="`/manage/students/${student.id}`"
              class="inline-flex font-semibold text-navy hover:underline"
            >
              Open attendance &amp; fines
            </NuxtLink>
          </CardContent>
        </Card>
      </div>

      <StatusChangeDialog
        :open="statusDialogOpen"
        :student-name="student.name"
        :current-status="status"
        :current-graduation-year="profile?.graduationYear ?? ''"
        :busy="statusBusy"
        :error="statusError"
        @close="statusDialogOpen = false"
        @submit="changeStatus"
      />
    </template>
  </div>
</template>
