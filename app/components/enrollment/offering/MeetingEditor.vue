<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import Button from '@/components/ui/Button.vue'
import Label from '@/components/ui/Label.vue'
import type { Meeting } from './utils'
import { DAY_NAMES, formatMeeting, meetingsOverlap, minutesToTime, timeToMinutes } from './utils'

interface NamedMeetings {
  label: string
  meetings: Meeting[]
}

interface EditableMeeting {
  id?: string
  dayOfWeek: number
  start: string
  end: string
  room: string
}

const props = withDefaults(defineProps<{
  modelValue: Meeting[]
  /** Meetings of other live offerings, for advisory conflict warnings. */
  otherMeetings?: NamedMeetings[]
  disabled?: boolean
}>(), {
  otherMeetings: () => [],
  disabled: false
})

const emit = defineEmits<{
  'update:modelValue': [value: Meeting[]]
}>()

const uid = useId()
const rows = ref<EditableMeeting[]>([])
let lastEmitted = ''

function toEditable(meeting: Meeting): EditableMeeting {
  return {
    id: meeting.id,
    dayOfWeek: meeting.dayOfWeek,
    start: minutesToTime(meeting.startMinute),
    end: minutesToTime(meeting.endMinute),
    room: meeting.room ?? ''
  }
}

function toMeeting(row: EditableMeeting): Meeting {
  return {
    ...(row.id ? { id: row.id } : {}),
    dayOfWeek: Number(row.dayOfWeek),
    startMinute: timeToMinutes(row.start),
    endMinute: timeToMinutes(row.end),
    room: row.room.trim() || null
  }
}

watch(() => props.modelValue, (value) => {
  const signature = JSON.stringify(value)
  if (signature === lastEmitted) return
  rows.value = value.map(toEditable)
}, { immediate: true, deep: true })

function commit() {
  const meetings = rows.value.map(toMeeting)
  lastEmitted = JSON.stringify(meetings)
  emit('update:modelValue', meetings)
}

function addMeeting() {
  rows.value = [
    ...rows.value,
    { dayOfWeek: 1, start: '07:30', end: '09:00', room: '' }
  ]
  commit()
}

function removeMeeting(index: number) {
  rows.value = rows.value.filter((_, position) => position !== index)
  commit()
}

interface RowIssue {
  index: number
  message: string
}

const rowIssues = computed<RowIssue[]>(() => {
  const issues: RowIssue[] = []
  const seen = new Set<string>()
  rows.value.forEach((row, index) => {
    const start = timeToMinutes(row.start)
    const end = timeToMinutes(row.end)
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      issues.push({ index, message: 'Choose a start and end time.' })
      return
    }
    if (start >= end) {
      issues.push({ index, message: 'The end time must be after the start time.' })
      return
    }
    const key = `${row.dayOfWeek}-${start}`
    if (seen.has(key)) {
      issues.push({ index, message: 'Another meeting already starts at this time. Change the start time.' })
      return
    }
    seen.add(key)
  })
  return issues
})

const warnings = computed(() => {
  const found: Array<{ key: string, label: string, meeting: string }> = []
  const seen = new Set<string>()

  const valid = rows.value
    .map((row, index) => ({ index, meeting: toMeeting(row) }))
    .filter(({ meeting }) =>
      Number.isFinite(meeting.startMinute)
      && Number.isFinite(meeting.endMinute)
      && meeting.startMinute < meeting.endMinute
    )

  for (let first = 0; first < valid.length; first += 1) {
    for (let second = first + 1; second < valid.length; second += 1) {
      const a = valid[first]
      const b = valid[second]
      if (!a || !b) continue
      if (!meetingsOverlap(a.meeting, b.meeting)) continue
      const key = `self-${a.index}-${b.index}`
      if (seen.has(key)) continue
      seen.add(key)
      found.push({
        key,
        label: `Meeting ${b.index + 1}`,
        meeting: formatMeeting(a.meeting)
      })
    }
  }

  for (const { meeting } of valid) {
    for (const other of props.otherMeetings) {
      if (other.meetings.some(candidate => meetingsOverlap(meeting, candidate))) {
        const key = `${other.label}-${meeting.dayOfWeek}-${meeting.startMinute}`
        if (seen.has(key)) continue
        seen.add(key)
        found.push({ key, label: other.label, meeting: formatMeeting(meeting) })
      }
    }
  }
  return found
})

