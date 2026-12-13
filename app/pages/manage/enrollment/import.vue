<script setup lang="ts">
import { computed, ref } from 'vue'
import { ApiError, getSupabaseClient } from '@/lib/api'
import { useAuthStore } from '@/stores/auth'
import { enrollmentErrorMessage, isEnrollmentManager } from '@/components/enrollment/shell/enrollment-ui'
import EnrollmentPageHeader from '@/components/enrollment/shell/EnrollmentPageHeader.vue'
import EnrollmentTabs from '@/components/enrollment/shell/EnrollmentTabs.vue'
import EnrollmentAlert from '@/components/enrollment/shell/EnrollmentAlert.vue'
import EnrollmentEmptyState from '@/components/enrollment/shell/EnrollmentEmptyState.vue'
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import Label from '@/components/ui/Label.vue'
import Select from '@/components/ui/Select.vue'

definePageMeta({ layout: 'dashboard', requiresAuth: true, roles: ['super_admin', 'staff'] })

type ImportKind = 'students' | 'courses' | 'curriculum' | 'enrollments' | 'photos'
type ExportKind = 'students' | 'courses' | 'curriculum' | 'enrollments'
type ImportMode = 'preview' | 'commit'

interface ImportRowError {
  row?: number
  field: string
  message: string
}

interface ImportRow {
  row: number
  action: 'create' | 'update' | 'invalid' | string
  data?: Record<string, unknown> | null
  errors?: ImportRowError[]
  fileName?: string
  studentNo?: string | null
}

interface ImportResponse {
  kind: string
  mode: string
  fileName?: string
  total: number
  valid: number
  invalid: number
  written?: number
  created?: number
  updated?: number
  failed?: number
  rows: ImportRow[]
  errors?: ImportRowError[]
  failedRows?: Array<{ row: number, message: string }>
  message?: string
}

interface KindOption {
  value: ImportKind
  label: string
  hint: string
}

const IMPORT_KINDS: KindOption[] = [
  {
    value: 'students',
    label: 'Students',
    hint: 'studentNo,name,email,collegeCode,programCode,yearLevel,sectionName,status,studentType,contactNumber'
  },
  {
    value: 'courses',
    label: 'Courses',
    hint: 'code,title,units,collegeCode,description'
  },
  {
    value: 'curriculum',
    label: 'Curriculum',
    hint: 'programCode,yearLevel,term,courseCode,required'
  },
  {
    value: 'enrollments',
    label: 'Enrollments',
    hint: 'studentNo,semesterName,courseCode,sectionName,status'
  },
  {
    value: 'photos',
    label: 'Student photos (ZIP)',
    hint: 'ZIP entries named <studentNo>.jpg/.png/.webp, plus an optional mapping.csv (studentNo,fileName)'
  }
]

const EXPORT_KINDS: Array<{ value: ExportKind, label: string }> = [
  { value: 'students', label: 'Students' },
  { value: 'courses', label: 'Courses' },
  { value: 'curriculum', label: 'Curriculum' },
  { value: 'enrollments', label: 'Enrollments' }
]

const MAX_TABLE_ROWS = 200

const auth = useAuthStore()
const canManage = computed(() => isEnrollmentManager(auth.user))

const kind = ref<string>('students')
const fileInput = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const allowNew = ref(false)
const busy = ref<'' | ImportMode>('')
const preview = ref<ImportResponse | null>(null)
const previewError = ref('')
const commitError = ref('')
const success = ref('')
const exportFormat = ref<string>('csv')
const exporting = ref<ExportKind | ''>('')
const exportError = ref('')

const kindHint = computed(() => IMPORT_KINDS.find(option => option.value === kind.value)?.hint ?? '')
const accept = computed(() => kind.value === 'photos' ? '.zip' : '.csv,.xlsx')
const visibleRows = computed(() => preview.value?.rows.slice(0, MAX_TABLE_ROWS) ?? [])
const hiddenRows = computed(() => Math.max(0, (preview.value?.rows.length ?? 0) - MAX_TABLE_ROWS))
const canCommit = computed(() =>
  canManage.value
  && !!selectedFile.value
  && !!preview.value
  && preview.value.valid > 0
  && busy.value === ''
)

