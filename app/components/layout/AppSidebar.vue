<script setup lang="ts">
import { useAuthStore } from '@/stores/auth'
import { useRoute } from 'vue-router'
import { cn } from '@/lib/utils'

const auth = useAuthStore()
const route = useRoute()

const navItems = [
  { label: 'Dashboard', to: '/dashboard', icon: '⊞', roles: ['super_admin', 'staff', 'client', 'student'] },
  { label: 'Events', to: '/manage/events', icon: '📅', roles: ['super_admin', 'staff'] },
  { label: 'Calendar', to: '/manage/calendar', icon: '🗓', roles: ['super_admin', 'staff', 'client'] },
  { label: 'Check In', to: '/check-in', icon: '📍', roles: ['super_admin', 'staff', 'client'] },
  { label: 'Office Duty', to: '/duty', icon: '🏠', roles: ['super_admin', 'staff', 'client'] },
  { label: 'Scan QR', to: '/scan', icon: '📷', roles: ['super_admin', 'staff'] },
  { label: 'Enrollment', to: '/manage/enrollment', icon: '📚', roles: ['super_admin', 'staff', 'client'] },
  { label: 'Students', to: '/manage/students', icon: '🎓', roles: ['super_admin'] },
  { label: 'Finance', to: '/manage/finance', icon: '💰', roles: ['super_admin', 'staff'] },
  { label: 'Academics', to: '/manage/academics', icon: '🏛', roles: ['super_admin', 'staff', 'client'], managers: true },
  { label: 'Documents', to: '/manage/documents', icon: '📜', roles: ['super_admin', 'staff'] },
  { label: 'Settings', to: '/manage/settings', icon: '⚙', roles: ['super_admin', 'staff', 'client'], managers: true },
  { label: 'Schedules', to: '/manage/schedules', icon: '📋', roles: ['super_admin'] }
]

function isActive(to: string) {
  if (to === '/') return route.path === '/'
  return route.path.startsWith(to)
}
</script>

<template>
  <aside class="hidden md:flex w-60 flex-col bg-navy-deep text-white min-h-screen">
    <div class="p-6 border-b border-white/10">
      <div class="flex items-center gap-3">
        <img src="/logo/USC_logo.webp" alt="USC Logo" class="w-10 h-10 rounded-full object-cover border border-gold">
        <div>
          <div class="text-xs tracking-widest uppercase text-gold-soft font-mono">
            Officer Portal
          </div>
        </div>
      </div>
    </div>

    <nav aria-label="Portal sections" class="flex-1 p-4 space-y-1">
      <template v-for="item in navItems" :key="item.to">
        <NuxtLink
          v-if="item.roles.includes(auth.user?.role || '') && (!item.managers || auth.canManageSettings)"
          :to="item.to"
          :aria-current="isActive(item.to) ? 'page' : undefined"
          :class="cn(
            'w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors',
            isActive(item.to)
              ? 'bg-white/10 text-white'
              : 'text-white/75 hover:text-white hover:bg-white/5'
          )"
        >
          <span class="w-5 h-5 flex items-center justify-center text-xs opacity-70" aria-hidden="true">
            {{ item.icon }}
          </span>
          {{ item.label }}
        </NuxtLink>
      </template>
    </nav>

    <div class="p-4 border-t border-white/10">
      <div class="text-xs text-white/70 font-mono">
        ISUFST · Dingle Campus
      </div>
    </div>
  </aside>
</template>
