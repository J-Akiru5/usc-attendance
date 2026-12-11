<script setup lang="ts">
import { computed, ref, useId, watchEffect } from 'vue'
import { api } from '@/lib/api'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import CardHeader from '@/components/ui/CardHeader.vue'
import CardTitle from '@/components/ui/CardTitle.vue'
import Label from '@/components/ui/Label.vue'
import type { AcademicCollege } from '../offering/utils'
import { apiErrorMessage } from '../offering/api'
import type { StudentProfile } from './utils'

const props = defineProps<{
  studentId: string
  profile: StudentProfile | null
  colleges: AcademicCollege[]
  canManage: boolean
}>()

const emit = defineEmits<{
  saved: []
}>()

const uid = useId()
const collegeId = ref('')
const programId = ref('')
const yearLevel = ref('')
const sectionId = ref('')
const busy = ref(false)
const error = ref('')
const notice = ref('')
const fieldError = ref('')

const collegeFieldId = `${uid}-college`
const programFieldId = `${uid}-program`
const yearFieldId = `${uid}-year`
const sectionFieldId = `${uid}-section`

const selectedCollege = computed(() => props.colleges.find(college => college.id === collegeId.value) ?? null)
const programOptions = computed(() => selectedCollege.value?.programs ?? [])
const selectedProgram = computed(() => programOptions.value.find(program => program.id === programId.value) ?? null)
const yearOptions = computed(() =>
  Array.from({ length: selectedProgram.value?.yearLevels ?? 6 }, (_, index) => index + 1)
)
const sectionOptions = computed(() => (selectedProgram.value?.sections ?? []).filter(section =>
  !yearLevel.value || String(section.yearLevel) === yearLevel.value
))

function syncFromProfile() {
  const profile = props.profile
  const college = props.colleges.find(item =>
    item.id === profile?.college?.id || item.code === profile?.college?.code
  ) ?? null
  const programs = props.colleges.flatMap(item => item.programs.map(program => ({
    ...program,
    collegeId: item.id
  })))
  const program = programs.find(item =>
    item.id === profile?.programRef?.id || item.code === profile?.programRef?.code
  ) ?? null
  const section = program?.sections.find(item =>
    item.id === profile?.section?.id || item.name === profile?.section?.name
  ) ?? null

  collegeId.value = college?.id ?? program?.collegeId ?? ''
  programId.value = program?.id ?? ''
  yearLevel.value = profile?.yearLevel ? String(profile.yearLevel) : (section ? String(section.yearLevel) : '')
  sectionId.value = section?.id ?? ''
}

// Tracks both the profile and the reference tree, so the selects are populated
// whichever request finishes first.
watchEffect(syncFromProfile)

function onCollegeChange() {
  programId.value = ''
  yearLevel.value = ''
  sectionId.value = ''
}

function onProgramChange() {
  yearLevel.value = ''
  sectionId.value = ''
}

function onYearChange() {
  if (sectionId.value && !sectionOptions.value.some(section => section.id === sectionId.value)) {
    sectionId.value = ''
  }
}

async function save() {
  error.value = ''
  notice.value = ''
  fieldError.value = ''
  if (!collegeId.value || !programId.value || !yearLevel.value) {
    fieldError.value = 'Choose the college, program and year level together.'
    return
  }
  busy.value = true
  try {
    await api.patch(`/enrollment/students/${props.studentId}/placement`, {
      collegeId: collegeId.value,
      programId: programId.value,
      yearLevel: Number(yearLevel.value),
      sectionId: sectionId.value || null
    })
    notice.value = 'Placement updated.'
    emit('saved')
  } catch (err: unknown) {
    error.value = apiErrorMessage(err, 'update the placement')
  } finally {
    busy.value = false
  }
}