function resetResults() {
  preview.value = null
  previewError.value = ''
  commitError.value = ''
  success.value = ''
}

function onKindChange() {
  selectedFile.value = null
  allowNew.value = false
  if (fileInput.value) fileInput.value.value = ''
  resetResults()
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  selectedFile.value = input.files?.[0] ?? null
  resetResults()
}

async function authHeaders(): Promise<Record<string, string>> {
  const client = getSupabaseClient()
  const session = client ? (await client.auth.getSession()).data.session : null
  return session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}
}

async function responseError(response: Response): Promise<string> {
  const body = await response.json().catch(() => ({ error: response.statusText })) as { error?: string }
  return body.error || `The request failed (${response.status}).`
}

async function sendImport(mode: ImportMode): Promise<ImportResponse> {
  if (!selectedFile.value) throw new ApiError('Choose a file first.', 400)
  const params = new URLSearchParams({ mode })
  if (kind.value === 'students' && allowNew.value) params.set('allowNew', 'true')

  const form = new FormData()
  form.append('file', selectedFile.value)

  let response: Response
  try {
    response = await fetch(`/api/enrollment/import/${kind.value}?${params.toString()}`, {
      method: 'POST',
      headers: await authHeaders(),
      body: form
    })
  } catch {
    throw new ApiError('You appear to be offline. Nothing was sent; try again when the connection is back.', 0)
  }
  if (!response.ok) throw new ApiError(await responseError(response), response.status)
  return await response.json() as ImportResponse
}

async function previewFile() {
  if (!selectedFile.value || busy.value) return
  busy.value = 'preview'
  resetResults()
  try {
    const result = await sendImport('preview')
    preview.value = result
    success.value = `Parsed ${result.total} row${result.total === 1 ? '' : 's'}: ${result.valid} valid, ${result.invalid} invalid. Nothing has been written yet.`
  } catch (error: unknown) {
    previewError.value = enrollmentErrorMessage(error, 'Could not read that file.')
  } finally {
    busy.value = ''
  }
}

async function commitFile() {
  if (!selectedFile.value || !canCommit.value) return
  busy.value = 'commit'
  commitError.value = ''
  success.value = ''
  try {
    const result = await sendImport('commit')
    preview.value = result
    const written = result.written ?? 0
    const failed = result.failedRows?.length ?? 0
    success.value = `Committed ${result.kind}: ${written} of ${result.valid} valid row${result.valid === 1 ? '' : 's'} written`
      + (result.created !== undefined ? ` (${result.created} created, ${result.updated ?? 0} updated)` : '')
      + (failed > 0 ? `; ${failed} failed and were not written.` : '.')
  } catch (error: unknown) {
    commitError.value = enrollmentErrorMessage(error, 'The commit failed. Nothing was partially written silently; check the rows and try again.')
  } finally {
    busy.value = ''
  }
}

function rowLabel(row: ImportRow): string {
  if (row.fileName) return row.studentNo ? `${row.studentNo} · ${row.fileName}` : row.fileName
  const data = row.data ?? {}
  const parts: string[] = []
  for (const key of ['studentNo', 'name', 'code', 'title', 'programCode', 'courseCode', 'semesterName', 'sectionName']) {
    const value = data[key]
    if (typeof value === 'string' && value.trim()) parts.push(value.trim())
  }
  return parts.join(' · ')
}

function rowErrors(row: ImportRow): string {
  const messages = (row.errors ?? []).map(error => error.field ? `${error.field}: ${error.message}` : error.message)
  return messages.join('; ')
}

function actionVariant(action: string): 'default' | 'success' | 'warning' | 'danger' {
  if (action === 'create') return 'success'
  if (action === 'update') return 'warning'
  return 'danger'
}

function actionLabel(action: string): string {
  if (action === 'create') return 'Create'
  if (action === 'update') return 'Update'
  return 'Invalid'
}

