<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth'
import EnrollmentPageHeader from '@/components/enrollment/shell/EnrollmentPageHeader.vue'
import EnrollmentTabs from '@/components/enrollment/shell/EnrollmentTabs.vue'
import EnrollmentAlert from '@/components/enrollment/shell/EnrollmentAlert.vue'
import EnrollmentEmptyState from '@/components/enrollment/shell/EnrollmentEmptyState.vue'
import EnrollmentLoadingState from '@/components/enrollment/shell/EnrollmentLoadingState.vue'
import EnrollmentReadOnlyNotice from '@/components/enrollment/shell/EnrollmentReadOnlyNotice.vue'
import EnrollmentStatCard from '@/components/enrollment/shell/EnrollmentStatCard.vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import CardHeader from '@/components/ui/CardHeader.vue'
import CardTitle from '@/components/ui/CardTitle.vue'
import Badge from '@/components/ui/Badge.vue'
import {
  apiStatus,
  enrollmentErrorMessage,
  enrollmentWindowState,
  formatDate,
  formatDateRange,
  formatDateTime,
  isEnrollmentManager,
  pickCurrentSemester,
  readList,
  readSummary,
  readTotal,
  semesterStatusLabel,
  semesterStatusVariant,
  termLabel,
  type AcademicCollege,
  type Course,
  type Semester,
  type SemesterSummary
} from '@/components/enrollment/shell/enrollment-ui'

definePageMeta({ layout: 'dashboard', requiresAuth: true, roles: ['super_admin', 'staff', 'client'] })

const auth = useAuthStore()
const canManage = computed(() => isEnrollmentManager(auth.user))

const semesters = ref<Semester[]>([])
const current = ref<Semester | null>(null)
const summary = ref<SemesterSummary | null>(null)
const coursesTotal = ref<number | null>(null)
const colleges = ref<AcademicCollege[]>([])
const loading = ref(true)
const error = ref('')
const errorStatus = ref(0)

const programCount = computed(() => colleges.value.reduce((total, college) => total + college.programs.length, 0))
const windowState = computed(() => current.value ? enrollmentWindowState(current.value) : null)
const windowVariant = computed<'success' | 'warning' | 'default'>(() => {
  if (windowState.value?.state === 'open') return 'success'
  if (windowState.value?.state === 'upcoming') return 'warning'
  return 'default'
})

const enrollmentWindowLabel = computed(() => {
  if (!current.value) return 'Not set'
  const opens = current.value.enrollmentOpensAt
  const closes = current.value.enrollmentClosesAt
  if (!opens && !closes) return 'Not set'
  return `${opens ? formatDateTime(opens) : '—'} – ${closes ? formatDateTime(closes) : '—'}`
})

const quickLinks = [
  {
    title: 'Semesters',
    description: 'Term dates, enrollment windows, the add/drop deadline and the current term.',
    to: '/manage/enrollment/semesters'
  },
  {
    title: 'Courses',
    description: 'The campus course catalog, units, colleges and prerequisites.',
    to: '/manage/enrollment/courses'
  },
  {
    title: 'Curriculum',
    description: 'Which course belongs to each program, year level and term.',
    to: '/manage/enrollment/curriculum'
  },
  {
    title: 'Offerings',
    description: 'The classes actually offered this term, with section, schedule and capacity.',
    to: '/manage/enrollment/offerings'
  },
  {
    title: 'Enrollments',
    description: 'Term enrollments, course lines, validation and add/drop.',
    to: '/manage/enrollment/enrollments'
  },
  {
    title: 'Students',
    description: 'The canonical student list, statuses and the Alumni view.',
    to: '/manage/enrollment/students'
  }
]

async function load() {
  loading.value = true
  error.value = ''
  errorStatus.value = 0
  try {
    const [semesterPayload, coursePayload, referencePayload] = await Promise.all([
      api.get<unknown>('/enrollment/semesters'),
      api.get<unknown>('/enrollment/courses?archived=false&pageSize=1'),
      api.get<{ colleges: AcademicCollege[] }>('/reference/academic')
    ])

    semesters.value = readList<Semester>(semesterPayload, 'semesters')
    current.value = pickCurrentSemester(semesters.value)
    colleges.value = referencePayload.colleges ?? []
    const courseRows = readList<Course>(coursePayload, 'courses')
    coursesTotal.value = readTotal(coursePayload, courseRows.length)

    if (current.value) {
      try {
        const summaryPayload = await api.get<unknown>(`/enrollment/semesters/${current.value.id}/summary`)
        summary.value = readSummary(summaryPayload)
      } catch {
        // Counts are supporting detail; the current term card still works.
        summary.value = null
      }
    } else {
      summary.value = null
    }
  } catch (err: unknown) {
    error.value = enrollmentErrorMessage(err, 'Could not load the enrollment overview.')
    errorStatus.value = apiStatus(err)
  } finally {
    loading.value = false
  }
}

onMounted(load)

function go(to: string) {
  void navigateTo(to)
}
</script>

