<!--
  Geofence calibration (D-ENR-23, T-0025).

  Mount point (integration agent): in `app/pages/manage/events/[id].vue`, in the
  event detail panel next to the existing LocationPicker, e.g.

    <GeofenceCalibration
      :event-id="events.currentEvent.id"
      :lat="events.currentEvent.lat"
      :lng="events.currentEvent.lng"
      :radius-meters="events.currentEvent.radiusMeters"
      @saved="events.reload?.()"
    />

  The component saves through PATCH /api/events/:id (falling back to PUT while
  the route only exposes PUT). It does not edit the event page itself.
-->
<script setup lang="ts">
import { ref, watch } from 'vue'
import { api } from '@/lib/api'
import { useGeolocation } from '@/composables/useGeolocation'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import Button from '@/components/ui/Button.vue'
import Label from '@/components/ui/Label.vue'

const props = defineProps<{
  eventId: string
  lat: number
  lng: number
  radiusMeters: number
}>()

const emit = defineEmits<{
  saved: [value: { lat: number, lng: number, radiusMeters: number }]
}>()

const geo = useGeolocation()

const latInput = ref(String(props.lat))
const lngInput = ref(String(props.lng))
const radiusInput = ref(String(props.radiusMeters))
const busy = ref(false)
const locating = ref(false)
const error = ref('')
const notice = ref('')

watch(() => [props.lat, props.lng, props.radiusMeters] as const, ([lat, lng, radius]) => {
  latInput.value = String(lat)
  lngInput.value = String(lng)
  radiusInput.value = String(radius)
})

async function useMyLocation() {
  locating.value = true
  error.value = ''
  notice.value = ''
  try {
    const here = await geo.getPosition()
    latInput.value = String(Number(here.lat.toFixed(6)))
    lngInput.value = String(Number(here.lng.toFixed(6)))
    notice.value = geo.accuracy.value
      ? `Location captured (±${Math.round(geo.accuracy.value)} m). Set the radius and save.`
      : 'Location captured. Set the radius and save.'
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : 'Could not read your location'
  } finally {
    locating.value = false
  }
}

function validate(): { lat: number, lng: number, radiusMeters: number } | null {
  const lat = Number(latInput.value)
  const lng = Number(lngInput.value)
  const radius = Number(radiusInput.value)
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    error.value = 'Latitude must be between -90 and 90.'
    return null
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    error.value = 'Longitude must be between -180 and 180.'
    return null
  }
  if (!Number.isInteger(radius) || radius < 10 || radius > 5000) {
    error.value = 'Radius must be a whole number from 10 to 5000 metres.'
    return null
  }
  error.value = ''
  return { lat, lng, radiusMeters: radius }
}

async function save() {
  if (busy.value) return
  const value = validate()
  if (!value) return

  busy.value = true
  notice.value = ''
  try {
    await api.patch(`/events/${props.eventId}/geofence`, value)
    notice.value = `Geofence saved: ${value.radiusMeters} m around ${value.lat.toFixed(5)}, ${value.lng.toFixed(5)}.`
    emit('saved', value)
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : 'Could not save the geofence'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Card>
    <CardContent class="space-y-3 p-4">
      <div>
        <h2 class="text-sm font-bold uppercase tracking-wide text-slate">
          Geofence calibration
        </h2>
        <p class="text-xs text-slate">
          The venue centre and radius used by QR check-in. Every attendance row stores the distance
          and whether the scan was inside.
        </p>
      </div>

      <div class="grid gap-3 sm:grid-cols-3">
        <div class="space-y-1">
          <Label for="geofence-lat">
            Latitude
          </Label>
          <input
            id="geofence-lat"
            v-model="latInput"
            type="number"
            step="0.000001"
            min="-90"
            max="90"
            inputmode="decimal"
            class="w-full rounded-lg border border-line px-3 py-2 text-sm"
          >
        </div>
        <div class="space-y-1">
          <Label for="geofence-lng">
            Longitude
          </Label>
          <input
            id="geofence-lng"
            v-model="lngInput"
            type="number"
            step="0.000001"
            min="-180"
            max="180"
            inputmode="decimal"
            class="w-full rounded-lg border border-line px-3 py-2 text-sm"
          >
        </div>
        <div class="space-y-1">
          <Label for="geofence-radius">
            Radius (metres)
          </Label>
          <input
            id="geofence-radius"
            v-model="radiusInput"
            type="number"
            step="1"
            min="10"
            max="5000"
            inputmode="numeric"
            class="w-full rounded-lg border border-line px-3 py-2 text-sm"
          >
        </div>
      </div>

      <p v-if="error" role="alert" class="rounded-lg border-l-4 border-danger bg-danger/10 px-3 py-2 text-xs font-semibold text-danger">
        {{ error }}
      </p>
      <p v-if="notice" role="status" class="rounded-lg border-l-4 border-success bg-success/10 px-3 py-2 text-xs font-semibold text-success">
        {{ notice }}
      </p>

      <div class="flex flex-wrap gap-2">
        <Button variant="outline" :disabled="locating || busy" @click="useMyLocation">
          {{ locating ? 'Locating…' : 'Use my location' }}
        </Button>
        <Button :disabled="busy || !eventId" @click="save">
          {{ busy ? 'Saving…' : 'Save geofence' }}
        </Button>
      </div>
      <p class="text-[11px] text-slate">
        Allow ±100 m GPS accuracy at the door, the same allowance the scanner uses.
      </p>
    </CardContent>
  </Card>
</template>
