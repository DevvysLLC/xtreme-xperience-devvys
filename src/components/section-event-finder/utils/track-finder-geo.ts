import type { EventDataFragment } from '../../../core/dato/fragments/event-data.typegen'
import type { TrackDataFragment } from '../../../core/dato/fragments/track-data.typegen'
import { getRecordLink } from '../../../utils/get-record-link'
import { isEventPassed } from '../../../utils/is-event-passed'

// Exact lower-48 Albers Equal-Area Conic projection fitted to the US Atlas 600x600 SVG
// (phi1 = 29.5 deg, phi2 = 45.5 deg, lon0 = -96 deg; RMS error < 0.0005px)
const DEG_TO_RAD = Math.PI / 180
const ALBERS_PHI1 = 29.5 * DEG_TO_RAD
const ALBERS_PHI2 = 45.5 * DEG_TO_RAD
const ALBERS_LON0 = -96 * DEG_TO_RAD
const ALBERS_N = 0.5 * (Math.sin(ALBERS_PHI1) + Math.sin(ALBERS_PHI2))
const ALBERS_C =
  Math.cos(ALBERS_PHI1) ** 2 + 2 * ALBERS_N * Math.sin(ALBERS_PHI1)
const ALBERS_SCALE = 781.1678061317392
const ALBERS_TX = 306.16037188859366
const ALBERS_TY = -704.3935615881936

export const projectLatLonToSvg = (
  lat: number,
  lon: number
): { x: number; y: number } => {
  const phi = lat * DEG_TO_RAD
  const theta = ALBERS_N * (lon * DEG_TO_RAD - ALBERS_LON0)
  const rho = Math.sqrt(Math.max(0, ALBERS_C - 2 * ALBERS_N * Math.sin(phi))) / ALBERS_N
  return {
    x: ALBERS_SCALE * rho * Math.sin(theta) + ALBERS_TX,
    y: ALBERS_SCALE * rho * Math.cos(theta) + ALBERS_TY
  }
}

export const STATE_ABBR_TO_NAME: Record<string, string> = {
  AL: 'Alabama',
  AK: 'Alaska',
  AZ: 'Arizona',
  AR: 'Arkansas',
  CA: 'California',
  CO: 'Colorado',
  CT: 'Connecticut',
  DE: 'Delaware',
  DC: 'District of Columbia',
  FL: 'Florida',
  GA: 'Georgia',
  HI: 'Hawaii',
  ID: 'Idaho',
  IL: 'Illinois',
  IN: 'Indiana',
  IA: 'Iowa',
  KS: 'Kansas',
  KY: 'Kentucky',
  LA: 'Louisiana',
  ME: 'Maine',
  MD: 'Maryland',
  MA: 'Massachusetts',
  MI: 'Michigan',
  MN: 'Minnesota',
  MS: 'Mississippi',
  MO: 'Missouri',
  MT: 'Montana',
  NE: 'Nebraska',
  NV: 'Nevada',
  NH: 'New Hampshire',
  NJ: 'New Jersey',
  NM: 'New Mexico',
  NY: 'New York',
  NC: 'North Carolina',
  ND: 'North Dakota',
  OH: 'Ohio',
  OK: 'Oklahoma',
  OR: 'Oregon',
  PA: 'Pennsylvania',
  RI: 'Rhode Island',
  SC: 'South Carolina',
  SD: 'South Dakota',
  TN: 'Tennessee',
  TX: 'Texas',
  UT: 'Utah',
  VT: 'Vermont',
  VA: 'Virginia',
  WA: 'Washington',
  WV: 'West Virginia',
  WI: 'Wisconsin',
  WY: 'Wyoming'
}

export const STATE_NAME_TO_ABBR: Record<string, string> = Object.fromEntries(
  Object.entries(STATE_ABBR_TO_NAME).map(([abbr, name]) => [
    name.toLowerCase(),
    abbr
  ])
)

const PACIFIC_STATES = new Set(['CA', 'WA', 'OR', 'NV'])
const MOUNTAIN_STATES = new Set(['CO', 'ID', 'MT', 'NM', 'UT', 'WY'])
const CENTRAL_STATES = new Set([
  'AL',
  'AR',
  'IA',
  'IL',
  'KS',
  'KY',
  'LA',
  'MN',
  'MO',
  'MS',
  'ND',
  'NE',
  'OK',
  'SD',
  'TN',
  'TX',
  'WI'
])

