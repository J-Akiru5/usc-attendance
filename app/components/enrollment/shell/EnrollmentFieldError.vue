<script setup lang="ts">
interface Props {
  id: string
  message?: string
}

withDefaults(defineProps<Props>(), {
  message: ''
})
</script>

<template>
  <p v-if="message" :id="id" class="mt-1 text-xs font-medium text-danger">
    {{ message }}
  </p>
</template>
