<script setup lang="ts">
import { computed } from 'vue'
import { useAuthStore } from '@/stores/auth'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import QrSheetPanel from '@/components/enrollment/qr/QrSheetPanel.vue'
import PhotoApprovalQueue from '@/components/enrollment/qr/PhotoApprovalQueue.vue'

/**
 * ID / QR workbench (T-0024): printable QR sheets and the student-photo review
 * queue. Managers generate and review; staff may open the page but the API
 * refuses every write (D-ENR-04), so the panels are hidden rather than shown
 * broken.
 */
definePageMeta({ layout: 'dashboard', requiresAuth: true, roles: ['super_admin', 'staff'] })

const auth = useAuthStore()
const canManage = computed(() => auth.user?.role === 'super_admin' || auth.canManageSettings === true)
</script>

<template>
  <div class="space-y-5">
    <div class="rounded-2xl bg-gradient-to-br from-navy-deep via-navy to-navy-light p-6 text-white">
      <div class="mb-1 text-xs font-bold uppercase tracking-widest text-gold">
        Enrollment · ID &amp; QR
      </div>
      <h1 class="text-2xl font-bold">
        Student IDs, QR sheets and photos
      </h1>
      <p class="mt-1 text-sm text-white/75">
        Print the persistent student-ID QR and review profile photos. The printed code opens a
        profile for photo confirmation at the door; it is never a public URL.
      </p>
    </div>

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
          Read-only access
        </p>
        <p class="mt-1 text-sm text-slate">
          Staff can see student records, but generating QR sheets and approving photos needs
          <span class="font-semibold">settings.manage</span>. Ask a manager to do this step.
        </p>
      </CardContent>
    </Card>

    <template v-else>
      <QrSheetPanel />
      <PhotoApprovalQueue />
    </template>
  </div>
</template>