export const getStateTimeZone = (stateAbbr: string): string => {
  const code = stateAbbr.toUpperCase()
  if (code === 'AZ') {
    return 'America/Phoenix'
  }
  if (PACIFIC_STATES.has(code)) {
    return 'America/Los_Angeles'
  }
  if (MOUNTAIN_STATES.has(code)) {
    return 'America/Denver'
  }
  if (CENTRAL_STATES.has(code)) {
    return 'America/Chicago'
  }
  return 'America/New_York'
}

export const resolveStateInfo = (
  rawState?: string | null
): { abbr: string; fullName: string } => {
  const trimmed = rawState?.trim() ?? ''
  if (!trimmed) {
    return { abbr: '', fullName: '' }
  }
  const upper = trimmed.toUpperCase()
  const nameFromAbbr =
    upper.length === 2 ? STATE_ABBR_TO_NAME[upper] : undefined
  if (nameFromAbbr) {
    return { abbr: upper, fullName: nameFromAbbr }
  }
  const abbrFromName = STATE_NAME_TO_ABBR[trimmed.toLowerCase()]
  if (abbrFromName) {
    return {
      abbr: abbrFromName,
      fullName: STATE_ABBR_TO_NAME[abbrFromName] ?? trimmed
    }
  }
  return { abbr: upper.slice(0, 2), fullName: trimmed }
}

export const parseAddressCityState = (
  address?: string | null
): { venueCity: string; venueState: string } => {
  const trimmed = address?.trim() ?? ''
  if (!trimmed) {
    return { venueCity: '', venueState: '' }
  }
  // Matches ", City, ST" or ", City, ST 12345"
  const match = trimmed.match(/,\s*([^,]+?),\s*([A-Za-z]{2})\b(?:\s+\d{5})?/)
  if (match && match[1] && match[2]) {
    const abbr = match[2].toUpperCase()
    if (STATE_ABBR_TO_NAME[abbr]) {
      return {
        venueCity: match[1].trim(),
        venueState: abbr
      }
    }
  }
  return { venueCity: '', venueState: '' }
}

export const normalizeSearchText = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[.']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

export const haversineMiles = (
  a: { lat: number; lon: number },
  b: { lat: number; lon: number }
): number => {
  const dLat = (a.lat - b.lat) * DEG_TO_RAD
  const dLon = (a.lon - b.lon) * DEG_TO_RAD
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * DEG_TO_RAD) *
      Math.cos(b.lat * DEG_TO_RAD) *
      Math.sin(dLon / 2) ** 2
  return 7918 * Math.asin(Math.sqrt(Math.min(1, h)))
}

export type TrackFinderOrigin = {
  label: string
  lat: number
  lon: number
}

export const DEFAULT_ORIGIN: TrackFinderOrigin = {
  label: 'Chicago, IL',
  lat: 41.88,
  lon: -87.63
}

export type TrackFinderEventDate = {
  eventId: string
  rocketRezId: string
  start: string
  end: string
  soldOut: boolean
  popular: boolean
  rawEvent: EventDataFragment
}

export type TrackFinderItem = {
  id: string
  handle: string
  trackUrl: string | null
  trackName: string
  city: string
  market: string
  marketState: string
  fullState: string
  venueCity: string
  venueState: string
  venueFullState: string
  address: string
  lat: number
  lon: number
  x: number
  y: number
  dates: TrackFinderEventDate[]
  searchKey: string
  rawTrack: TrackDataFragment
}

export type UsMapGeometry = {
  states: Array<{ id: string; d: string }>
  counties: string
  stateBorders: string
}

export type ZipTownEntry = {
  label: string
  lat: number
  lon: number
  key: string
  size: number
}

export type ZipPlacesIndex = {
  byZip: Map<string, TrackFinderOrigin>
  towns: ZipTownEntry[]
  townIndex: Map<string, ZipTownEntry>
}

export type MapPlaceTuple = [string, string, number, number, number]

const extractIsoDate = (raw?: string | null): string => {
  if (!raw) {
    return ''
  }
  const match = raw.match(/\d{4}-\d{2}-\d{2}/)
  return match ? match[0] : ''
}

