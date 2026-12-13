<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth'
import EnrollmentPageHeader from '@/components/enrollment/shell/EnrollmentPageHeader.vue'
import EnrollmentTabs from '@/components/enrollment/shell/EnrollmentTabs.vue'
import EnrollmentAlert from '@/components/enrollment/shell/EnrollmentAlert.vue'
import EnrollmentEmptyState from '@/components/enrollment/shell/EnrollmentEmptyState.vue'
import EnrollmentReadOnlyNotice from '@/components/enrollment/shell/EnrollmentReadOnlyNotice.vue'
import EnrollmentConfirmDialog from '@/components/enrollment/shell/EnrollmentConfirmDialog.vue'
import SemesterList from '@/components/enrollment/semester/SemesterList.vue'
import SemesterFormDialog from '@/components/enrollment/semester/SemesterFormDialog.vue'
import Button from '@/components/ui/Button.vue'
import {
  apiStatus,
  enrollmentErrorMessage,
  isEnrollmentManager,
  readList,
  type Semester
} from '@/components/enrollment/shell/enrollment-ui'

definePageMeta({ layout: 'dashboard', requiresAuth: true, roles: ['super_admin', 'staff', 'client'] })

const auth = useAuthStore()
const canManage = computed(() => isEnrollmentManager(auth.user))
const emptyDescription = computed(() => canManage.value
  ? 'Create the first term, then activate it so offerings, enrollments and reports have a current semester.'
  : 'No semesters are configured yet. A super admin or settings manager can create the first term.')

const semesters = ref<Semester[]>([])
const loading = ref(true)
const error = ref('')
const errorStatus = ref(0)
const notice = ref('')
const noticeEl = ref<HTMLElement | null>(null)

const showForm = ref(false)
const editing = ref<Semester | null>(null)

const activating = ref<Semester | null>(null)
const activateBusy = ref(false)
const activateError = ref('')

const busyId = computed(() => activateBusy.value ? activating.value?.id ?? '' : '')

let loadId = 0

async function load() {
  const requestId = ++loadId
  loading.value = true
  error.value = ''
  errorStatus.value = 0
  notice.value = ''
  try {
    const payload = await api.get<unknown>('/enrollment/semesters')
    if (requestId !== loadId) return
    semesters.value = readList<Semester>(payload, 'semesters')
  } catch (err: unknown) {
    if (requestId !== loadId) return
    error.value = enrollmentErrorMessage(err, 'Could not load semesters.')
    errorStatus.value = apiStatus(err)
  } finally {
    if (requestId === loadId) loading.value = false
  }
}

onMounted(load)

async function showNotice(message: string) {
  notice.value = message
  await nextTick()
  noticeEl.value?.focus()
}

function openCreate() {
  editing.value = null
  showForm.value = true
}

function openEdit(semester: Semester) {
  editing.value = semester
  showForm.value = true
}

async function onSaved(message: string) {
  showForm.value = false
  editing.value = null
  await load()
  await showNotice(message)
}

function requestActivate(semester: Semester) {
  activateError.value = ''
  activating.value = semester
}

async function confirmActivate() {
  if (!activating.value || activateBusy.value) return
  const target = activating.value
  activateBusy.value = true
  activateError.value = ''
  try {
    await api.post(`/enrollment/semesters/${target.id}/activate`, {})
    activating.value = null
    await load()
    await showNotice(`${target.name} is now the current term.`)
  } catch (err: unknown) {
    activateError.value = enrollmentErrorMessage(err, 'Could not activate the semester.')
  } finally {
    activateBusy.value = false
  }
}
</script>

<template>
  <div class="mx-auto max-w-6xl space-y-6">
    <EnrollmentPageHeader
      title="Semesters"
      description="Configure each term's dates, enrollment window, add/drop deadline and unit cap. Only one term is current at a time."
    >
      <template #actions>
        <Button v-if="canManage" variant="gold" @click="openCreate">
          New semester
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

    <div v-if="notice" ref="noticeEl" tabindex="-1">
      <EnrollmentAlert variant="success">
        {{ notice }}
      </EnrollmentAlert>
    </div>

    <EnrollmentReadOnlyNotice v-if="!canManage && errorStatus !== 403 && errorStatus !== 401" />

    <SemesterList
      v-if="loading || semesters.length > 0"
      :semesters="semesters"
      :loading="loading"
      :can-manage="canManage"
      :busy-id="busyId"
      @edit="openEdit"
      @activate="requestActivate"
    />

    <EnrollmentEmptyState
      v-else-if="!error"
      title="No semesters yet"
      :description="emptyDescription"
    >
      <template #action>
        <Button v-if="canManage" variant="gold" @click="openCreate">
          Create the first semester
        </Button>
      </template>
    </EnrollmentEmptyState>

    <SemesterFormDialog
      v-if="showForm"
      :semester="editing"
      @close="showForm = false"
      @saved="onSaved"
    />

    <EnrollmentConfirmDialog
      v-if="activating"
      title="Make this the current term?"
      :message="`${activating.name} will become the current semester. The previous current term is cleared.`"
      confirm-label="Set as current"
      :busy="activateBusy"
      :error="activateError"
      @confirm="confirmActivate"
      @close="activating = null"
    />
  </div>
</template>