function rowErrorId(index: number) {
  return `${uid}-meeting-${index}-error`
}
</script>

<template>
  <fieldset class="space-y-3" :disabled="disabled">
    <legend class="text-sm font-semibold text-navy">
      Meetings
    </legend>
    <p class="text-xs text-slate">
      Times use the campus clock. Overlaps are checked again by the server when you save.
    </p>

    <div
      v-if="rows.length === 0"
      class="rounded-lg border border-dashed border-line bg-paper px-4 py-3 text-sm text-slate"
    >
      No meetings yet. A class without a meeting has no schedule.
    </div>

    <div v-for="(row, index) in rows" :key="row.id ?? `new-${index}`" class="rounded-lg border border-line bg-paper p-3 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs font-bold uppercase tracking-wider text-slate">
          Meeting {{ index + 1 }}
        </span>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          :disabled="disabled"
          @click="removeMeeting(index)"
        >
          Remove
        </Button>
      </div>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div class="space-y-1">
          <Label :for="`${uid}-day-${index}`">Day</Label>
          <select
            :id="`${uid}-day-${index}`"
            v-model.number="row.dayOfWeek"
            class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
            :disabled="disabled"
            @change="commit"
          >
            <option v-for="(day, dayIndex) in DAY_NAMES" :key="day" :value="dayIndex + 1">
              {{ day }}
            </option>
          </select>
        </div>
        <div class="space-y-1">
          <Label :for="`${uid}-start-${index}`">Start</Label>
          <input
            :id="`${uid}-start-${index}`"
            v-model="row.start"
            type="time"
            class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
            :disabled="disabled"
            :aria-invalid="rowIssues.some(issue => issue.index === index)"
            :aria-describedby="rowIssues.some(issue => issue.index === index) ? rowErrorId(index) : undefined"
            @input="commit"
          >
        </div>
        <div class="space-y-1">
          <Label :for="`${uid}-end-${index}`">End</Label>
          <input
            :id="`${uid}-end-${index}`"
            v-model="row.end"
            type="time"
            class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
            :disabled="disabled"
            :aria-invalid="rowIssues.some(issue => issue.index === index)"
            :aria-describedby="rowIssues.some(issue => issue.index === index) ? rowErrorId(index) : undefined"
            @input="commit"
          >
        </div>
        <div class="space-y-1">
          <Label :for="`${uid}-room-${index}`">Room</Label>
          <input
            :id="`${uid}-room-${index}`"
            v-model="row.room"
            type="text"
            maxlength="40"
            placeholder="Room 204"
            class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
            :disabled="disabled"
            @input="commit"
          >
        </div>
      </div>

      <p
        v-for="issue in rowIssues.filter(item => item.index === index)"
        :id="rowErrorId(index)"
        :key="issue.message"
        class="text-xs text-danger"
      >
        {{ issue.message }}
      </p>
    </div>

    <Button
      type="button"
      variant="outline"
      size="sm"
      :disabled="disabled"
      @click="addMeeting"
    >
      Add meeting
    </Button>

    <div
      v-if="warnings.length > 0"
      class="rounded-lg border border-gold/40 bg-gold/10 px-4 py-3 text-sm text-gold-dark"
      role="status"
      aria-live="polite"
    >
      <p class="font-semibold">
        Possible schedule overlap
      </p>
      <ul class="mt-1 list-disc space-y-1 pl-5">
        <li v-for="warning in warnings" :key="warning.key">
          {{ warning.meeting }} overlaps {{ warning.label }}.
        </li>
      </ul>
      <p class="mt-1 text-xs">
        Meetings in the same offering cannot overlap. Overlaps with another class are shown here for review.
      </p>
    </div>

    <ul v-if="rows.length > 0" class="sr-only" aria-label="Current meetings">
      <li v-for="(row, index) in rows" :key="`summary-${index}`">
        {{ formatMeeting(toMeeting(row)) }}
      </li>
    </ul>
  </fieldset>
</template>
