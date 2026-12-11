import { ApiError } from '@/lib/api'

/**
 * Shared adapter for the enrollment admin UI. The enrollment routes are being
 * built in parallel (T-0015…T-0019), so the UI accepts the documented list
 * envelopes plus the common `{ rows }`/array variants and never crashes on a
 * missing collection.
 */
export interface ListPage<T> {
  rows: T[]
  total: number
  page: number
  pageSize: number
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

/** Reads the first array found under `keys`, then the common fallbacks. */
export function readList<T>(payload: unknown, ...keys: string[]): ListPage<T> {
  if (Array.isArray(payload)) {
    return { rows: payload as T[], total: payload.length, page: 1, pageSize: payload.length || 50 }
  }

  const body = asRecord(payload)
  let candidate: unknown
  for (const key of [...keys, 'rows', 'data', 'items']) {
    if (Array.isArray(body[key])) {
      candidate = body[key]
      break
    }
  }

  const rows = Array.isArray(candidate) ? candidate as T[] : []
  const total = Number(body.total ?? body.count ?? rows.length)
  const page = Number(body.page ?? 1)
  const pageSize = Number(body.pageSize ?? (rows.length || 50))

  return {
    rows,
    total: Number.isFinite(total) ? total : rows.length,
    page: Number.isFinite(page) && page > 0 ? page : 1,
    pageSize: Number.isFinite(pageSize) && pageSize > 0 ? pageSize : 50
  }
}

export function readArray<T>(payload: unknown, ...keys: string[]): T[] {
  return readList<T>(payload, ...keys).rows
}

/** Unwraps `{ offering: {...} }`-style detail responses. */
export function unwrapRecord(payload: unknown, key: string): Record<string, unknown> {
  const body = asRecord(payload)
  const nested = asRecord(body[key])
  return Object.keys(nested).length > 0 ? nested : body
}

export function apiErrorMessage(error: unknown, action: string): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'Your session has expired. Sign in again to continue.'
    if (error.status === 403) return `You do not have permission to ${action}. Staff accounts can view enrollment but cannot change it.`
    if (error.status === 404) return 'That record could not be found. It may have been removed, or the enrollment API is still being deployed.'
    if (error.status === 0) return 'You appear to be offline. Reconnect and try again.'
    if (error.status === 400 || error.status === 409 || error.status === 422) return error.message
  }
  return error instanceof Error && error.message ? error.message : `Could not ${action}.`
}