async function downloadExport(exportKind: ExportKind) {
  if (exporting.value) return
  exporting.value = exportKind
  exportError.value = ''
  try {
    let response: Response
    try {
      response = await fetch(`/api/enrollment/export/${exportKind}?format=${exportFormat.value}`, {
        headers: await authHeaders()
      })
    } catch {
      throw new ApiError('You appear to be offline. The export was not downloaded.', 0)
    }
    if (!response.ok) throw new ApiError(await responseError(response), response.status)

    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `enrollment-${exportKind}.${exportFormat.value}`
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    URL.revokeObjectURL(url)
    success.value = `Exported ${exportKind} as ${exportFormat.value.toUpperCase()}.`
  } catch (error: unknown) {
    exportError.value = enrollmentErrorMessage(error, 'Could not download that export.')
  } finally {
    exporting.value = ''
  }
}
</script>

<template>
  <div class="mx-auto max-w-6xl space-y-6">
    <EnrollmentPageHeader
      title="Import &amp; export"
      description="Load validated CSV/XLSX files with a preview before anything is written, and download the enrollment records you are allowed to read."
    />

    <EnrollmentTabs />

    <Card v-if="auth.loading">
      <CardContent class="p-4">
        <p class="text-sm text-slate">
          Loading your access…
        </p>
      </CardContent>
    </Card>

    <Card v-else-if="!canManage">
      <CardContent class="p-4">
        <p class="text-sm font-semibold text-navy">
          Manager access required
        </p>
        <p class="mt-1 text-sm text-slate">
          Imports and exports need <span class="font-semibold">settings.manage</span>. Staff keep read-only
          access to the student list; ask a super admin or settings manager to run an import.
        </p>
      </CardContent>
    </Card>

    <template v-else>
      <EnrollmentAlert v-if="previewError" variant="error">
        <div class="flex flex-wrap items-center gap-3">
          <span>{{ previewError }}</span>
          <Button variant="outline" size="sm" @click="previewFile">
            Try again
          </Button>
        </div>
      </EnrollmentAlert>

      <EnrollmentAlert v-if="commitError" variant="error">
        {{ commitError }}
      </EnrollmentAlert>

      <div v-if="success" aria-live="polite">
        <EnrollmentAlert variant="success">
          {{ success }}
        </EnrollmentAlert>
      </div>

      <Card>
        <CardContent class="space-y-4 pt-6">
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <Label for="import-kind">
                What are you importing?
              </Label>
              <Select
                id="import-kind"
                v-model="kind"
                @update:model-value="onKindChange"
              >
                <option v-for="option in IMPORT_KINDS" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </Select>
            </div>
            <div>
              <Label for="import-file">
                File
              </Label>
              <input
                id="import-file"
                ref="fileInput"
                type="file"
                :accept="accept"
                class="block w-full rounded-lg border border-line bg-paper-panel px-3 py-2 text-sm text-ink file:mr-3 file:rounded-md file:border-0 file:bg-navy file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-white focus:outline-none focus:ring-2 focus:ring-navy/20"
                @change="onFileChange"
              >
            </div>
          </div>

          <p class="text-xs text-slate">
            Expected columns: <span class="font-mono text-ink">{{ kindHint }}</span>
          </p>

          <label v-if="kind === 'students'" for="import-allow-new" class="flex max-w-3xl items-start gap-2 text-sm text-slate">
            <input
              id="import-allow-new"
              v-model="allowNew"
              type="checkbox"
              class="mt-0.5 h-4 w-4 rounded border-line focus:ring-navy/20"
            >
            <span>
              Provision students who are not in the system yet. Each new row needs an email; the account is
              created without a Supabase login (<span class="font-semibold">provisioned</span>) and can claim later.
            </span>
          </label>

          <div class="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              :disabled="!selectedFile || busy !== ''"
              @click="previewFile"
            >
              {{ busy === 'preview' ? 'Checking…' : 'Preview file' }}
            </Button>
            <Button
              variant="gold"
              :disabled="!canCommit"
              @click="commitFile"
            >
              {{ busy === 'commit' ? 'Committing…' : 'Commit valid rows' }}
            </Button>
            <span v-if="selectedFile" class="text-xs text-slate">
              {{ selectedFile.name }} · {{ Math.max(1, Math.round(selectedFile.size / 1024)) }} KB
            </span>
          </div>
          <p class="text-xs text-slate">
            Limits: 10 MB and 10,000 rows per file; commits are written in batches of 500. Formulas in import
            cells are refused, never evaluated.
          </p>
        </CardContent>
      </Card>

      <Card v-if="preview">
        <CardContent class="space-y-4 pt-6">
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="text-base font-semibold text-navy">
              {{ preview.mode === 'commit' ? 'Commit result' : 'Preview' }}
            </h2>
            <Badge variant="success">
              {{ preview.valid }} valid
            </Badge>
            <Badge :variant="preview.invalid > 0 ? 'danger' : 'default'">
              {{ preview.invalid }} invalid
            </Badge>
            <Badge variant="default">
              {{ preview.total }} total
            </Badge>
          </div>

          <p v-if="preview.mode === 'commit'" class="text-sm text-slate">
            {{ preview.written ?? 0 }} written<span v-if="preview.created !== undefined">, {{ preview.created }} created and {{ preview.updated ?? 0 }} updated</span>.
          </p>

          <EnrollmentEmptyState
            v-if="preview.rows.length === 0"
            title="The file has no data rows"
            description="Add a header row and at least one data row, then preview again."
          />

          <div v-else class="overflow-x-auto rounded-lg border border-line">
            <table class="min-w-full divide-y divide-line text-left text-sm">
              <caption class="sr-only">
                Import preview rows, their result and any validation errors
              </caption>
              <thead class="bg-paper">
                <tr>
                  <th scope="col" class="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate">
                    Row
                  </th>
                  <th scope="col" class="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate">
                    Result
                  </th>
                  <th scope="col" class="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate">
                    Record / errors
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y divide-line">
                <tr v-for="row in visibleRows" :key="row.row">
                  <td class="px-3 py-2 text-slate">
                    {{ row.row }}
                  </td>
                  <td class="px-3 py-2">
                    <Badge :variant="actionVariant(row.action)">
                      {{ actionLabel(row.action) }}
                    </Badge>
                  </td>
                  <td class="px-3 py-2">
                    <p v-if="rowLabel(row)" class="font-medium text-ink">
                      {{ rowLabel(row) }}
                    </p>
                    <p v-if="rowErrors(row)" class="mt-1 text-xs text-danger">
                      {{ rowErrors(row) }}
                    </p>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <p v-if="hiddenRows > 0" class="text-xs text-slate">
            Showing the first {{ MAX_TABLE_ROWS }} rows; {{ hiddenRows }} more are in the file and were validated.
          </p>

          <div v-if="preview.failedRows && preview.failedRows.length > 0">
            <h3 class="text-sm font-semibold text-navy">
              Rows the database refused
            </h3>
            <ul class="mt-1 space-y-1 text-xs text-danger">
              <li v-for="failed in preview.failedRows" :key="failed.row">
                Row {{ failed.row }}: {{ failed.message }}
              </li>
            </ul>
          </div>

          <p v-if="preview.message" class="text-xs text-slate">
            {{ preview.message }}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardContent class="space-y-4 pt-6">
          <div>
            <h2 class="text-base font-semibold text-navy">
              Export
            </h2>
            <p class="mt-1 text-sm text-slate">
              Downloads run as the signed-in manager. Formula-like values are neutralised so a spreadsheet never
              executes them.
            </p>
          </div>

          <div class="flex flex-wrap items-end gap-3">
            <div class="w-40">
              <Label for="export-format">
                Format
              </Label>
              <Select id="export-format" v-model="exportFormat">
                <option value="csv">
                  CSV
                </option>
                <option value="xlsx">
                  XLSX
                </option>
              </Select>
            </div>
            <Button
              v-for="option in EXPORT_KINDS"
              :key="option.value"
              variant="outline"
              :disabled="exporting !== ''"
              @click="downloadExport(option.value)"
            >
              {{ exporting === option.value ? 'Preparing…' : `Export ${option.label}` }}
            </Button>
          </div>

          <EnrollmentAlert v-if="exportError" variant="error">
            {{ exportError }}
          </EnrollmentAlert>
        </CardContent>
      </Card>
    </template>
  </div>
</template>