const getLocalTodayIso = (timeZone: string, now: Date): string => {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now)
  } catch {
    return now.toISOString().slice(0, 10)
  }
}

const stripTrailingStateFromCity = (
  city: string
): { cleanCity: string; trailingStateAbbr: string } => {
  const match = city.match(/^(.+?),\s*([A-Za-z]{2})$/)
  if (match && match[1] && match[2]) {
    const abbr = match[2].toUpperCase()
    if (STATE_ABBR_TO_NAME[abbr]) {
      return { cleanCity: match[1].trim(), trailingStateAbbr: abbr }
    }
  }
  return { cleanCity: city.trim(), trailingStateAbbr: '' }
}

const buildLinguisticAliases = (parts: string[]): string[] => {
  const joined = normalizeSearchText(parts.join(' '))
  const extras: string[] = []
  if (/\bst\b/.test(joined)) {
    extras.push(joined.replace(/\bst\b/g, 'saint'))
  }
  if (/\bsaint\b/.test(joined)) {
    extras.push(joined.replace(/\bsaint\b/g, 'st'))
  }
  if (joined.includes('international')) {
    extras.push(joined.replace(/\binternational\b/g, 'intl'))
  }
  if (joined.includes('intl')) {
    extras.push(joined.replace(/\bintl\b/g, 'international'))
  }
  if (joined.includes('new york city')) {
    extras.push('nyc')
  }
  if (joined.includes('san francisco') || joined.includes('sf bay')) {
    extras.push('sf bay area san francisco')
  }
  if (joined.includes('indianapolis')) {
    extras.push('indy')
  }
  if (joined.includes('minneapolis')) {
    extras.push('twin cities')
  }
  return extras
}

export const mapDatoTracksToFinderTracks = (
  tracks: TrackDataFragment[],
  now: Date = new Date()
): TrackFinderItem[] => {
  const results: TrackFinderItem[] = []

  for (const track of tracks) {
    const lat = track.model?.location?.latitude
    const lon = track.model?.location?.longitude
    if (
      typeof lat !== 'number' ||
      typeof lon !== 'number' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      (lat === 0 && lon === 0)
    ) {
      continue
    }

    const handle = track.config?.handle ?? ''
    const trackUrl = track.config ? getRecordLink(track.config, 'track') : null
    const trackName =
      track.model?.nickname?.trim() ||
      track.model?.title?.trim() ||
      track.config?.title?.trim() ||
      'Track'

    const rawAddress = track.model?.address?.trim() ?? ''
    const { venueCity: parsedVenueCity, venueState: parsedVenueState } =
      parseAddressCityState(rawAddress)

    const rawCity = track.model?.city?.trim() ?? ''
    const { cleanCity, trailingStateAbbr } = stripTrailingStateFromCity(rawCity)

    const modelState = resolveStateInfo(track.model?.state)
    const parsedState = resolveStateInfo(parsedVenueState)
    const trailingState = resolveStateInfo(trailingStateAbbr)

    const marketState =
      trailingState.abbr || modelState.abbr || parsedState.abbr
    const fullState =
      trailingState.fullName || modelState.fullName || parsedState.fullName
    const venueState = parsedState.abbr || marketState
    const venueFullState = parsedState.fullName || fullState

    const city = cleanCity || parsedVenueCity || trackName
    const venueCity = parsedVenueCity || city
    const market = marketState ? `${city}, ${marketState}` : city
    const address =
      rawAddress || [venueCity, venueState].filter(Boolean).join(', ')

    const tz = getStateTimeZone(venueState || marketState)
    const localToday = getLocalTodayIso(tz, now)

    const seenEventIds = new Set<string>()
    const dates: TrackFinderEventDate[] = []

    for (const ev of track.model?.events ?? []) {
      const model = ev.model
      if (!model?.enabled) {
        continue
      }
      if (seenEventIds.has(model.id)) {
        continue
      }
      const start = extractIsoDate(model.startDate)
      if (!start) {
        continue
      }
      const end = extractIsoDate(model.endDate) || start
      if (end < localToday || isEventPassed(model.startDate, model.endDate)) {
        continue
      }
      seenEventIds.add(model.id)
      dates.push({
        eventId: model.id,
        rocketRezId: model.rocketRezId,
        start,
        end,
        soldOut: Boolean(model.soldOut),
        popular: Boolean(model.popular),
        rawEvent: ev
      })
    }

    dates.sort((a, b) => a.start.localeCompare(b.start))

    const { x, y } = projectLatLonToSvg(lat, lon)
    const baseParts = [
      market,
      city,
      trackName,
      track.model?.title ?? '',
      track.config?.title ?? '',
      fullState,
      venueFullState,
      venueCity,
      venueState,
      marketState,
      address,
      handle.replace(/-/g, ' ')
    ]
    const searchKey = normalizeSearchText([
      ...baseParts,
      ...buildLinguisticAliases(baseParts)
    ].join(' '))

    results.push({
      id: track.id,
      handle,
      trackUrl,
      trackName,
      city,
      market,
      marketState,
      fullState,
      venueCity,
      venueState,
      venueFullState,
      address,
      lat,
      lon,
      x,
      y,
      dates,
      searchKey,
      rawTrack: track
    })
  }

  return results
}

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
]
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export const formatEventRange = (
  start: string,
  end: string,
  includeYear = true
): string => {
  const startParts = start.split('-').map(Number)
  const endParts = end.split('-').map(Number)
  const y = startParts[0] ?? 0
  const m1 = startParts[1] ?? 1
  const d1 = startParts[2] ?? 1
  const m2 = endParts[1] ?? m1
  const d2 = endParts[2] ?? d1
  const m1Label = MONTH_SHORT[m1 - 1] ?? ''
  const m2Label = MONTH_SHORT[m2 - 1] ?? m1Label

  if (start === end) {
    return `${m1Label} ${d1}${includeYear ? `, ${y}` : ''}`
  }

  const rangeStr =
    m1 === m2
      ? `${m1Label} ${d1}–${d2}`
      : `${m1Label} ${d1} – ${m2Label} ${d2}`

  return includeYear ? `${rangeStr}, ${y}` : rangeStr
}

