<script setup lang="ts">
import { useRoute } from 'vue-router'
import { cn } from '@/lib/utils'

interface Tab {
  label: string
  to: string
}

const tabs: Tab[] = [
  { label: 'Overview', to: '/manage/enrollment' },
  { label: 'Semesters', to: '/manage/enrollment/semesters' },
  { label: 'Courses', to: '/manage/enrollment/courses' },
  { label: 'Curriculum', to: '/manage/enrollment/curriculum' },
  { label: 'Offerings', to: '/manage/enrollment/offerings' },
  { label: 'Enrollments', to: '/manage/enrollment/enrollments' },
  { label: 'Students', to: '/manage/enrollment/students' },
  { label: 'ID/QR', to: '/manage/enrollment/id-qr' },
  { label: 'Import', to: '/manage/enrollment/import' }
]

const route = useRoute()

function isActive(to: string): boolean {
  if (to === '/manage/enrollment') {
    return route.path === to || route.path === `${to}/`
  }
  return route.path.startsWith(to)
}
</script>

<template>
  <nav aria-label="Enrollment sections">
    <ul class="flex flex-wrap gap-1 rounded-xl border border-line bg-paper-panel p-1">
      <li v-for="tab in tabs" :key="tab.to">
        <NuxtLink
          :to="tab.to"
          :aria-current="isActive(tab.to) ? 'page' : undefined"
          :class="cn(
            'inline-flex min-h-10 items-center rounded-lg px-3 py-2 text-sm font-medium transition-colors',
            isActive(tab.to)
              ? 'bg-navy text-white'
              : 'text-slate hover:bg-paper hover:text-navy'
          )"
        >
          {{ tab.label }}
        </NuxtLink>
      </li>
    </ul>
  </nav>
</template>
