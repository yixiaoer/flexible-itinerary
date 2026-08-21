import type { ActivityKind, Block, Daypart, Trip } from '../types'
import { uid } from './id'

const VALID_KINDS = new Set<ActivityKind>([
  'sightseeing',
  'food',
  'transport',
  'flight',
  'train',
  'hotel',
  'show',
  'outdoor',
  'indoor',
  'rest',
  'other',
])

const VALID_DAYPARTS = new Set<Daypart>(['ANY', 'AM', 'PM', 'EVE'])
const ROOT_KEYS = new Set(['candidates'])
const CANDIDATE_KEYS = new Set([
  'kind',
  'title',
  'place',
  'granularity',
  'daypart',
  'durationMin',
  'notes',
  'locked',
  'optional',
])
const PLACE_KEYS = new Set(['name', 'intro', 'address', 'indoor', 'openHoursHint'])

export class CandidateValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CandidateValidationError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) throw new CandidateValidationError(`${path} must be an object`)
  return value
}

function assertOnlyKeys(value: Record<string, unknown>, allowed: Set<string>, path: string) {
  const extra = Object.keys(value).filter((key) => !allowed.has(key))
  if (extra.length > 0) {
    throw new CandidateValidationError(`${path} has unsupported fields: ${extra.join(', ')}`)
  }
}

function requiredString(
  value: unknown,
  path: string,
  maxLength: number,
): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new CandidateValidationError(`${path} must be a non-empty string`)
  }
  const text = value.trim()
  if (text.length > maxLength) {
    throw new CandidateValidationError(`${path} must be at most ${maxLength} characters`)
  }
  return text
}

function optionalString(
  value: unknown,
  path: string,
  maxLength: number,
): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') {
    throw new CandidateValidationError(`${path} must be a string`)
  }
  const text = value.trim()
  if (text.length > maxLength) {
    throw new CandidateValidationError(`${path} must be at most ${maxLength} characters`)
  }
  return text || undefined
}

function parseCandidate(value: unknown, index: number): Block {
  const path = `candidates[${index}]`
  const raw = assertRecord(value, path)
  assertOnlyKeys(raw, CANDIDATE_KEYS, path)

  const title = requiredString(raw.title, `${path}.title`, 100)
  const placeRaw = assertRecord(raw.place, `${path}.place`)
  assertOnlyKeys(placeRaw, PLACE_KEYS, `${path}.place`)
  const placeName = requiredString(placeRaw.name, `${path}.place.name`, 120)

  if (typeof raw.kind !== 'string' || !VALID_KINDS.has(raw.kind as ActivityKind)) {
    throw new CandidateValidationError(`${path}.kind is not supported`)
  }
  if (raw.granularity !== 'flexible') {
    throw new CandidateValidationError(`${path}.granularity must be "flexible"`)
  }
  if (typeof raw.daypart !== 'string' || !VALID_DAYPARTS.has(raw.daypart as Daypart)) {
    throw new CandidateValidationError(`${path}.daypart is not supported`)
  }
  if (raw.locked !== false) {
    throw new CandidateValidationError(`${path}.locked must be false`)
  }
  if (raw.optional !== true) {
    throw new CandidateValidationError(`${path}.optional must be true`)
  }
  if (placeRaw.indoor !== undefined && typeof placeRaw.indoor !== 'boolean') {
    throw new CandidateValidationError(`${path}.place.indoor must be a boolean`)
  }

  let durationMin: number | undefined
  if (raw.durationMin !== undefined) {
    if (
      typeof raw.durationMin !== 'number' ||
      !Number.isInteger(raw.durationMin) ||
      raw.durationMin < 15 ||
      raw.durationMin > 12 * 60
    ) {
      throw new CandidateValidationError(`${path}.durationMin must be an integer from 15 to 720`)
    }
    durationMin = raw.durationMin
  }

  return {
    id: uid('blk'),
    kind: raw.kind as ActivityKind,
    title,
    place: {
      name: placeName,
      intro: optionalString(placeRaw.intro, `${path}.place.intro`, 500),
      address: optionalString(placeRaw.address, `${path}.place.address`, 240),
      indoor: placeRaw.indoor as boolean | undefined,
      openHoursHint: optionalString(
        placeRaw.openHoursHint,
        `${path}.place.openHoursHint`,
        80,
      ),
    },
    sourcePlaceKey: normalizeCandidateKey(placeName || title),
    granularity: 'flexible',
    daypart: raw.daypart as Daypart,
    durationMin,
    notes: optionalString(raw.notes, `${path}.notes`, 500),
    locked: false,
    optional: true,
  }
}

/** Parse an AI response without repairing or coercing invalid fields. */
export function validateCandidatePayload(payload: unknown): Block[] {
  const root = assertRecord(payload, 'response')
  assertOnlyKeys(root, ROOT_KEYS, 'response')
  if (!Array.isArray(root.candidates)) {
    throw new CandidateValidationError('response.candidates must be an array')
  }
  if (root.candidates.length < 1 || root.candidates.length > 6) {
    throw new CandidateValidationError('response.candidates must contain 1 to 6 items')
  }
  return root.candidates.map(parseCandidate)
}

export function normalizeCandidateKey(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, '')
}

function identityKeys(block: Block): string[] {
  return [block.sourcePlaceKey, block.title, block.place?.name]
    .filter((value): value is string => Boolean(value?.trim()))
    .map(normalizeCandidateKey)
    .filter(Boolean)
}

/** Remove model suggestions already present in the trip or duplicated in the same response. */
export function dedupeCandidateBlocks(trip: Trip, candidates: Block[]): Block[] {
  const existingBlocks = [
    ...trip.days.flatMap((day) => day.blocks),
    ...trip.unscheduled,
  ]
  const seen = new Set(existingBlocks.flatMap(identityKeys))
  trip.meta.mustVisit.forEach((name) => seen.add(normalizeCandidateKey(name)))

  return candidates.filter((candidate) => {
    const keys = identityKeys(candidate)
    if (keys.length === 0 || keys.some((key) => seen.has(key))) return false
    keys.forEach((key) => seen.add(key))
    return true
  })
}