export const formatWeekdaySpan = (start: string, end: string): string => {
  const startDay = DAY_SHORT[new Date(`${start}T12:00:00Z`).getUTCDay()] ?? ''
  if (start === end) {
    return startDay
  }
  const endDay = DAY_SHORT[new Date(`${end}T12:00:00Z`).getUTCDay()] ?? ''
  return `${startDay} – ${endDay}`
}

export const findTownForTrack = (
  track: TrackFinderItem,
  townIndex: Map<string, ZipTownEntry>,
  towns: ZipTownEntry[]
): TrackFinderOrigin | null => {
  if (normalizeSearchText(track.city) === 'chicago') {
    return DEFAULT_ORIGIN
  }

  const segments = track.city
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)

  const candidates: string[] = []
  for (const seg of segments) {
    const normSeg = normalizeSearchText(seg)
    const strippedCity = normSeg.replace(/\s+city$/, '')
    const saintVariant = normSeg.replace(/^st\b/, 'saint')
    const stVariant = normSeg.replace(/^saint\b/, 'st')
    const names = [normSeg, strippedCity, saintVariant, stVariant]

    for (const name of names) {
      if (track.marketState) {
        candidates.push(`${name} ${track.marketState.toLowerCase()}`)
      }
      if (track.venueState && track.venueState !== track.marketState) {
        candidates.push(`${name} ${track.venueState.toLowerCase()}`)
      }
    }
  }

  for (const key of candidates) {
    const hit = townIndex.get(key)
    if (hit) {
      return { label: hit.label, lat: hit.lat, lon: hit.lon }
    }
  }

  // Fallback: match the largest US town with the same city name near this track
  for (const seg of segments) {
    const normSeg = normalizeSearchText(seg).replace(/\s+city$/, '')
    const saintSeg = normSeg.replace(/^st\b/, 'saint')
    const match = towns.find((town) => {
      const townName = town.key.slice(0, -3).trim()
      if (townName !== normSeg && townName !== saintSeg) {
        return false
      }
      return haversineMiles(town, track) <= 150
    })
    if (match) {
      return { label: match.label, lat: match.lat, lon: match.lon }
    }
  }

  return null
}

// Type guards & singleton loaders for static geographic JSON files in /public/data/

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

