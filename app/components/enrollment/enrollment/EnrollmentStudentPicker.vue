<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { api } from '@/lib/api'
import Button from '@/components/ui/Button.vue'
import Label from '@/components/ui/Label.vue'
import type { EnrollmentStudent } from './utils'
import { apiErrorMessage, readList } from '../offering/api'

const props = withDefaults(defineProps<{
  modelValue: string
  selected?: EnrollmentStudent | null
  disabled?: boolean
}>(), {
  selected: null,
  disabled: false
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'select': [student: EnrollmentStudent | null]
}>()

const uid = useId()
const searchId = `${uid}-search`
const hintId = `${uid}-hint`
const resultsId = `${uid}-results`

const query = ref('')
const results = ref<EnrollmentStudent[]>([])
const loading = ref(false)
const error = ref('')
const showResults = ref(false)
const activeIndex = ref(-1)
let searchRequest = 0

const selectedLabel = computed(() => {
  const student = props.selected
  if (!student) return ''
  const profile = student.studentProfile
  const parts = [
    student.name,
    profile?.studentNo ? `· ${profile.studentNo}` : '',
    profile?.programRef?.code ? `· ${profile.programRef.code}` : '',
    profile?.yearLevel ? `· Year ${profile.yearLevel}` : ''
  ]
  return parts.filter(Boolean).join(' ')
})

function placementLabel(student: EnrollmentStudent): string {
  const profile = student.studentProfile
  const parts = [
    profile?.programRef?.code ?? 'No program',
    profile?.yearLevel ? `Year ${profile.yearLevel}` : 'Year —',
    profile?.section?.name ?? 'No section'
  ]
  return parts.join(' · ')
}

async function search() {
  const term = query.value.trim()
  if (term.length < 2) {
    results.value = []
    showResults.value = false
    return
  }
  const request = ++searchRequest
  loading.value = true
  error.value = ''
  try {
    const payload = await api.get<unknown>(
      `/enrollment/students?q=${encodeURIComponent(term)}&status=active&pageSize=20`
    )
    if (request !== searchRequest) return
    results.value = readList<EnrollmentStudent>(payload, 'students').rows
    showResults.value = true
    activeIndex.value = -1
  } catch (err: unknown) {
    if (request !== searchRequest) return
    error.value = apiErrorMessage(err, 'search the student list')
    results.value = []
    showResults.value = true
  } finally {
    if (request === searchRequest) loading.value = false
  }
}

const debouncedSearch = useDebounceFn(search, 250)

watch(query, () => {
  activeIndex.value = -1
  if (query.value.trim().length < 2) {
    searchRequest += 1
    loading.value = false
    results.value = []
    showResults.value = false
    return
  }
  void debouncedSearch()
})

watch(() => props.modelValue, (value) => {
  if (value) return
  searchRequest += 1
  query.value = ''
  results.value = []
  loading.value = false
  showResults.value = false
  error.value = ''
  activeIndex.value = -1
})

function selectStudent(student: EnrollmentStudent) {
  searchRequest += 1
  emit('update:modelValue', student.id)
  emit('select', student)
  showResults.value = false
  results.value = []
  loading.value = false
  error.value = ''
  activeIndex.value = -1
}

function clear() {
  searchRequest += 1
  emit('update:modelValue', '')
  emit('select', null)
  query.value = ''
  results.value = []
  loading.value = false
  showResults.value = false
  error.value = ''
}

function moveActive(step: number) {
  if (results.value.length === 0) return
  activeIndex.value = (activeIndex.value + step + results.value.length) % results.value.length
}

function chooseActive() {
  const student = results.value[activeIndex.value]
  if (student) selectStudent(student)
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    moveActive(1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    moveActive(-1)
  } else if (event.key === 'Enter' && showResults.value) {
    event.preventDefault()
    if (activeIndex.value >= 0) chooseActive()
  } else if (event.key === 'Escape') {
    showResults.value = false
    activeIndex.value = -1
  }
}

function showExistingResults() {
  if (query.value.trim().length >= 2) showResults.value = true
}
</script>

<template>
  <div class="space-y-2">
    <Label v-if="!selected" :for="searchId">Student</Label>
    <p v-else class="text-sm font-medium text-navy">
      Student
    </p>

    <div v-if="selected" class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-paper px-3 py-2">
      <span class="text-sm text-navy">
        <span class="font-medium">{{ selectedLabel }}</span>
      </span>
      <Button
        variant="ghost"
        size="sm"
        type="button"
        :disabled="disabled"
        @click="clear"
      >
        Change
      </Button>
    </div>

    <template v-else>
      <div class="relative">
        <input
          :id="searchId"
          v-model="query"
          type="search"
          role="combobox"
          aria-autocomplete="list"
          autocomplete="off"
          placeholder="Search by name, student number or email"
          class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
          :disabled="disabled"
          :aria-describedby="hintId"
          :aria-expanded="showResults"
          :aria-controls="resultsId"
          :aria-activedescendant="activeIndex >= 0 ? `${resultsId}-${activeIndex}` : undefined"
          @keydown="onKeydown"
          @focus="showExistingResults"
        >
        <p :id="hintId" class="mt-1 text-xs text-slate">
          Type at least 2 characters. Only active students are listed.
        </p>
      </div>

      <div v-if="loading" class="text-sm text-slate" role="status">
        Searching…
      </div>
      <p v-else-if="error" class="text-sm text-danger" role="alert">
        {{ error }}
      </p>

      <p v-if="showResults && !loading && !error && results.length === 0" class="rounded-lg border border-line bg-paper px-3 py-2 text-sm text-slate" role="status">
        No active students match “{{ query.trim() }}”.
      </p>

      <ul
        v-if="showResults && !loading && !error && results.length > 0"
        :id="resultsId"
        class="max-h-56 space-y-1 overflow-auto rounded-lg border border-line bg-white p-1"
        role="listbox"
        aria-label="Student search results"
      >
        <li
          v-for="(student, index) in results"
          :id="`${resultsId}-${index}`"
          :key="student.id"
          role="option"
          :aria-selected="index === activeIndex"
          class="cursor-pointer rounded-md px-3 py-2 text-sm hover:bg-paper"
          :class="index === activeIndex ? 'bg-paper' : ''"
          @click="selectStudent(student)"
          @mousemove="activeIndex = index"
        >
          <span class="block font-medium text-navy">{{ student.name }}</span>
          <span class="block text-xs text-slate">
            {{ student.studentProfile?.studentNo ?? 'No student number' }} · {{ placementLabel(student) }}
          </span>
        </li>
      </ul>
      <p class="sr-only" aria-live="polite">
        {{ results.length }} student{{ results.length === 1 ? '' : 's' }} found
      </p>
    </template>
  </div>
</template>