<template>
  <div class="mx-auto max-w-6xl space-y-6">
    <EnrollmentPageHeader
      title="Enrollment overview"
      description="The current term, catalog health and the shortest path to the pages that configure enrollment."
    >
      <template #actions>
        <Button variant="outline" :disabled="loading" @click="load">
          Refresh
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
          @click="load"
        >
          Try again
        </Button>
      </div>
    </EnrollmentAlert>

    <template v-else>
      <EnrollmentReadOnlyNotice v-if="!canManage && !loading" />

      <Card class="overflow-hidden border-navy-deep bg-navy-deep text-white">
        <CardContent class="space-y-4 p-5 sm:p-6">
          <div v-if="loading" class="space-y-3">
            <p class="text-[10px] font-bold uppercase tracking-[0.18em] text-gold-soft">
              Current term
            </p>
            <EnrollmentLoadingState label="Loading the current term" :rows="3" />
          </div>

          <template v-else-if="current">
            <div class="flex flex-wrap items-start justify-between gap-3">
              <div class="min-w-0">
                <p class="text-[10px] font-bold uppercase tracking-[0.18em] text-gold-soft">
                  Current term
                </p>
                <h2 class="mt-1 font-serif text-2xl font-bold text-white">
                  {{ current.name }}
                </h2>
                <p class="text-sm text-white/75">
                  {{ current.academicYear || 'Academic year not set' }} · {{ termLabel(current.term) }}
                </p>
              </div>
              <div class="flex flex-wrap gap-1">
                <Badge class="bg-gold text-navy">
                  Current
                </Badge>
                <Badge :variant="semesterStatusVariant(current.status)" class="bg-white/15 text-white">
                  {{ semesterStatusLabel(current.status) }}
                </Badge>
                <Badge v-if="windowState" :variant="windowVariant" class="bg-white/10 text-gold-soft">
                  {{ windowState.label }}
                </Badge>
              </div>
            </div>

            <dl class="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
              <div>
                <dt class="text-[10px] font-bold uppercase tracking-wider text-white/60">
                  Semester dates
                </dt>
                <dd class="mt-1 text-white">
                  {{ formatDateRange(current.startsOn, current.endsOn) }}
                </dd>
              </div>
              <div>
                <dt class="text-[10px] font-bold uppercase tracking-wider text-white/60">
                  Enrollment window
                </dt>
                <dd class="mt-1 text-white">
                  {{ enrollmentWindowLabel }}
                </dd>
              </div>
              <div>
                <dt class="text-[10px] font-bold uppercase tracking-wider text-white/60">
                  Add/drop deadline
                </dt>
                <dd class="mt-1 text-white">
                  {{ current.addDropDeadline ? formatDate(current.addDropDeadline) : 'Not set' }}
                  <span class="text-white/70"> · max {{ current.maxUnits }} units</span>
                </dd>
              </div>
            </dl>

            <div class="flex flex-wrap gap-2">
              <Button variant="gold" size="sm" @click="go('/manage/enrollment/semesters')">
                {{ canManage ? 'Manage semesters' : 'View semesters' }}
              </Button>
              <Button
                variant="outline"
                size="sm"
                class="border-white/40 text-white hover:bg-white/10"
                @click="go('/manage/enrollment/curriculum')"
              >
                Review curriculum
              </Button>
            </div>
          </template>

          <template v-else>
            <p class="text-[10px] font-bold uppercase tracking-[0.18em] text-gold-soft">
              Current term
            </p>
            <p class="font-serif text-2xl font-bold text-white">
              No current term configured
            </p>
            <p class="max-w-2xl text-sm text-white/75">
              Activate a semester so offerings, enrollments and the event audience resolver have one
              authoritative term. Staff can still inspect the catalog while this is unset.
            </p>
            <Button v-if="canManage" variant="gold" @click="go('/manage/enrollment/semesters')">
              Configure semesters
            </Button>
            <p v-else class="text-sm text-white/75">
              Ask a super admin or settings manager to activate a term.
            </p>
          </template>
        </CardContent>
      </Card>

      <dl class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <EnrollmentStatCard
          label="Active courses"
          :value="coursesTotal"
          hint="In the campus catalog"
          :loading="loading"
        />
        <EnrollmentStatCard
          label="Programs"
          :value="programCount"
          :hint="loading ? 'Loading…' : `${colleges.length} ${colleges.length === 1 ? 'college' : 'colleges'}`"
          :loading="loading"
        />
        <EnrollmentStatCard
          label="Offerings"
          :value="summary?.offerings ?? null"
          :hint="current ? 'In the current term' : 'No current term'"
          :loading="loading"
        />
        <EnrollmentStatCard
          label="Enrolled students"
          :value="summary?.enrolledStudents ?? null"
          :hint="current ? 'In the current term' : 'No current term'"
          :loading="loading"
        />
      </dl>

      <section aria-labelledby="enrollment-quick-links" class="space-y-3">
        <h2 id="enrollment-quick-links" class="text-lg font-semibold font-serif text-navy">
          Quick links
        </h2>
        <ul class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <li v-for="link in quickLinks" :key="link.to">
            <NuxtLink
              :to="link.to"
              class="group flex h-full items-start justify-between gap-3 rounded-xl border border-line bg-paper-panel p-4 shadow-sm transition-colors hover:border-navy hover:bg-white"
            >
              <span>
                <span class="block text-sm font-semibold text-navy">{{ link.title }}</span>
                <span class="mt-1 block text-sm text-slate">{{ link.description }}</span>
              </span>
              <span class="mt-0.5 text-lg text-gold-dark transition-transform group-hover:translate-x-0.5 motion-reduce:transform-none" aria-hidden="true">
                →
              </span>
            </NuxtLink>
          </li>
        </ul>
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Recent activity</CardTitle>
        </CardHeader>
        <CardContent>
          <EnrollmentEmptyState
            :heading-level="4"
            title="No recent activity to show"
            description="Semester, course and curriculum changes are audited. A recent-activity feed will appear here once it is connected."
          />
        </CardContent>
      </Card>
    </template>
  </div>
</template>