let mapGeometryPromise: Promise<UsMapGeometry> | null = null
export const loadUsMapGeometry = (): Promise<UsMapGeometry> => {
  if (!mapGeometryPromise) {
    mapGeometryPromise = fetch('/data/us-track-finder-map.json')
      .then((res) => {
        if (!res.ok) {
          throw new Error('Failed to load map geometry')
        }
        return res.json()
      })
      .then((raw: unknown): UsMapGeometry => {
        if (!isRecord(raw)) {
          return { states: [], counties: '', stateBorders: '' }
        }
        const states: Array<{ id: string; d: string }> = []
        if (Array.isArray(raw.states)) {
          for (const entry of raw.states) {
            if (
              isRecord(entry) &&
              typeof entry.id === 'string' &&
              typeof entry.d === 'string'
            ) {
              states.push({ id: entry.id, d: entry.d })
            }
          }
        }
        return {
          states,
          counties: typeof raw.counties === 'string' ? raw.counties : '',
          stateBorders:
            typeof raw.stateBorders === 'string' ? raw.stateBorders : ''
        }
      })
      .catch(() => {
        mapGeometryPromise = null
        return { states: [], counties: '', stateBorders: '' }
      })
  }
  return mapGeometryPromise
}

let zipPlacesPromise: Promise<ZipPlacesIndex> | null = null
export const loadUsZipIndex = (): Promise<ZipPlacesIndex> => {
  if (!zipPlacesPromise) {
    zipPlacesPromise = fetch('/data/us-zip-places.json')
      .then((res) => {
        if (!res.ok) {
          throw new Error('Failed to load ZIP lookup')
        }
        return res.json()
      })
      .then((raw: unknown): ZipPlacesIndex => {
        const byZip = new Map<string, TrackFinderOrigin>()
        const towns: ZipTownEntry[] = []
        const townIndex = new Map<string, ZipTownEntry>()

        if (isRecord(raw)) {
          for (const [label, rows] of Object.entries(raw)) {
            if (!Array.isArray(rows) || rows.length < 3) {
              continue
            }
            let latSum = 0
            let lonSum = 0
            let count = 0
            for (let n = 0; n + 2 < rows.length; n += 3) {
              const zip = rows[n]
              const latRaw = rows[n + 1]
              const lonRaw = rows[n + 2]
              if (
                typeof zip !== 'string' ||
                typeof latRaw !== 'number' ||
                typeof lonRaw !== 'number'
              ) {
                continue
              }
              const point: TrackFinderOrigin = {
                label,
                lat: latRaw / 1000,
                lon: lonRaw / 1000
              }
              byZip.set(zip, point)
              latSum += point.lat
              lonSum += point.lon
              count += 1
            }
            if (count > 0) {
              const city: ZipTownEntry = {
                label,
                lat: latSum / count,
                lon: lonSum / count,
                key: normalizeSearchText(label),
                size: rows.length
              }
              towns.push(city)
              townIndex.set(city.key, city)
            }
          }
        }

        towns.sort((a, b) => b.size - a.size || a.label.localeCompare(b.label))
        return { byZip, towns, townIndex }
      })
      .catch(() => {
        zipPlacesPromise = null
        return {
          byZip: new Map(),
          towns: [],
          townIndex: new Map()
        }
      })
  }
  return zipPlacesPromise
}

let mapPlacesPromise: Promise<MapPlaceTuple[]> | null = null
export const loadUsMapPlaces = (): Promise<MapPlaceTuple[]> => {
  if (!mapPlacesPromise) {
    mapPlacesPromise = fetch('/data/us-map-places.json')
      .then((res) => {
        if (!res.ok) {
          throw new Error('Failed to load map places')
        }
        return res.json()
      })
      .then((raw: unknown): MapPlaceTuple[] => {
        if (!Array.isArray(raw)) {
          return []
        }
        const parsed: MapPlaceTuple[] = []
        for (const item of raw) {
          if (
            Array.isArray(item) &&
            item.length >= 5 &&
            typeof item[0] === 'string' &&
            typeof item[1] === 'string' &&
            typeof item[2] === 'number' &&
            typeof item[3] === 'number' &&
            typeof item[4] === 'number'
          ) {
            parsed.push([item[0], item[1], item[2], item[3], item[4]])
          }
        }
        return parsed
      })
      .catch(() => {
        mapPlacesPromise = null
        return []
      })
  }
  return mapPlacesPromise
}
