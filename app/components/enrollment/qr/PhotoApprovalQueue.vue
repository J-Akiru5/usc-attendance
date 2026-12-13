<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { api } from '@/lib/api'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import StudentPhoto from '@/components/enrollment/qr/StudentPhoto.vue'

/**
 * The manager review queue for student profile photos (D-ENR-22). A photo is
 * uploaded as `pending`; approving it points the student record at it, rejecting
 * it keeps the image for the review history. Staff cannot call this: the API
 * requires `settings.manage`.
 */
interface QueuePhoto {
  id: string
  userId: string
  name: string
  studentNo: string | null
  studentStatus: string | null
  yearLevel: number | null
  college: string | null
  program: string | null
  section: string | null
  isCurrentApproved: boolean
  status: 'pending' | 'approved' | 'rejected'
  mime: string
  size: number
  createdAt: string
}

type ReviewTab = 'pending' | 'rejected'

const tab = ref<ReviewTab>('pending')
const rows = ref<QueuePhoto[]>([])
const pending = ref(0)
const loading = ref(false)
const error = ref('')
const notice = ref('')
const busy = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try {
    const res = await api.get<{ photos: QueuePhoto[], pending: number }>(
      `/enrollment/students/queue/photo?status=${tab.value}`
    )
    rows.value = res.photos
    pending.value = res.pending
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : 'Could not load the photo queue'
  } finally {
    loading.value = false
  }
}

async function review(photo: QueuePhoto, action: 'approve' | 'reject') {
  if (busy.value) return
  busy.value = `${photo.id}:${action}`
  error.value = ''
  notice.value = ''
  try {
    await api.post(`/enrollment/students/${photo.userId}/photo/approve`, {
      action,
      photoId: photo.id
    })
    notice.value = action === 'approve'
      ? `Approved ${photo.name}'s photo.`
      : `Rejected ${photo.name}'s photo.`
    await load()
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : 'Could not review that photo'
  } finally {
    busy.value = ''
  }
}

function placement(photo: QueuePhoto): string {
  return [photo.college, photo.program, photo.yearLevel ? `Year ${photo.yearLevel}` : null, photo.section]
    .filter(Boolean)
    .join(' · ')
}

onMounted(load)
watch(tab, load)
</script>

<template>
  <Card>
    <CardContent class="space-y-3 p-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-sm font-bold uppercase tracking-wide text-slate">
            Photo approval queue
          </h2>
          <p class="text-xs text-slate">
            {{ pending }} photo{{ pending === 1 ? '' : 's' }} waiting for review.
          </p>
        </div>
        <div class="flex gap-1" aria-label="Photo queue status">
          <button
            type="button"
            :aria-pressed="tab === 'pending'"
            class="min-h-9 rounded-lg px-3 py-1.5 text-xs font-semibold"
            :class="tab === 'pending' ? 'bg-navy text-white' : 'border border-line text-navy hover:bg-paper'"
            @click="tab = 'pending'"
          >
            Pending
          </button>
          <button
            type="button"
            :aria-pressed="tab === 'rejected'"
            class="min-h-9 rounded-lg px-3 py-1.5 text-xs font-semibold"
            :class="tab === 'rejected' ? 'bg-navy text-white' : 'border border-line text-navy hover:bg-paper'"
            @click="tab = 'rejected'"
          >
            Rejected
          </button>
        </div>
      </div>

      <p v-if="error" role="alert" class="rounded-lg border-l-4 border-danger bg-danger/10 px-3 py-2 text-xs font-semibold text-danger">
        {{ error }}
      </p>
      <p v-if="notice" role="status" class="rounded-lg border-l-4 border-success bg-success/10 px-3 py-2 text-xs font-semibold text-success">
        {{ notice }}
      </p>

      <p v-if="loading" class="text-sm text-slate">
        Loading photos…
      </p>
      <p v-else-if="rows.length === 0" class="rounded-lg border border-dashed border-line px-4 py-8 text-center text-sm text-slate">
        <template v-if="tab === 'pending'">
          No photos are waiting for review. Uploads appear here as soon as a student or manager adds one.
        </template>
        <template v-else>
          No rejected photos.
        </template>
      </p>

      <ul v-else class="divide-y divide-line">
        <li v-for="photo in rows" :key="photo.id" class="flex flex-wrap items-center gap-3 py-3 sm:flex-nowrap">
          <div class="h-20 w-16 shrink-0 overflow-hidden rounded-lg border border-line bg-paper">
            <StudentPhoto
              :student-id="photo.userId"
              :status="photo.status"
              :alt="`Photo of ${photo.name}`"
            />
          </div>
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-semibold text-navy">
              {{ photo.name }}
            </p>
            <p class="font-mono text-xs text-slate">
              {{ photo.studentNo || 'No student number' }}
            </p>
            <p class="truncate text-xs text-slate">
              {{ placement(photo) || 'No placement' }}
            </p>
            <p class="text-[11px] text-slate">
              Uploaded {{ new Date(photo.createdAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila' }) }}
              · {{ Math.round(photo.size / 1024) }} KB
              <Badge v-if="photo.isCurrentApproved" variant="success" class="ml-1">
                Current
              </Badge>
            </p>
          </div>
          <div v-if="photo.status === 'pending'" class="flex shrink-0 gap-2">
            <Button
              size="sm"
              :disabled="!!busy"
              @click="review(photo, 'approve')"
            >
              {{ busy === `${photo.id}:approve` ? 'Approving…' : 'Approve' }}
            </Button>
            <Button
              size="sm"
              variant="outline"
              :disabled="!!busy"
              @click="review(photo, 'reject')"
            >
              {{ busy === `${photo.id}:reject` ? 'Rejecting…' : 'Reject' }}
            </Button>
          </div>
        </li>
      </ul>
    </CardContent>
  </Card>
</template>