async function clearPlacement() {
  if (!window.confirm('Clear this student placement? Their enrollment records keep their own snapshot.')) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await api.patch(`/enrollment/students/${props.studentId}/placement`, {
      collegeId: null,
      programId: null,
      yearLevel: null,
      sectionId: null
    })
    notice.value = 'Placement cleared.'
    emit('saved')
  } catch (err: unknown) {
    error.value = apiErrorMessage(err, 'clear the placement')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Card>
    <CardHeader class="pb-3">
      <CardTitle class="text-base">
        Placement
      </CardTitle>
    </CardHeader>
    <CardContent class="space-y-3">
      <div v-if="!canManage" class="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
        <div>
          <div class="text-xs uppercase tracking-wide text-slate">
            College
          </div>
          <div class="text-navy">
            {{ profile?.college?.code ?? '—' }}
          </div>
        </div>
        <div>
          <div class="text-xs uppercase tracking-wide text-slate">
            Program
          </div>
          <div class="text-navy">
            {{ profile?.programRef?.code ?? '—' }}
          </div>
        </div>
        <div>
          <div class="text-xs uppercase tracking-wide text-slate">
            Year
          </div>
          <div class="text-navy">
            {{ profile?.yearLevel ? `Year ${profile.yearLevel}` : '—' }}
          </div>
        </div>
        <div>
          <div class="text-xs uppercase tracking-wide text-slate">
            Section
          </div>
          <div class="text-navy">
            {{ profile?.section?.name ?? '—' }}
          </div>
        </div>
      </div>

      <template v-else>
        <div v-if="error" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
          {{ error }}
        </div>
        <div v-if="notice" class="rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm text-success" role="status">
          {{ notice }}
        </div>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div class="space-y-1">
            <Label :for="collegeFieldId">College</Label>
            <select
              :id="collegeFieldId"
              v-model="collegeId"
              class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
              :disabled="busy"
              :aria-invalid="!!fieldError"
              @change="onCollegeChange"
            >
              <option value="">
                Not set
              </option>
              <option v-for="college in colleges" :key="college.id" :value="college.id">
                {{ college.code }}
              </option>
            </select>
          </div>
          <div class="space-y-1">
            <Label :for="programFieldId">Program</Label>
            <select
              :id="programFieldId"
              v-model="programId"
              class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
              :disabled="busy || !selectedCollege"
              :aria-invalid="!!fieldError"
              @change="onProgramChange"
            >
              <option value="">
                Not set
              </option>
              <option v-for="program in programOptions" :key="program.id" :value="program.id">
                {{ program.code }}
              </option>
            </select>
          </div>
          <div class="space-y-1">
            <Label :for="yearFieldId">Year level</Label>
            <select
              :id="yearFieldId"
              v-model="yearLevel"
              class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
              :disabled="busy || !selectedProgram"
              :aria-invalid="!!fieldError"
              @change="onYearChange"
            >
              <option value="">
                Not set
              </option>
              <option v-for="year in yearOptions" :key="year" :value="String(year)">
                Year {{ year }}
              </option>
            </select>
          </div>
          <div class="space-y-1">
            <Label :for="sectionFieldId">Section</Label>
            <select
              :id="sectionFieldId"
              v-model="sectionId"
              class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
              :disabled="busy || !yearLevel || sectionOptions.length === 0"
            >
              <option value="">
                {{ sectionOptions.length === 0 ? 'No sections listed' : 'No block section' }}
              </option>
              <option v-for="section in sectionOptions" :key="section.id" :value="section.id">
                {{ section.name }}
              </option>
            </select>
          </div>
        </div>

        <p v-if="fieldError" class="text-xs text-danger">
          {{ fieldError }}
        </p>
        <p v-else class="text-xs text-slate">
          Placement is the fallback when the student has no enrolled term. The canonical student record is shared by
          every module.
        </p>

        <div class="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            :disabled="busy || !colleges.length"
            @click="save"
          >
            {{ busy ? 'Saving…' : 'Save placement' }}
          </Button>
          <Button
            v-if="profile?.college || profile?.programRef || profile?.yearLevel"
            variant="ghost"
            size="sm"
            :disabled="busy"
            @click="clearPlacement"
          >
            Clear placement
          </Button>
        </div>
      </template>
    </CardContent>
  </Card>
</template>
