'use client'

import clsx from 'clsx'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import {
  type ChangeEvent,
  type FC,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from 'react'
import { ROUTES } from '../../../config/routes'
import type { TrackDataFragment } from '../../../core/dato/fragments/track-data.typegen'
import { logger } from '../../../core/logger/logger'
import { useAnalyticsGA4Event } from '../../../features/analytics'
import {
  useBooking,
  useBookingResetAfter,
  useBookingSetEvent,
  useBookingSetIntendedPage,
  useBookingSetTrack
} from '../../../features/booking'
import { useCart } from '../../../features/cart'
import { useDialog } from '../../../features/dialog'
import { useLocation, useLocationSetTrack } from '../../../features/location'
import { useTracks } from '../../../features/tracks'
import { hasAllTracks } from '../../../features/tracks/config'
import { getLegacyEventBookingLink } from '../../../utils/get-booking-event-link'
import { getBookingLinkParams } from '../../../utils/get-booking-link-params'
import { useGlobalConfig } from '../../global-config/context'
import {
  DEFAULT_ORIGIN,
  findTownForTrack,
  formatEventRange,
  formatWeekdaySpan,
  haversineMiles,
  loadUsMapGeometry,
  loadUsMapPlaces,
  loadUsZipIndex,
  type MapPlaceTuple,
  mapDatoTracksToFinderTracks,
  normalizeSearchText,
  resolveStateInfo,
  STATE_ABBR_TO_NAME,
  type TrackFinderEventDate,
  type TrackFinderItem,
  type TrackFinderOrigin,
  type UsMapGeometry,
  type ZipPlacesIndex,
  type ZipTownEntry
} from '../utils/track-finder-geo'
import styles from './track-finder.module.scss'

type Props = {
  title?: string | null
  isFirstSection?: boolean
}

type SortMode = 'nearest' | 'soonest'

type SuggestionOption =
  | {
      kind: 'track'
      label: string
      description: string
      track: TrackFinderItem
    }
  | {
      kind: 'town'
      label: string
      description: string
      town: ZipTownEntry
    }

type MapPoint = {
  track: TrackFinderItem
  x: number
  y: number
  stem: number
}

const SVG_NS = 'http://www.w3.org/2000/svg'
const MAX_SCALE = 52
const MOBILE_BREAKPOINT = '(max-width: 879px)'

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

const uniqueVenueName = (track: TrackFinderItem): string =>
  track.venueState
    ? `${track.venueCity}, ${track.venueState}`
    : track.venueCity

const spreadPoints = (
  pts: MapPoint[],
  gap: number,
  width: number,
  height: number
): void => {
  for (let pass = 0; pass < 55; pass += 1) {
    let worst = 0
    for (let i = 0; i < pts.length; i += 1) {
      const a = pts[i]
      if (!a) {
        continue
      }
      for (let j = 0; j < i; j += 1) {
        const b = pts[j]
        if (!b) {
          continue
        }
        const dx = a.x - b.x
        const dy = a.y - b.y
        const dist = Math.hypot(dx, dy)
        if (dist >= gap) {
          continue
        }
        const f = (gap - dist) / (2 * (dist || 1))
        a.x += dx * f
        a.y += dy * f
        b.x -= dx * f
        b.y -= dy * f
        worst = Math.max(worst, gap - dist)
      }
    }
    for (const pt of pts) {
      pt.x = clamp(pt.x, gap / 2 + 2, width - gap / 2 - 2)
      pt.y = clamp(pt.y, gap / 2 + 2, height - gap / 2 - 2)
    }
    if (worst < 0.01) {
      break
    }
  }
}

const createTeardropSvg = (
  isMatched: boolean,
  isCurrent: boolean
): SVGSVGElement => {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 30 36')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', styles.teardrop ?? '')

  const pinPath = document.createElementNS(SVG_NS, 'path')
  pinPath.setAttribute('fill', isMatched ? '#ff6900' : '#92989b')
  pinPath.setAttribute('stroke', 'white')
  pinPath.setAttribute('stroke-width', '1.8')
  pinPath.setAttribute(
    'd',
    'M15 35C12 32 2 23 2 14a13 13 0 0 1 26 0c0 9-10 18-13 21Z'
  )

  const innerDot = document.createElementNS(SVG_NS, 'circle')
  innerDot.setAttribute('cx', '15')
  innerDot.setAttribute('cy', '14')
  innerDot.setAttribute('r', '5')
  innerDot.setAttribute('fill', isCurrent ? '#111' : 'white')

  svg.append(pinPath, innerDot)
  return svg
}

const EMPTY_ZIP_INDEX: ZipPlacesIndex = {
  byZip: new Map(),
  towns: [],
  townIndex: new Map()
}

export const TrackFinder: FC<Props> = ({ title, isFirstSection }) => {
  const uid = useId().replace(/:/g, '')
  const HeadingTag = isFirstSection ? 'h1' : 'h2'
  const tChange = useTranslations('booking_wizard.pages.location.change_dialog')
  const router = useRouter()

  const { data: tracksData, isLoading: isLoadingTracks } = useTracks()
  const { data: userLocation } = useLocation()
  const { data: booking } = useBooking()
  const setEvent = useBookingSetEvent()
  const setTrack = useBookingSetTrack()
  const setIntendedPage = useBookingSetIntendedPage()
  const resetAfter = useBookingResetAfter()
  const setLocationTrack = useLocationSetTrack()
  const { showDialog } = useDialog()
  const { data: cartData } = useCart()
  const ga4 = useAnalyticsGA4Event()
  const { bookingEnableLegacyBooking } = useGlobalConfig()

  const isBookingPending =
    setEvent.isPending ||
    setTrack.isPending ||
    setLocationTrack.isPending ||
    resetAfter.isPending

  // Static geographic data fetched lazily on mount (zero JS bundle weight)
  const [mapGeometry, setMapGeometry] = useState<UsMapGeometry | null>(null)
  const [zipIndex, setZipIndex] = useState<ZipPlacesIndex>(EMPTY_ZIP_INDEX)
  const [mapPlaces, setMapPlaces] = useState<MapPlaceTuple[]>([])

  useEffect(() => {
    let active = true
    void loadUsMapGeometry().then((geo) => {
      if (active) {
        setMapGeometry(geo)
      }
    })
    void loadUsZipIndex().then((idx) => {
      if (active) {
        setZipIndex(idx)
      }
    })
    void loadUsMapPlaces().then((places) => {
      if (active) {
        setMapPlaces(places)
      }
    })
    return () => {
      active = false
    }
  }, [])

  // Dynamic DatoCMS tracks mapped cleanly on every CMS update
  const tracks = useMemo<TrackFinderItem[]>(() => {
    if (!tracksData || !hasAllTracks(tracksData)) {
      return []
    }
    return mapDatoTracksToFinderTracks(tracksData.allTracks)
  }, [tracksData])

  // Derive initial home origin from stored browser geolocation or header home track
  const initialHomeOrigin = useMemo<TrackFinderOrigin>(() => {
    if (
      typeof userLocation?.latitude === 'number' &&
      typeof userLocation?.longitude === 'number' &&
      Number.isFinite(userLocation.latitude) &&
      Number.isFinite(userLocation.longitude)
    ) {
      return {
        label: 'you',
        lat: userLocation.latitude,
        lon: userLocation.longitude
      }
    }
    const homeTrackLoc = userLocation?.track?.model?.location
    if (
      typeof homeTrackLoc?.latitude === 'number' &&
      typeof homeTrackLoc?.longitude === 'number' &&
      Number.isFinite(homeTrackLoc.latitude) &&
      Number.isFinite(homeTrackLoc.longitude)
    ) {
      const city = userLocation?.track?.model?.city?.trim() ?? ''
      const stateInfo = resolveStateInfo(userLocation?.track?.model?.state)
      const label = [city, stateInfo.abbr].filter(Boolean).join(', ')
      return {
        label: label || DEFAULT_ORIGIN.label,
        lat: homeTrackLoc.latitude,
        lon: homeTrackLoc.longitude
      }
    }
    return DEFAULT_ORIGIN
  }, [
    userLocation?.latitude,
    userLocation?.longitude,
    userLocation?.track?.model?.city,
    userLocation?.track?.model?.state,
    userLocation?.track?.model?.location
  ])

  const [geoHomeOverride, setGeoHomeOverride] =
    useState<TrackFinderOrigin | null>(null)
  const homeOrigin = geoHomeOverride ?? initialHomeOrigin

  const [searchValue, setSearchValue] = useState('')
  const [choice, setChoice] = useState<SuggestionOption | null>(null)
  const [sortMode, setSortMode] = useState<SortMode>('nearest')
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null)
  const [mobilePromotedId, setMobilePromotedId] = useState<string | null>(null)
  const [selectedDateByTrack, setSelectedDateByTrack] = useState<
    Record<string, number>
  >({})
  const [noticeMsg, setNoticeMsg] = useState('')
  const [suggestOpen, setSuggestOpen] = useState(false)
  const [cursor, setCursor] = useState(-1)
  const [listOnly, setListOnly] = useState(false)
  const [mapButtonLabel, setMapButtonLabel] = useState('Hide map')
  const [isMacPlatform, setIsMacPlatform] = useState(false)
  const [mapViewState, setMapViewState] = useState<{
    level: number
    canZoomIn: boolean
    canZoomOut: boolean
  }>({ level: 0, canZoomIn: true, canZoomOut: false })

  useEffect(() => {
    if (
      typeof navigator !== 'undefined' &&
      /Mac|iPhone|iPad/.test(navigator.platform)
    ) {
      setIsMacPlatform(true)
    }
  }, [])

  // Refs for DOM elements & smooth imperative map state
  const finderRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const suggestRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLElement>(null)
  const mapRef = useRef<HTMLElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const landSvgRef = useRef<SVGSVGElement>(null)
  const pinsRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef<Map<string, HTMLElement>>(new Map())
  const geoRequestRef = useRef(0)

  // Map camera state stored in refs for 60fps continuous zoom/pan
  const scaleRef = useRef(0)
  const levelRef = useRef(0)
  const cxRef = useRef(300)
  const cyRef = useRef(300)
  const pointsRef = useRef<MapPoint[]>([])
  const rafRef = useRef(0)
  const suppressClickRef = useRef(false)
  const dragRef = useRef<{
    x: number
    y: number
    cx: number
    cy: number
    id: number
  } | null>(null)
  const pinchRef = useRef<{
    x: number
    y: number
    gap: number
    start: number
  } | null>(null)
  const textMetricsRef = useRef<Map<string, [number, number]>>(new Map())
  const arrivedPinIdRef = useRef<string | null>(null)

  const setRowRef = useCallback((id: string, el: HTMLElement | null) => {
    if (el) {
      rowRefs.current.set(id, el)
    } else {
      rowRefs.current.delete(id)
    }
  }, [])

  // Compute filtered tracks + effective origin + distances
  const { filteredTracks, activeOrigin, distanceByTrackId } = useMemo(() => {
    const q = normalizeSearchText(searchValue)
    const { byZip, towns, townIndex } = zipIndex
    let nextOrigin: TrackFinderOrigin = homeOrigin
    let matches: TrackFinderItem[] = tracks.slice()
    const isDefaultHome =
      homeOrigin.label === DEFAULT_ORIGIN.label &&
      homeOrigin.lat === DEFAULT_ORIGIN.lat &&
      homeOrigin.lon === DEFAULT_ORIGIN.lon

    if (q) {
      if (choice?.kind === 'track') {
        const chosenTrack =
          tracks.find((t) => t.id === choice.track.id) ?? choice.track
        if (isDefaultHome) {
          nextOrigin =
            findTownForTrack(chosenTrack, townIndex, towns) ?? homeOrigin
        }
        matches = [chosenTrack]
      } else if (choice?.kind === 'town') {
        nextOrigin =
          choice.town.key === 'chicago il'
            ? DEFAULT_ORIGIN
            : {
                label: choice.town.label,
                lat: choice.town.lat,
                lon: choice.town.lon
              }
        matches = tracks.slice()
      } else if (/^\d{5}($| \d{4}$)/.test(q)) {
        const zip = q.slice(0, 5)
        const point = byZip.get(zip)
        if (!point) {
          matches = []
        } else {
          nextOrigin = { ...point, label: zip }
          matches = tracks.slice()
        }
      } else if (q === 'dc' || q === 'washington dc') {
        const dc = townIndex.get('washington dc')
        if (dc) {
          nextOrigin = { label: dc.label, lat: dc.lat, lon: dc.lon }
        }
        matches = tracks.slice()
      } else {
        const parts = q.split(' ')
        const stateMatches = tracks.filter((t) => {
          const marketStateFull = normalizeSearchText(
            STATE_ABBR_TO_NAME[t.marketState] ?? ''
          )
          const venueStateFull = normalizeSearchText(
            STATE_ABBR_TO_NAME[t.venueState] ?? ''
          )
          return (
            q === t.venueState.toLowerCase() ||
            q === t.marketState.toLowerCase() ||
            q === normalizeSearchText(t.fullState) ||
            (marketStateFull && q === marketStateFull) ||
            (venueStateFull && q === venueStateFull)
          )
        })

        let nextMatches = stateMatches.length
          ? stateMatches
          : tracks.filter((t) =>
              parts.every((word) => ` ${t.searchKey}`.includes(` ${word}`))
            )

        const exactTown =
          townIndex.get(q) ??
          towns.find((p) => p.key.slice(0, -3).trim() === q)

        const exactVenue = nextMatches.filter((t) =>
          [
            t.market,
            t.city,
            t.venueCity,
            `${t.venueCity} ${t.venueState}`,
            t.trackName
          ]
            .map(normalizeSearchText)
            .includes(q)
        )

        if (!stateMatches.length && exactVenue.length) {
          nextMatches = exactVenue
        }

        if (!stateMatches.length && exactTown && !exactVenue.length) {
          nextOrigin = {
            label: exactTown.label,
            lat: exactTown.lat,
            lon: exactTown.lon
          }
          nextMatches = tracks.slice()
        } else if (nextMatches.length) {
          const primary = nextMatches.find((t) =>
            [t.market, t.city, t.venueCity, `${t.venueCity} ${t.venueState}`]
              .map(normalizeSearchText)
              .includes(q)
          )

          if ((q === 'new york' || q === 'ny') && isDefaultHome) {
            const ny = townIndex.get('new york ny')
            if (ny) {
              nextOrigin = { label: ny.label, lat: ny.lat, lon: ny.lon }
            }
          }

          if (
            !stateMatches.length &&
            nextMatches.length === 1 &&
            !primary &&
            isDefaultHome &&
            nextMatches[0]
          ) {
            nextOrigin =
              findTownForTrack(nextMatches[0], townIndex, towns) ?? nextOrigin
          }

          if (primary && !stateMatches.length && isDefaultHome) {
            const cityOrigin = findTownForTrack(primary, townIndex, towns)
            const normVenue = normalizeSearchText(primary.venueCity)
            if (normVenue && q.startsWith(normVenue)) {
              nextOrigin = {
                lat: primary.lat,
                lon: primary.lon,
                label: uniqueVenueName(primary)
              }
            } else if (cityOrigin) {
              nextOrigin = cityOrigin
            }
          }
        }

        matches = nextMatches
      }
    }

    const distances = new Map<string, number>()
    for (const track of matches) {
      distances.set(track.id, haversineMiles(track, nextOrigin))
    }

    const soon = sortMode === 'soonest'
    const sorted = [...matches].sort((a, b) => {
      if (soon) {
        const aStart = a.dates[0]?.start ?? 'z'
        const bStart = b.dates[0]?.start ?? 'z'
        const cmp = aStart.localeCompare(bStart)
        if (cmp !== 0) {
          return cmp
        }
      }
      return (
        (distances.get(a.id) ?? Number.POSITIVE_INFINITY) -
        (distances.get(b.id) ?? Number.POSITIVE_INFINITY)
      )
    })

    return {
      filteredTracks: sorted,
      activeOrigin: nextOrigin,
      distanceByTrackId: distances
    }
  }, [searchValue, choice, zipIndex, homeOrigin, tracks, sortMode])

  // Track visual display order (on mobile, clicking a pin moves that track to top of list)
  const displayedTracks = useMemo(() => {
    if (!mobilePromotedId) {
      return filteredTracks
    }
    const promoted = filteredTracks.find((t) => t.id === mobilePromotedId)
    if (!promoted) {
      return filteredTracks
    }
    return [promoted, ...filteredTracks.filter((t) => t.id !== mobilePromotedId)]
  }, [filteredTracks, mobilePromotedId])

  // Keep selectedTrackId synchronized when tracks load or filter changes
  const prevFilterSignatureRef = useRef('')
  useEffect(() => {
    const sig = `${searchValue}|${choice?.label ?? ''}|${sortMode}|${homeOrigin.label}|${tracks.length}`
    if (sig !== prevFilterSignatureRef.current) {
      prevFilterSignatureRef.current = sig
      setSelectedTrackId(filteredTracks[0]?.id ?? null)
      setMobilePromotedId(null)
      if (listRef.current) {
        listRef.current.scrollTop = 0
      }
    }
  }, [
    searchValue,
    choice,
    sortMode,
    homeOrigin.label,
    tracks.length,
    filteredTracks
  ])

  const selectedTrack = useMemo(
    () => filteredTracks.find((t) => t.id === selectedTrackId) ?? null,
    [filteredTracks, selectedTrackId]
  )

  const anchorTrack = useMemo(
    () => selectedTrack ?? filteredTracks[0] ?? tracks[0] ?? null,
    [selectedTrack, filteredTracks, tracks]
  )

  // Compute autocomplete suggestions dynamically
  const suggestionsList = useMemo<SuggestionOption[]>(() => {
    const q = normalizeSearchText(searchValue)
    if (q.length < 2 || /^\d{5}/.test(q)) {
      return []
    }
    const upperQ = q.toUpperCase()
    const trackHits = filteredTracks
      .filter((t) => {
        const marketFull = normalizeSearchText(
          STATE_ABBR_TO_NAME[t.marketState] ?? ''
        )
        return (
          ` ${t.searchKey}`.includes(` ${q}`) ||
          t.venueState === upperQ ||
          t.marketState === upperQ ||
          (marketFull !== '' && marketFull === q)
        )
      })
      .slice(0, 3)

    const opts: SuggestionOption[] = trackHits.map((track) => ({
      kind: 'track',
      label: track.trackName,
      description:
        normalizeSearchText(track.city) === normalizeSearchText(track.venueCity)
          ? track.market
          : `${track.market} · ${uniqueVenueName(track)}`,
      track
    }))

    if (!/^\d+$/.test(q)) {
      for (const town of zipIndex.towns) {
        if (town.key.startsWith(q) && opts.length < 5) {
          opts.push({
            kind: 'town',
            label: town.label,
            description: 'Find nearby tracks',
            town
          })
        }
        if (opts.length === 5) {
          break
        }
      }
    }

    return opts
  }, [searchValue, filteredTracks, zipIndex.towns])

  // Dynamic national overview label priority (purely geographic spread + metro population, zero hardcoding)
  const landmarkPriorityMap = useMemo(() => {
    const scoreById = new Map<string, number>()
    if (!tracks.length) {
      return scoreById
    }

    const popByStateCity = new Map<string, number>()
    for (const [name, state, , , pop] of mapPlaces) {
      const k = `${state}|${normalizeSearchText(name)}`
      const prev = popByStateCity.get(k) ?? 0
      if (pop > prev) {
        popByStateCity.set(k, pop)
      }
    }

    for (const t of tracks) {
      let minNeighbor = Number.POSITIVE_INFINITY
      for (const other of tracks) {
        if (other.id === t.id) {
          continue
        }
        const d = Math.hypot(t.x - other.x, t.y - other.y)
        if (d < minNeighbor) {
          minNeighbor = d
        }
      }
      const normCity = normalizeSearchText(t.city).replace(/\s+city$/, '')
      const pop =
        popByStateCity.get(`${t.marketState}|${normCity}`) ??
        popByStateCity.get(`${t.venueState}|${normCity}`) ??
        0
      // Prioritize geographically well-spaced landmarks and large metros
      const isolationScore = Math.min(minNeighbor, 120) * 1.4
      const popScore = pop > 0 ? Math.log10(pop) * 14 : 0
      scoreById.set(t.id, isolationScore + popScore)
    }

    return scoreById
  }, [tracks, mapPlaces])

  // Scroll helpers
  const isMobileViewport = useCallback(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia(MOBILE_BREAKPOINT).matches,
    []
  )

  const scrollToFinderTop = useCallback(() => {
    if (!isMobileViewport() || !finderRef.current) {
      return
    }
    const rect = finderRef.current.getBoundingClientRect()
    const targetY = Math.max(0, window.scrollY + rect.top)
    window.scrollTo({ top: targetY, behavior: 'auto' })
  }, [isMobileViewport])

  // Map camera helpers
  const getNationalScale = useCallback(() => {
    const vp = viewportRef.current
    if (!vp) {
      return 1
    }
    return Math.min((vp.clientWidth - 12) / 564, (vp.clientHeight - 14) / 357)
  }, [])

  const getCurrentScale = useCallback(
    () => scaleRef.current || getNationalScale(),
    [getNationalScale]
  )

  // Latest state refs for imperative map draw & pin callbacks
  const latestRef = useRef({
    tracks,
    filteredTracks,
    selectedTrack,
    anchorTrack,
    mapPlaces,
    landmarkPriorityMap
  })
  latestRef.current = {
    tracks,
    filteredTracks,
    selectedTrack,
    anchorTrack,
    mapPlaces,
    landmarkPriorityMap
  }

  const drawRef = useRef<() => void>(() => {})
  const choosePinRef = useRef<(track: TrackFinderItem) => void>(() => {})

  const queueDraw = useCallback(() => {
    if (!rafRef.current) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0
        drawRef.current()
      })
    }
  }, [])

  const setView = useCallback(
    (nextScale: number, x: number, y: number, queued = false) => {
      const natScale = getNationalScale()
      if (nextScale <= natScale * 1.003) {
        scaleRef.current = 0
        levelRef.current = 0
        cxRef.current = 300
        cyRef.current = 300
      } else {
        const clampedScale = Math.min(MAX_SCALE, nextScale)
        scaleRef.current = clampedScale
        levelRef.current =
          clampedScale < 6
            ? 1
            : clampedScale < 11
              ? 2
              : clampedScale < 21
                ? 3
                : clampedScale < 36
                  ? 4
                  : 5
        cxRef.current = clamp(x, 18, 582)
        cyRef.current = clamp(y, 122, 479)
      }

      if (queued) {
        queueDraw()
      } else {
        drawRef.current()
      }
    },
    [getNationalScale, queueDraw]
  )

  const overview = useCallback(() => {
    scaleRef.current = 0
    levelRef.current = 0
    cxRef.current = 300
    cyRef.current = 300
    drawRef.current()
  }, [])

  const centerTrack = useCallback((track: TrackFinderItem) => {
    cxRef.current = track.x
    cyRef.current = track.y
    drawRef.current()
  }, [])

  const zoomStep = useCallback(
    (step: number) => {
      const vp = viewportRef.current
      if (!vp) {
        return
      }
      const factor = 1.48 ** step
      const { selectedTrack: sel, anchorTrack: anchor } = latestRef.current
      const curScale = getCurrentScale()
      const next = curScale * factor

      if (
        step > 0 &&
        sel &&
        anchor &&
        curScale < 5 &&
        Math.abs(anchor.x - cxRef.current) * curScale < vp.clientWidth / 2 &&
        Math.abs(anchor.y - cyRef.current) * curScale < vp.clientHeight / 2
      ) {
        if (next >= 5) {
          setView(next, anchor.x, anchor.y)
        } else {
          setView(
            next,
            anchor.x + (cxRef.current - anchor.x) / (factor * factor),
            anchor.y + (cyRef.current - anchor.y) / (factor * factor)
          )
        }
      } else {
        setView(next, cxRef.current, cyRef.current)
      }
    },
    [getCurrentScale, setView]
  )

  const zoomTrack = useCallback(
    (targetTrack?: TrackFinderItem | null, keepCloser = false) => {
      const vp = viewportRef.current
      const t = targetTrack ?? latestRef.current.anchorTrack
      if (!vp || !t) {
        return
      }
      const segments = t.city
        .split('/')
        .map((s) => normalizeSearchText(s))
        .filter(Boolean)

      const metro = latestRef.current.mapPlaces.find(([name, state, u, v]) => {
        const normName = normalizeSearchText(name)
        const nameMatch = segments.some(
          (seg) =>
            seg === normName ||
            seg.replace(/\s+city$/, '') === normName ||
            seg.replace(/^st\b/, 'saint') === normName
        )
        if (!nameMatch) {
          return false
        }
        return state === t.marketState || Math.hypot(t.x - u, t.y - v) < 25
      })

      let target = vp.clientWidth > 560 && vp.clientHeight > 380 ? 26 : 14
      if (metro) {
        const dx = Math.abs(t.x - metro[2])
        const dy = Math.abs(t.y - metro[3])
        target = Math.max(
          8,
          Math.min(
            target,
            (vp.clientWidth / 2 - 26) / (dx || 0.001),
            (vp.clientHeight / 2 - 22) / (dy || 0.001)
          )
        )
      }

      setView(
        keepCloser ? Math.max(scaleRef.current, target) : target,
        t.x,
        t.y
      )
    },
    [setView]
  )

  // Core imperative map drawing function (exact collision-avoidance + GeoNames labels + leader lines)
  const drawMap = useCallback(() => {
    const vp = viewportRef.current
    const land = landSvgRef.current
    const pinsEl = pinsRef.current
    const mapEl = mapRef.current
    if (!vp || !land || !pinsEl || !mapEl) {
      return
    }

    const w = vp.clientWidth
    const h = vp.clientHeight
    if (!w || !h) {
      return
    }

    const {
      tracks: allTracks,
      filteredTracks: currentFiltered,
      selectedTrack: currentSelected,
      anchorTrack: currentAnchor,
      mapPlaces: currentPlaces,
      landmarkPriorityMap: priorityMap
    } = latestRef.current

    const s = getCurrentScale()
    const level = levelRef.current
    const cx = cxRef.current
    const cy = cyRef.current
    const ox = w / 2 - cx * s
    const oy = h / 2 - cy * s

    land.setAttribute('viewBox', `${-ox / s} ${-oy / s} ${w / s} ${h / s}`)
    land.style.width = `${w}px`
    land.style.height = `${h}px`
    land.style.left = '0'
    land.style.top = '0'

    const overviewCls = styles.overview ?? ''
    const regionalCls = styles.regional ?? ''
    if (overviewCls) {
      mapEl.classList.toggle(overviewCls, level === 0)
    }
    if (regionalCls) {
      mapEl.classList.toggle(regionalCls, level === 1)
    }

    setMapViewState((prev) => {
      const canZoomIn = scaleRef.current < MAX_SCALE
      const canZoomOut = level > 0
      if (
        prev.level === level &&
        prev.canZoomIn === canZoomIn &&
        prev.canZoomOut === canZoomOut
      ) {
        return prev
      }
      return { level, canZoomIn, canZoomOut }
    })

    pinsEl.replaceChildren()

    const filteredSet = new Set(currentFiltered.map((t) => t.id))
    const gap = clamp(16 * s + 5, 13.5, 34)
    const diameter = Math.min(17, gap - 4.5)
    const local = level >= 2

    const pts: MapPoint[] = allTracks
      .map((track) => ({
        track,
        x: track.x * s + ox,
        y: track.y * s + oy,
        stem: 0
      }))
      .filter(
        (p) =>
          level === 0 ||
          (p.x >= 12 && p.x <= w - 12 && p.y >= 12 && p.y <= h - 12)
      )

    if (!local) {
      spreadPoints(pts, gap, w, h)
    }
    pointsRef.current = pts

    const boxes: Array<[number, number, number, number]> = []
    const usedNames = new Set<string>()

    const hasRoom = (
      x: number,
      y: number,
      a: number,
      b: number,
      pad = 3
    ): boolean =>
      x > 3 &&
      y > 3 &&
      x + a < w - 3 &&
      y + b < h - 3 &&
      !boxes.some(
        ([l, u, r, d]) => x - pad < r && x + a + pad > l && y - pad < d && y + b + pad > u
      )

    const reserve = (x: number, y: number, a: number, b: number) => {
      boxes.push([x, y, x + a, y + b])
    }

    const addNode = <K extends keyof HTMLElementTagNameMap>(
      tag: K,
      cls: string,
      copy: string,
      x: number,
      y: number
    ): HTMLElementTagNameMap[K] => {
      const el = document.createElement(tag)
      el.className = cls
      el.textContent = copy
      el.style.left = `${x}px`
      el.style.top = `${y}px`
      pinsEl.append(el)
      return el
    }

    const measureText = (cls: string, copy: string): [number, number] => {
      const key = `${cls}|${copy}`
      const cached = textMetricsRef.current.get(key)
      if (cached) {
        return cached
      }
      const probe = addNode('span', cls, copy, 0, 0)
      const size: [number, number] = [probe.offsetWidth + 1, probe.offsetHeight]
      probe.remove()
      textMetricsRef.current.set(key, size)
      return size
    }

    const placeLabel = (
      copy: string,
      cls: string,
      x: number,
      y: number,
      r: number,
      offset = 0,
      priority = false,
      track: TrackFinderItem | null = null
    ): boolean => {
      const [a, b] = measureText(cls, copy)
      const right: [number, number] = [x + r, y - b / 2]
      const left: [number, number] = [x - r - a, y - b / 2]
      const below: [number, number] = [x - a / 2, y + r]
      const above: [number, number] = [x - a / 2, y - r - b - offset]

      const opts: Array<[number, number]> = priority
        ? [below, above, left, right]
        : [right, left, below, above]

      if (priority) {
        for (const v of [below[1], above[1]]) {
          for (const u of [
            x - a * 0.35,
            x - a * 0.65,
            x - a * 0.15,
            x - a * 0.85
          ]) {
            opts.push([u, v])
          }
        }
      }

      for (const [u, v] of opts) {
        const xx = clamp(u, 5, w - a - 5)
        if (!hasRoom(xx, v, a, b, priority ? 1 : 3)) {
          continue
        }
        reserve(xx, v, a, b)
        const label = addNode(
          'span',
          track ? clsx(cls, styles.linked) : cls,
          copy,
          xx,
          v
        )
        if (track) {
          label.setAttribute('aria-hidden', 'true')
          label.onclick = (evt) => {
            evt.stopPropagation()
            if (!suppressClickRef.current || !evt.detail) {
              choosePinRef.current(track)
            }
          }
        }
        return true
      }

      if (priority) {
        const choices: Array<{
          cost: number
          u: number
          v: number
          dx: number
          dy: number
          len: number
        }> = []

        for (let u = 6; u < w - a - 4; u += 5) {
          for (let v = 5; v < h - b - 4; v += 5) {
            if (!hasRoom(u, v, a, b, 3)) {
              continue
            }
            const dx = clamp(x, u, u + a) - x
            const dy = clamp(y, v, v + b) - y
            const len = Math.hypot(dx, dy)
            if (len < 1) {
              continue
            }
            let cost = len + 0.2 * Math.hypot(x - u - a / 2, y - v - b / 2)
            if (cost > 145 && choices.length) {
              continue
            }
            for (const pt of pts) {
              if (pt.track === track) {
                continue
              }
              const f = clamp(
                ((pt.x - x) * dx + (pt.y - y) * dy) / (len * len),
                0,
                1
              )
              if (
                Math.hypot(pt.x - x - dx * f, pt.y - y - dy * f) <
                diameter / 2 + 1
              ) {
                cost += 110
              }
            }
            choices.push({ cost, u, v, dx, dy, len })
          }
        }

        choices.sort((ca, cb) => ca.cost - cb.cost)
        const best = choices[0]
        if (best) {
          const { u, v, dx, dy, len } = best
          const line = addNode('i', styles.leader ?? '', '', x, y)
          line.style.width = `${len}px`
          line.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`
          for (let n = 0; n < len; n += 6) {
            reserve(x + (dx * n) / len - 1, y + (dy * n) / len - 1, 2, 2)
          }
          reserve(u, v, a, b)
          const label = addNode('span', clsx(cls, styles.linked), copy, u, v)
          if (track) {
            label.setAttribute('aria-hidden', 'true')
            label.onclick = (evt) => {
              evt.stopPropagation()
              if (!suppressClickRef.current || !evt.detail) {
                choosePinRef.current(track)
              }
            }
          }
          return true
        }
      }

      return false
    }

    const hideTip = () => {
      const tipClass = styles.maplineTooltip
      if (!tipClass) {
        return
      }
      pinsEl.querySelector(`.${tipClass}`)?.remove()
    }

    const showTip = (p: MapPoint) => {
      hideTip()
      if (p.track.id === currentSelected?.id || dragRef.current) {
        return
      }
      const text = level > 0 ? uniqueVenueName(p.track) : p.track.market
      const tip = addNode(
        'span',
        clsx(styles.mapline, styles.maplineActive, styles.maplineTooltip),
        text,
        0,
        0
      )
      tip.style.left = `${clamp(p.x - tip.offsetWidth / 2, 5, w - tip.offsetWidth - 5)}px`
      const above = p.y - tip.offsetHeight - (p.stem || 10) - 6
      tip.style.top = `${above < 4 ? p.y + 14 : above}px`
    }

    for (const p of pts) {
      const { track, x, y } = p
      const isCurrent = track.id === currentSelected?.id
      const isMatched = filteredSet.has(track.id)
      const isArrived = isCurrent && arrivedPinIdRef.current === track.id

      const pin = addNode(
        'button',
        clsx(
          styles.pin,
          isCurrent && styles.current,
          !isMatched && styles.muted,
          isArrived && styles.arrived
        ),
        '',
        x,
        y
      )
      pin.type = 'button'
      const hit = local ? 44 : gap - 1
      pin.style.width = `${hit}px`
      pin.style.height = `${hit}px`
      const ariaTitle = `${track.market} · ${track.trackName} · ${uniqueVenueName(track)}`
      pin.title = ariaTitle
      pin.setAttribute('aria-label', ariaTitle)
      if (isCurrent) {
        pin.setAttribute('aria-current', 'true')
      }

      if (local && y > 40) {
        pin.append(createTeardropSvg(isMatched, isCurrent))
        reserve(x - 16, y - 38, 32, 39)
        p.stem = 38
      } else {
        const spot = document.createElement('i')
        spot.className = styles.spot ?? ''
        spot.style.width = `${diameter}px`
        spot.style.height = `${diameter}px`
        pin.append(spot)
        const r = diameter / 2 + (isCurrent ? 2 : 0)
        reserve(x - r, y - r, 2 * r, 2 * r)
        p.stem = 0
      }

      pin.onclick = (evt) => {
        if (!suppressClickRef.current || !evt.detail) {
          choosePinRef.current(track)
        }
      }
      pin.onpointerenter = (evt) => {
        if (evt.pointerType === 'mouse' && !dragRef.current) {
          showTip(p)
        }
      }
      pin.onpointerleave = hideTip
      pin.onfocus = () => showTip(p)
      pin.onblur = hideTip
    }

    arrivedPinIdRef.current = null

    const activePoint = pts.find((p) => p.track.id === currentSelected?.id)
    if (activePoint) {
      const { track, x, y, stem } = activePoint
      placeLabel(
        level > 0 ? uniqueVenueName(track) : track.city,
        clsx(
          styles.mapline,
          styles.maplineActive,
          level > 0 && styles.maplineCallout
        ),
        x,
        y,
        stem ? 7 : diameter / 2 + 6,
        stem,
        true,
        track
      )
    }

    if (level === 0) {
      const order = pts
        .filter(
          (p) => p.track.id !== currentSelected?.id && filteredSet.has(p.track.id)
        )
        .sort(
          (a, b) =>
            (priorityMap.get(b.track.id) ?? 0) -
            (priorityMap.get(a.track.id) ?? 0)
        )
      const maxCompactLabels = w < 560 ? 6 : order.length
      let placedCount = 0
      for (const p of order) {
        if (placedCount >= maxCompactLabels) {
          break
        }
        if (
          placeLabel(
            p.track.city,
            styles.mapline ?? '',
            p.x,
            p.y,
            diameter / 2 + 6,
            0,
            false,
            p.track
          )
        ) {
          placedCount += 1
        }
      }
    }

    if (level > 0) {
      if (local) {
        for (const p of pts) {
          if (p.track.id !== currentSelected?.id) {
            placeLabel(
              uniqueVenueName(p.track),
              styles.mapline ?? '',
              p.x,
              p.y,
              12,
              p.stem,
              false,
              p.track
            )
          }
        }
      }

      for (const p of pts) {
        usedNames.add(normalizeSearchText(p.track.venueCity))
      }

      const marketNames = currentAnchor
        ? currentAnchor.city
            .split('/')
            .map((part) => normalizeSearchText(part))
            .filter(Boolean)
        : []

      const popThreshold = [0, 120000, 13000, 4500, 2000, 0][level] ?? 0
      const townsHere: Array<{
        name: string
        state: string
        x: number
        y: number
        pop: number
        metro: boolean
        score: number
      }> = []

      for (const [name, state, u, v, pop] of currentPlaces) {
        const x = ox + u * s
        const y = oy + v * s
        if (x < 8 || x > w - 8 || y < 9 || y > h - 9) {
          continue
        }
        const normName = normalizeSearchText(name)
        const isMetro =
          Boolean(currentAnchor) &&
          marketNames.some(
            (mn) =>
              mn === normName ||
              mn.replace(/\s+city$/, '') === normName ||
              mn.replace(/^st\b/, 'saint') === normName
          ) &&
          (state === currentAnchor?.marketState ||
            (currentAnchor !== null &&
              Math.hypot(currentAnchor.x - u, currentAnchor.y - v) < 25))

        if (!isMetro && pop < popThreshold) {
          continue
        }

        const score = pop / (1 + Math.hypot(x - w / 2, y - h / 2) / 180)
        townsHere.push({ name, state, x, y, pop, metro: isMetro, score })
      }

      townsHere.sort(
        (a, b) => Number(b.metro) - Number(a.metro) || b.score - a.score
      )

      let markedNonLocal = false
      const maxTownLabels =
        Math.min(58, Math.max(11, (w * h) / 6900)) + pts.length

      for (const townItem of townsHere) {
        const { name, x, y, pop, metro } = townItem
        if (!local && !metro && !markedNonLocal) {
          for (const p of pts) {
            if (p.track.id !== currentSelected?.id) {
              placeLabel(
                p.track.venueCity,
                styles.mapline ?? '',
                p.x,
                p.y,
                diameter / 2 + 5,
                0,
                false,
                p.track
              )
            }
          }
          markedNonLocal = true
        }

        const key = normalizeSearchText(name)
        if (usedNames.has(key) || !hasRoom(x - 3, y - 3, 6, 6, 5)) {
          continue
        }

        const townCls = clsx(
          styles.town,
          metro && styles.townMetro,
          !metro && pop >= 130000 && styles.townMajor
        )
        const dotCls = clsx(styles.townDot, metro && styles.townDotMetro)

        if (placeLabel(name, townCls, x, y, metro ? 9 : 6)) {
          addNode('i', dotCls, '', x, y)
          reserve(x - 4, y - 4, 8, 8)
          usedNames.add(key)
        }

        if (usedNames.size > maxTownLabels) {
          break
        }
      }
    }
  }, [getCurrentScale])

  drawRef.current = drawMap

  // Trigger map overview when filter or tracks reset, and redraw whenever state/data changes
  const prevOverviewTriggerRef = useRef('')
  useEffect(() => {
    const trigger = `${searchValue}|${choice?.label ?? ''}|${sortMode}|${homeOrigin.label}`
    if (trigger !== prevOverviewTriggerRef.current) {
      prevOverviewTriggerRef.current = trigger
      overview()
      return
    }
    drawMap()
  }, [
    searchValue,
    choice,
    sortMode,
    homeOrigin.label,
    tracks,
    filteredTracks,
    selectedTrackId,
    mapGeometry,
    mapPlaces,
    listOnly,
    overview,
    drawMap
  ])

  // Choose a track from either list row click or map pin click
  const chooseTrack = useCallback(
    (track: TrackFinderItem | null, fromPin: boolean) => {
      const mobile = isMobileViewport()

      if (fromPin && track) {
        arrivedPinIdRef.current = track.id
        setSelectedTrackId(track.id)

        if (mobile) {
          setMobilePromotedId(track.id)
          requestAnimationFrame(() => {
            const mapEl = mapRef.current
            const headEl = headRef.current
            if (mapEl && headEl) {
              const offset =
                mapEl.getBoundingClientRect().top -
                headEl.getBoundingClientRect().bottom
              if (offset < -1) {
                window.scrollBy(0, offset)
              }
            }
            zoomTrack(track, true)
            const rowEl = rowRefs.current.get(track.id)
            const titleBtn = rowEl?.querySelector('button')
            if (titleBtn instanceof HTMLButtonElement) {
              titleBtn.focus({ preventScroll: true })
            }
          })
        } else {
          requestAnimationFrame(() => {
            const rowEl = rowRefs.current.get(track.id)
            const listEl = listRef.current
            if (rowEl && listEl) {
              listEl.scrollTop +=
                rowEl.getBoundingClientRect().top -
                listEl.getBoundingClientRect().top
            }
            zoomTrack(track, true)
            const titleBtn = rowEl?.querySelector('button')
            if (titleBtn instanceof HTMLButtonElement) {
              titleBtn.focus({ preventScroll: true })
            }
          })
        }
        return
      }

      const anchorId = track?.id ?? selectedTrackId
      const rowBefore = anchorId
        ? rowRefs.current.get(anchorId)?.getBoundingClientRect().top
        : undefined

      setSelectedTrackId(track ? track.id : null)

      requestAnimationFrame(() => {
        if (anchorId && rowBefore !== undefined) {
          const rowEl = rowRefs.current.get(anchorId)
          if (rowEl) {
            const delta = rowEl.getBoundingClientRect().top - rowBefore
            if (mobile) {
              window.scrollBy(0, delta)
            } else if (listRef.current) {
              listRef.current.scrollTop += delta
            }

            const rect = rowEl.getBoundingClientRect()
            const barBottom =
              finderRef.current
                ?.querySelector(`.${styles.bar}`)
                ?.getBoundingClientRect().bottom ?? 0
            const containerBottom = mobile
              ? window.innerHeight
              : (listRef.current?.getBoundingClientRect().bottom ??
                window.innerHeight)

            if (
              rect.top < barBottom - 1 ||
              (track && rect.bottom > containerBottom)
            ) {
              rowEl.scrollIntoView({ block: 'start' })
            }
          }
        }

        if (track && levelRef.current > 0) {
          centerTrack(track)
        } else {
          drawRef.current()
        }
      })
    },
    [isMobileViewport, selectedTrackId, zoomTrack, centerTrack]
  )

  const handleChoosePin = useCallback(
    (track: TrackFinderItem) => {
      const isInFiltered = latestRef.current.filteredTracks.some(
        (item) => item.id === track.id
      )
      if (!isInFiltered) {
        geoRequestRef.current += 1
        setChoice(null)
        setSearchValue('')
        setNoticeMsg('')
        setSuggestOpen(false)
        setCursor(-1)
      }
      chooseTrack(track, true)
    },
    [chooseTrack]
  )

  choosePinRef.current = handleChoosePin

  // ResizeObserver for --tf-top and map canvas + font-ready metric clear + mobile media listener
  useEffect(() => {
    const headEl = headRef.current
    const mapEl = mapRef.current
    const finderEl = finderRef.current

    const headObserver = new ResizeObserver(() => {
      if (headEl && finderEl) {
        finderEl.style.setProperty('--tf-top', `${headEl.offsetHeight}px`)
      }
    })
    if (headEl) {
      headObserver.observe(headEl)
    }

    const mapObserver = new ResizeObserver(() => {
      drawRef.current()
    })
    if (mapEl) {
      mapObserver.observe(mapEl)
    }

    const mobileMq = window.matchMedia(MOBILE_BREAKPOINT)
    const onMediaChange = () => {
      textMetricsRef.current.clear()
      if (scaleRef.current && scaleRef.current < getNationalScale()) {
        overview()
      } else {
        drawRef.current()
      }
    }
    mobileMq.addEventListener('change', onMediaChange)

    if (document.fonts) {
      void document.fonts.ready.then(() => {
        textMetricsRef.current.clear()
        drawRef.current()
      })
    }

    return () => {
      headObserver.disconnect()
      mapObserver.disconnect()
      mobileMq.removeEventListener('change', onMediaChange)
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
    }
  }, [getNationalScale, overview])

  // Mobile "Hide map" / "Show map" / "View map" button sync on scroll
  const isPastMap = useCallback(() => {
    const mapEl = mapRef.current
    const headEl = headRef.current
    if (!mapEl || !headEl) {
      return false
    }
    return (
      mapEl.getBoundingClientRect().bottom <=
      headEl.getBoundingClientRect().bottom + 1
    )
  }, [])

  const syncMapToggleLabel = useCallback(() => {
    if (!isMobileViewport()) {
      return
    }
    const nextLabel = listOnly
      ? 'Show map'
      : isPastMap()
        ? 'View map'
        : 'Hide map'
    setMapButtonLabel((prev) => (prev === nextLabel ? prev : nextLabel))
  }, [isMobileViewport, listOnly, isPastMap])

  useEffect(() => {
    syncMapToggleLabel()
    window.addEventListener('scroll', syncMapToggleLabel, { passive: true })
    return () => {
      window.removeEventListener('scroll', syncMapToggleLabel)
    }
  }, [syncMapToggleLabel])

  // Native non-passive wheel + pinch zoom & drag pan listeners on map viewport
  useEffect(() => {
    const vp = viewportRef.current
    const mapEl = mapRef.current
    if (!vp || !mapEl) {
      return
    }

    const offsetAt = (clientX: number, clientY: number): [number, number] => {
      const box = vp.getBoundingClientRect()
      return [
        clientX - box.left - vp.clientWidth / 2,
        clientY - box.top - vp.clientHeight / 2
      ]
    }

    const anchoredView = (
      nextScale: number,
      worldX: number,
      worldY: number,
      px: number,
      py: number
    ) => {
      const target = clamp(nextScale, getNationalScale(), MAX_SCALE)
      setView(target, worldX - px / target, worldY - py / target, true)
    }

    const handleWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.deltaY || !e.cancelable) {
        return
      }
      e.preventDefault()
      const [px, py] = offsetAt(e.clientX, e.clientY)
      const start = getCurrentScale()
      const pixels =
        e.deltaY *
        (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? vp.clientHeight : 1)
      const factor = Math.exp(
        -clamp(pixels * (Math.abs(pixels) < 25 ? 0.012 : 0.0035), -0.55, 0.55)
      )
      anchoredView(
        start * factor,
        cxRef.current + px / start,
        cyRef.current + py / start,
        px,
        py
      )
    }

    const getFingers = (touches: TouchList) => {
      const a = touches[0]
      const b = touches[1]
      if (!a || !b) {
        return null
      }
      const [x, y] = offsetAt(
        (a.clientX + b.clientX) / 2,
        (a.clientY + b.clientY) / 2
      )
      return {
        x,
        y,
        gap: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY))
      }
    }

    const movingCls = styles.moving ?? ''

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 2) {
        return
      }
      if (e.cancelable) {
        e.preventDefault()
      }
      dragRef.current = null
      suppressClickRef.current = true
      if (movingCls) {
        mapEl.classList.remove(movingCls)
      }
      const f = getFingers(e.touches)
      if (!f) {
        return
      }
      const start = getCurrentScale()
      pinchRef.current = {
        x: cxRef.current + f.x / start,
        y: cyRef.current + f.y / start,
        gap: f.gap,
        start
      }
    }

    const handleTouchMove = (e: TouchEvent) => {
      if (!pinchRef.current || e.touches.length !== 2) {
        return
      }
      if (e.cancelable) {
        e.preventDefault()
      }
      const f = getFingers(e.touches)
      if (!f) {
        return
      }
      anchoredView(
        (pinchRef.current.start * f.gap) / pinchRef.current.gap,
        pinchRef.current.x,
        pinchRef.current.y,
        f.x,
        f.y
      )
    }

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinchRef.current = null
      }
    }

    const handlePointerDown = (e: PointerEvent) => {
      if (!e.isPrimary) {
        return
      }
      suppressClickRef.current = false
      const targetEl = e.target instanceof Element ? e.target : null
      const linkedSel = styles.linked ? `button,.${styles.linked}` : 'button'
      if (
        e.pointerType === 'touch' ||
        targetEl?.closest(linkedSel) ||
        levelRef.current === 0 ||
        e.button !== 0
      ) {
        return
      }
      dragRef.current = {
        x: e.clientX,
        y: e.clientY,
        cx: cxRef.current,
        cy: cyRef.current,
        id: e.pointerId
      }
      vp.setPointerCapture(e.pointerId)
      if (movingCls) {
        mapEl.classList.add(movingCls)
      }
    }

    const handlePointerMove = (e: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || drag.id !== e.pointerId) {
        return
      }
      const dx = drag.x - e.clientX
      const dy = drag.y - e.clientY
      if (Math.hypot(dx, dy) > 4) {
        suppressClickRef.current = true
      }
      if (suppressClickRef.current) {
        const curScale = getCurrentScale()
        setView(
          scaleRef.current,
          drag.cx + dx / curScale,
          drag.cy + dy / curScale,
          true
        )
      }
    }

    const handleLostPointerCapture = () => {
      dragRef.current = null
      if (movingCls) {
        mapEl.classList.remove(movingCls)
      }
    }

    const handleViewportClick = (e: globalThis.MouseEvent) => {
      const targetEl = e.target instanceof Element ? e.target : null
      if (suppressClickRef.current || targetEl?.closest('button')) {
        return
      }
      const rect = vp.getBoundingClientRect()
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      let closest: TrackFinderItem | null = null
      let bestDist = 22
      for (const p of pointsRef.current) {
        const d = Math.hypot(p.x - x, p.y - y)
        if (d < bestDist) {
          bestDist = d
          closest = p.track
        }
      }
      if (closest) {
        choosePinRef.current(closest)
      }
    }

    vp.addEventListener('wheel', handleWheel, { passive: false })
    vp.addEventListener('touchstart', handleTouchStart, { passive: false })
    vp.addEventListener('touchmove', handleTouchMove, { passive: false })
    vp.addEventListener('touchend', handleTouchEnd)
    vp.addEventListener('touchcancel', handleTouchEnd)
    vp.addEventListener('pointerdown', handlePointerDown)
    vp.addEventListener('pointermove', handlePointerMove)
    vp.addEventListener('lostpointercapture', handleLostPointerCapture)
    vp.addEventListener('click', handleViewportClick)

    return () => {
      vp.removeEventListener('wheel', handleWheel)
      vp.removeEventListener('touchstart', handleTouchStart)
      vp.removeEventListener('touchmove', handleTouchMove)
      vp.removeEventListener('touchend', handleTouchEnd)
      vp.removeEventListener('touchcancel', handleTouchEnd)
      vp.removeEventListener('pointerdown', handlePointerDown)
      vp.removeEventListener('pointermove', handlePointerMove)
      vp.removeEventListener('lostpointercapture', handleLostPointerCapture)
      vp.removeEventListener('click', handleViewportClick)
    }
  }, [getCurrentScale, getNationalScale, setView])

  // Close suggestion menu when clicking or focusing outside the search form
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const targetEl = e.target instanceof Node ? e.target : null
      if (targetEl && formRef.current && !formRef.current.contains(targetEl)) {
        setSuggestOpen(false)
        setCursor(-1)
      }
    }
    const onFocusIn = (e: FocusEvent) => {
      if (e.target !== inputRef.current) {
        setSuggestOpen(false)
        setCursor(-1)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('focusin', onFocusIn)
    }
  }, [])

  // Search handlers
  const resetSearch = useCallback(() => {
    geoRequestRef.current += 1
    setChoice(null)
    setSearchValue('')
    setNoticeMsg('')
    setSuggestOpen(false)
    setCursor(-1)
    scrollToFinderTop()
    inputRef.current?.focus({ preventScroll: true })
  }, [scrollToFinderTop])

  const acceptSuggestion = useCallback(
    (option: SuggestionOption) => {
      setChoice(option)
      setSearchValue(option.label)
      if (option.kind === 'town') {
        setSortMode('nearest')
      }
      setSuggestOpen(false)
      setCursor(-1)
      inputRef.current?.blur()
      scrollToFinderTop()
    },
    [scrollToFinderTop]
  )

  const handleInputChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const val = e.target.value
      geoRequestRef.current += 1
      setChoice(null)
      setNoticeMsg('')
      setSearchValue(val)
      setCursor(-1)
      if (/^\d{5}$/.test(val.trim())) {
        setSortMode('nearest')
      }
      setSuggestOpen(true)
      scrollToFinderTop()
    },
    [scrollToFinderTop]
  )

  const handleInputFocus = useCallback(() => {
    if (!choice) {
      setSuggestOpen(true)
    }
  }, [choice])

  const handleInputKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (!suggestOpen || suggestionsList.length === 0) {
          resetSearch()
        } else {
          setSuggestOpen(false)
          setCursor(-1)
        }
        return
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') {
        return
      }
      if (!suggestOpen) {
        setSuggestOpen(true)
      }
      if (suggestionsList.length === 0) {
        return
      }
      e.preventDefault()
      const nextIndex =
        cursor < 0
          ? e.key === 'ArrowDown'
            ? 0
            : suggestionsList.length - 1
          : (cursor + (e.key === 'ArrowDown' ? 1 : -1) + suggestionsList.length) %
            suggestionsList.length
      setCursor(nextIndex)
      const optEl = suggestRef.current?.children[nextIndex]
      if (optEl instanceof HTMLElement) {
        optEl.scrollIntoView({ block: 'nearest' })
      }
    },
    [cursor, resetSearch, suggestOpen, suggestionsList.length]
  )

  const handleFormSubmit = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault()
      const selectedOption = cursor >= 0 ? suggestionsList[cursor] : undefined
      if (selectedOption) {
        acceptSuggestion(selectedOption)
        return
      }
      if (filteredTracks.length === 0 && suggestionsList.length === 1) {
        const only = suggestionsList[0]
        if (only) {
          acceptSuggestion(only)
        }
        return
      }
      if (filteredTracks.length === 0 && suggestionsList.length > 1) {
        return
      }
      setSuggestOpen(false)
      setCursor(-1)
      inputRef.current?.blur()
      scrollToFinderTop()
    },
    [
      acceptSuggestion,
      cursor,
      filteredTracks.length,
      scrollToFinderTop,
      suggestionsList
    ]
  )

  const handleSortChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => {
      const val: SortMode =
        e.target.value === 'soonest' ? 'soonest' : 'nearest'
      setSortMode(val)
      setSuggestOpen(false)
      setCursor(-1)
      scrollToFinderTop()
    },
    [scrollToFinderTop]
  )

  const handleNearMe = useCallback(() => {
    const ticket = geoRequestRef.current + 1
    geoRequestRef.current = ticket

    const handleFailure = () => {
      if (ticket === geoRequestRef.current) {
        setNoticeMsg(
          'Location unavailable. Search by city or ZIP code instead.'
        )
      }
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      handleFailure()
      return
    }

    setNoticeMsg('Finding nearby tracks…')
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (ticket !== geoRequestRef.current) {
          return
        }
        setGeoHomeOverride({
          lat: coords.latitude,
          lon: coords.longitude,
          label: 'you'
        })
        setChoice(null)
        setSearchValue('')
        setSortMode('nearest')
        setNoticeMsg('')
        scrollToFinderTop()
      },
      handleFailure,
      { timeout: 9000, maximumAge: 300000 }
    )
  }, [scrollToFinderTop])

  const handleToggleMap = useCallback(() => {
    if (listOnly || isPastMap()) {
      setListOnly(false)
      scrollToFinderTop()
      requestAnimationFrame(() => drawRef.current())
    } else {
      setListOnly(true)
    }
  }, [isPastMap, listOnly, scrollToFinderTop])

  const handleMapKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      const dirs: Record<string, [number, number]> = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1]
      }
      const dir = dirs[e.key]
      if (dir && levelRef.current > 0) {
        e.preventDefault()
        const curScale = getCurrentScale()
        setView(
          scaleRef.current,
          cxRef.current + (dir[0] * 80) / curScale,
          cyRef.current + (dir[1] * 80) / curScale,
          true
        )
        mapRef.current?.focus({ preventScroll: true })
      }
      if (e.key === '+' || e.key === '=') {
        zoomStep(1)
      }
      if (e.key === '-') {
        zoomStep(-1)
      }
      if (e.key === 'Escape') {
        overview()
      }
    },
    [getCurrentScale, overview, setView, zoomStep]
  )

  // Booking & Notify Me handlers matching BookingEventCta / BookingEventCard
  const getBookingHref = useCallback(
    (track: TrackFinderItem, dateItem: TrackFinderEventDate): string => {
      if (bookingEnableLegacyBooking) {
        return getLegacyEventBookingLink(dateItem.rawEvent)
      }
      const params = getBookingLinkParams(
        track.rawTrack,
        dateItem.rawEvent,
        true
      )
      return `${ROUTES.BOOKING.HOME}?${params.toString()}`
    },
    [bookingEnableLegacyBooking]
  )

  const performBookingMutations = useCallback(
    async (
      track: TrackDataFragment,
      dateItem: TrackFinderEventDate,
      shouldClearCart: boolean
    ) => {
      if (shouldClearCart) {
        try {
          await resetAfter.mutateAsync({ pageId: 'location' })
        } catch (error) {
          logger.error('Error clearing cart during booking switch:', { error })
        }
      }

      const formattedTrack: TrackDataFragment = {
        __typename: track.__typename,
        id: track.id,
        config: track.config,
        model: track.model
      }

      await Promise.all([
        setEvent.mutateAsync(dateItem.rawEvent),
        setTrack.mutateAsync(formattedTrack),
        setLocationTrack.mutateAsync(formattedTrack),
        setIntendedPage.mutateAsync('date_and_car')
      ])

      router.push(ROUTES.BOOKING.HOME)
    },
    [
      resetAfter,
      router,
      setEvent,
      setIntendedPage,
      setLocationTrack,
      setTrack
    ]
  )

  const handleBookNowClick = useCallback(
    (
      e: MouseEvent<HTMLAnchorElement>,
      track: TrackFinderItem,
      dateItem: TrackFinderEventDate
    ) => {
      // Allow Cmd/Ctrl/Shift/middle-click to open link natively in new tab
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
        return
      }

      e.preventDefault()
      if (isBookingPending) {
        return
      }

      ga4.trackBookNow({
        track_id: track.rawTrack.id,
        track_name: track.rawTrack.config?.title ?? undefined,
        event_id: dateItem.rawEvent.id,
        event_title: dateItem.rawEvent.model?.title ?? undefined,
        rocket_rez_event_id: dateItem.rocketRezId || undefined,
        page_path: window.location.pathname
      })

      if (bookingEnableLegacyBooking) {
        router.push(getLegacyEventBookingLink(dateItem.rawEvent))
        return
      }

      const isNewTrack = booking?.track?.id !== track.rawTrack.id
      const isNewEvent = booking?.event?.id !== dateItem.rawEvent.id

      if (
        (cartData.contents.totalItems > 0 || cartData.contents.hasCars) &&
        (isNewTrack || isNewEvent)
      ) {
        showDialog({
          translations: {
            title: tChange('title'),
            description: tChange('description'),
            confirmButton: tChange('button.confirm'),
            cancelButton: tChange('button.cancel')
          },
          onConfirm: async () => {
            try {
              await performBookingMutations(track.rawTrack, dateItem, true)
            } catch (error) {
              logger.error('Error switching track booking:', { error })
              window.location.reload()
            }
          },
          onCancel: () => {}
        })
        return
      }

      void performBookingMutations(
        track.rawTrack,
        dateItem,
        isNewTrack || isNewEvent
      ).catch((error) => {
        logger.error('Error initializing track booking:', { error })
        window.location.reload()
      })
    },
    [
      booking?.event?.id,
      booking?.track?.id,
      bookingEnableLegacyBooking,
      cartData.contents.hasCars,
      cartData.contents.totalItems,
      ga4,
      isBookingPending,
      performBookingMutations,
      router,
      showDialog,
      tChange
    ]
  )

  const handleNotifyMe = useCallback(
    (track: TrackFinderItem, isSoldOut: boolean) => {
      const klaviyoFormId = process.env.NEXT_PUBLIC_KLAVIYO_NOTIFY_FORM_ID
      showDialog({
        translations: {
          title: `Notify Me - ${track.trackName}`,
          description: isSoldOut
            ? `This event is sold out. Sign up to get notified via email if tickets become available or as soon as new driving dates are scheduled for ${track.trackName}!`
            : `Sign up to get notified via email as soon as new driving dates are scheduled for ${track.trackName}!`,
          confirmButton: 'Got It',
          cancelButton: 'Close',
          ...(klaviyoFormId && { klaviyoFormId })
        },
        onConfirm: () => {}
      })
    },
    [showDialog]
  )

  const getSelectedDateIndex = useCallback(
    (track: TrackFinderItem): number => {
      const stored = selectedDateByTrack[track.id]
      if (stored !== undefined && stored >= 0 && stored < track.dates.length) {
        return stored
      }
      const firstOpen = track.dates.findIndex((d) => !d.soldOut)
      return firstOpen >= 0 ? firstOpen : 0
    },
    [selectedDateByTrack]
  )

  const hasResults = filteredTracks.length > 0
  const showSuggestListbox = suggestOpen && suggestionsList.length > 0
  const sortLabel =
    sortMode === 'soonest' ? 'Soonest' : `Nearest to ${activeOrigin.label}`
  const isNumericQuery = /^\d/.test(searchValue.trim())

  return (
    <div
      ref={finderRef}
      className={clsx(
        styles.finder,
        listOnly && styles.listOnly,
        !isLoadingTracks && !hasResults && styles.noResults
      )}
    >
      {/* Inline SVG symbol definitions scoped by unique ID */}
      <svg
        width="0"
        height="0"
        style={{ position: 'absolute' }}
        aria-hidden="true"
        xmlns={SVG_NS}
      >
        <defs>
          <symbol id={`tf-search-${uid}`} viewBox="0 0 24 24">
            <circle cx="10" cy="10" r="7.4" />
            <path d="m16 16 5 5" />
          </symbol>
          <symbol id={`tf-target-${uid}`} viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="8" />
            <circle cx="12" cy="12" r="3" />
            <path d="M12 1v3m0 16v3M1 12h3m16 0h3" />
          </symbol>
          <symbol id={`tf-down-${uid}`} viewBox="0 0 24 24">
            <path d="m5 9 7 7 7-7" />
          </symbol>
          <symbol id={`tf-cross-${uid}`} viewBox="0 0 24 24">
            <path d="M5 5l14 14M19 5 5 19" />
          </symbol>
          <symbol id={`tf-atlas-${uid}`} viewBox="0 0 24 24">
            <path d="m2 5 7-3 6 3 7-3v17l-7 3-6-3-7 3ZM9 2v17m6-14v17" />
          </symbol>
          <symbol id={`tf-fit-${uid}`} viewBox="0 0 24 24">
            <path d="M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6" />
          </symbol>
          <symbol id={`tf-calendar-${uid}`} viewBox="0 0 24 24">
            <rect x="3" y="5" width="18" height="16" rx="2" />
            <path d="M7 3v4m10-4v4M3 10h18M8 15h2m4 0h2" />
          </symbol>
          <symbol id={`tf-marker-${uid}`} viewBox="0 0 24 24">
            <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" />
            <circle cx="12" cy="10" r="2.8" />
          </symbol>
          <symbol id={`tf-arrow-${uid}`} viewBox="0 0 24 24">
            <path d="M3 12h17m-7-7 7 7-7 7" />
          </symbol>
        </defs>
      </svg>

      {/* Heading & Search Combobox */}
      <div ref={headRef} className={styles.head}>
        <div className={styles.heading}>
          <HeadingTag className={styles.pageTitle}>
            {title || 'Find an event'}
          </HeadingTag>
          <button
            type="button"
            className={styles.toggleMap}
            aria-expanded={!listOnly}
            aria-controls={`tf-map-${uid}`}
            onClick={handleToggleMap}
          >
            <svg className={styles.ico} aria-hidden="true">
              <use href={`#tf-atlas-${uid}`} />
            </svg>
            <span>{mapButtonLabel}</span>
          </button>
        </div>

        <form
          ref={formRef}
          role="search"
          className={styles.searchForm}
          onSubmit={handleFormSubmit}
        >
          <div className={styles.field}>
            <svg className={styles.ico} aria-hidden="true">
              <use href={`#tf-search-${uid}`} />
            </svg>
            <input
              ref={inputRef}
              type="search"
              className={styles.searchInput}
              placeholder="City, state, ZIP or track"
              aria-label="Search by city, state, ZIP code or track"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={showSuggestListbox}
              aria-controls={`tf-suggest-${uid}`}
              aria-activedescendant={
                showSuggestListbox && cursor >= 0
                  ? `tf-option-${uid}-${cursor}`
                  : undefined
              }
              autoComplete="off"
              enterKeyHint="search"
              spellCheck={false}
              value={searchValue}
              onChange={handleInputChange}
              onFocus={handleInputFocus}
              onKeyDown={handleInputKeyDown}
            />
            {searchValue && (
              <button
                type="button"
                className={styles.clearBtn}
                aria-label="Clear search"
                onClick={resetSearch}
              >
                <svg className={styles.ico} aria-hidden="true">
                  <use href={`#tf-cross-${uid}`} />
                </svg>
              </button>
            )}
            {!searchValue && (
              <button
                type="button"
                className={styles.loc}
                aria-label="Use my location"
                title="Use my location"
                onClick={handleNearMe}
              >
                <svg className={styles.ico} aria-hidden="true">
                  <use href={`#tf-target-${uid}`} />
                </svg>
                <span>Near me</span>
              </button>
            )}
          </div>

          {showSuggestListbox && (
            <div
              ref={suggestRef}
              id={`tf-suggest-${uid}`}
              className={styles.suggest}
              role="listbox"
              aria-label="Suggestions"
              onMouseDown={(e) => e.preventDefault()}
            >
              {suggestionsList.map((option, idx) => (
                <div
                  key={`${option.kind}-${option.label}-${idx}`}
                  id={`tf-option-${uid}-${idx}`}
                  className={styles.option}
                  role="option"
                  aria-selected={idx === cursor}
                  onClick={() => acceptSuggestion(option)}
                >
                  <svg className={styles.ico} aria-hidden="true">
                    <use
                      href={
                        option.kind === 'track'
                          ? `#tf-marker-${uid}`
                          : `#tf-target-${uid}`
                      }
                    />
                  </svg>
                  <span>
                    {option.label}
                    <small>{option.description}</small>
                  </span>
                </div>
              ))}
            </div>
          )}
        </form>

        {noticeMsg && (
          <p role="status" className={styles.notice}>
            {noticeMsg}
          </p>
        )}
      </div>

      {/* Interactive U.S. Track Map */}
      <section
        ref={mapRef}
        id={`tf-map-${uid}`}
        className={clsx(styles.map, styles.overview)}
        aria-label="Interactive track map"
        tabIndex={0}
        aria-describedby={`tf-instructions-${uid}`}
        onKeyDown={handleMapKeyDown}
      >
        <span className={styles.sr} id={`tf-instructions-${uid}`}>
          Select a track to zoom to its town and view dates. Use plus and minus
          or hold Control or Command while scrolling to zoom. Drag or use arrow
          keys to pan. On touchscreens, scroll the page with one finger and use
          two fingers to pan or pinch. Escape returns to all tracks.
        </span>

        <div ref={viewportRef} className={styles.viewport}>
          <svg
            ref={landSvgRef}
            className={styles.landSvg}
            xmlns={SVG_NS}
            viewBox="0 0 600 600"
            aria-hidden="true"
            focusable="false"
          >
            {mapGeometry && (
              <>
                <g className={styles.statesGroup}>
                  {mapGeometry.states.map((st) => (
                    <path key={st.id} id={st.id} d={st.d} />
                  ))}
                </g>
                {mapGeometry.counties && (
                  <path
                    className={styles.countiesPath}
                    vectorEffect="non-scaling-stroke"
                    d={mapGeometry.counties}
                  />
                )}
                {mapGeometry.stateBorders && (
                  <path
                    className={styles.stateBordersPath}
                    vectorEffect="non-scaling-stroke"
                    d={mapGeometry.stateBorders}
                  />
                )}
              </>
            )}
          </svg>
          <div ref={pinsRef} className={styles.pinsLayer} />
        </div>

        <div className={styles.mapControls}>
          <button
            type="button"
            className={clsx(styles.navbtn, styles.fitBtn)}
            hidden={mapViewState.level === 0 && !hasResults}
            onClick={() => {
              if (mapViewState.level > 0) {
                overview()
              } else {
                zoomTrack(anchorTrack, false)
              }
            }}
          >
            <svg className={styles.ico} aria-hidden="true">
              <use href={`#tf-fit-${uid}`} />
            </svg>
            <span>
              {mapViewState.level > 0
                ? 'All U.S. tracks'
                : anchorTrack
                  ? `Zoom to ${anchorTrack.venueCity}`
                  : 'All U.S. tracks'}
            </span>
          </button>

          <span className={styles.zoomHint} aria-hidden="true">
            {isMacPlatform ? '⌘ + scroll to zoom' : 'Ctrl + scroll to zoom'}
          </span>

          <div className={styles.zoom}>
            <button
              type="button"
              className={styles.navbtn}
              aria-label="Recenter on selected track"
              title="Recenter on selected track"
              hidden={mapViewState.level === 0 || !hasResults}
              onClick={() => {
                if (anchorTrack) {
                  centerTrack(anchorTrack)
                }
              }}
            >
              <svg className={styles.ico} aria-hidden="true">
                <use href={`#tf-target-${uid}`} />
              </svg>
            </button>
            <button
              type="button"
              title="Zoom out"
              aria-label="Zoom out"
              className={styles.navbtn}
              disabled={!mapViewState.canZoomOut}
              onClick={() => zoomStep(-1)}
            >
              <svg className={styles.ico} viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 12h16" />
              </svg>
            </button>
            <button
              type="button"
              title="Zoom in"
              aria-label="Zoom in"
              className={styles.navbtn}
              disabled={!mapViewState.canZoomIn}
              onClick={() => zoomStep(1)}
            >
              <svg className={styles.ico} viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 12h16M12 4v16" />
              </svg>
            </button>
          </div>
        </div>
      </section>

      {/* Sticky Count & Sort Bar */}
      <div className={styles.bar}>
        <span className={styles.count} role="status">
          {isLoadingTracks
            ? 'Loading tracks…'
            : `${filteredTracks.length} ${filteredTracks.length === 1 ? 'track' : 'tracks'}`}
        </span>
        {hasResults && (
          <label
            className={styles.sort}
            title={
              sortMode === 'soonest'
                ? 'Soonest event first'
                : `Nearest to ${activeOrigin.label}`
            }
          >
            <span>{sortLabel}</span>
            <svg className={styles.ico} aria-hidden="true">
              <use href={`#tf-down-${uid}`} />
            </svg>
            <select
              aria-label="Sort tracks by"
              value={sortMode}
              onChange={handleSortChange}
            >
              <option value="nearest">Nearest</option>
              <option value="soonest">Soonest</option>
            </select>
          </label>
        )}
      </div>

      {/* Synchronized Track Accordion List */}
      <section
        ref={listRef}
        className={styles.results}
        aria-label="Track results"
      >
        {isLoadingTracks ? (
          <div className={styles.loading}>Loading tracks and events…</div>
        ) : !hasResults ? (
          <div className={styles.empty}>
            <h2>
              {isNumericQuery ? 'Check your ZIP code' : 'No matching tracks'}
            </h2>
            <p>
              {isNumericQuery
                ? 'Enter a valid five-digit U.S. ZIP code, or search by city.'
                : 'Try a nearby city, state, ZIP code or track name.'}
            </p>
            <button
              type="button"
              className={styles.book}
              onClick={resetSearch}
            >
              Clear search
            </button>
          </div>
        ) : (
          displayedTracks.map((track) => {
            const isActive = track.id === selectedTrackId
            const dist = distanceByTrackId.get(track.id) ?? 0
            const distanceText =
              dist < 1 ? '<1' : Math.round(dist).toLocaleString('en-US')
            const selectedDateIdx = getSelectedDateIndex(track)
            const activeDate = track.dates[selectedDateIdx] ?? null
            const firstDate = track.dates[0] ?? null
            const isPairsGrid =
              track.dates.length === 2 || track.dates.length === 4

            return (
              <article
                key={track.id}
                ref={(el) => setRowRef(track.id, el)}
                className={clsx(styles.row, isActive && styles.rowActive)}
                aria-labelledby={`tf-name-${uid}-${track.id}`}
                onClick={(e) => {
                  const targetEl = e.target instanceof Element ? e.target : null
                  if (
                    targetEl?.closest('a') ||
                    targetEl?.closest(`.${styles.date}`) ||
                    targetEl?.closest(`.${styles.notifyBtn}`)
                  ) {
                    return
                  }
                  chooseTrack(isActive ? null : track, false)
                }}
              >
                <h2>
                  <button
                    type="button"
                    className={styles.title}
                    aria-expanded={isActive}
                    aria-controls={`tf-events-${uid}-${track.id}`}
                  >
                    <span
                      className={styles.city}
                      id={`tf-name-${uid}-${track.id}`}
                    >
                      {track.market}
                    </span>
                    <span
                      className={styles.miles}
                      title={`Approximate miles from ${activeOrigin.label}`}
                    >
                      {distanceText} mi
                    </span>
                    <svg className={styles.ico} aria-hidden="true">
                      <use href={`#tf-down-${uid}`} />
                    </svg>
                  </button>
                </h2>

                <span className={styles.track}>{track.trackName}</span>

                {track.address && (
                  <a
                    className={styles.addr}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Open in Google Maps, ${track.address}`}
                    href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(track.address)}`}
                  >
                    <svg className={styles.ico} aria-hidden="true">
                      <use href={`#tf-marker-${uid}`} />
                    </svg>
                    <span>{track.address}</span>
                  </a>
                )}

                <div id={`tf-events-${uid}-${track.id}`}>
                  {isActive ? (
                    <>
                      {track.dates.length > 1 && activeDate ? (
                        <>
                          <div className={styles.cal}>
                            <svg className={styles.ico} aria-hidden="true">
                              <use href={`#tf-calendar-${uid}`} />
                            </svg>
                            <span>
                              Choose a date in {activeDate.start.slice(0, 4)}
                            </span>
                          </div>
                          <div
                            className={clsx(
                              styles.dates,
                              isPairsGrid && styles.datesPairs
                            )}
                            role="group"
                            aria-label={`Choose an event for ${track.city}`}
                          >
                            {track.dates.map((d, idx) => {
                              const dateLabel = formatEventRange(
                                d.start,
                                d.end,
                                false
                              ).replace(' – ', '–')
                              const weekdays = formatWeekdaySpan(d.start, d.end)
                              const fullAria = `${formatEventRange(d.start, d.end, true)}, ${weekdays}${d.soldOut ? ', Sold out' : ''}`
                              return (
                                <button
                                  key={d.eventId}
                                  type="button"
                                  className={clsx(
                                    styles.date,
                                    d.soldOut && styles.dateSoldOut
                                  )}
                                  aria-label={fullAria}
                                  aria-pressed={idx === selectedDateIdx}
                                  onClick={(evt) => {
                                    evt.stopPropagation()
                                    setSelectedDateByTrack((prev) => ({
                                      ...prev,
                                      [track.id]: idx
                                    }))
                                  }}
                                >
                                  <span>{dateLabel}</span>
                                  <span className={styles.weekdays}>
                                    {d.soldOut ? 'Sold out' : weekdays}
                                  </span>
                                </button>
                              )
                            })}
                          </div>
                        </>
                      ) : (
                        <div className={styles.cal}>
                          <svg className={styles.ico} aria-hidden="true">
                            <use href={`#tf-calendar-${uid}`} />
                          </svg>
                          <span>
                            {activeDate
                              ? `${formatEventRange(activeDate.start, activeDate.end, true)}${activeDate.soldOut ? ' (Sold out)' : ''}`
                              : 'Dates to be announced'}
                          </span>
                        </div>
                      )}

                      <div className={styles.actions}>
                        {activeDate && !activeDate.soldOut ? (
                          <a
                            className={styles.book}
                            href={getBookingHref(track, activeDate)}
                            aria-label={`Book ${track.city}, ${formatEventRange(activeDate.start, activeDate.end, true)}`}
                            onClick={(evt) =>
                              handleBookNowClick(evt, track, activeDate)
                            }
                          >
                            <span>Book now</span>
                            <svg className={styles.ico} aria-hidden="true">
                              <use href={`#tf-arrow-${uid}`} />
                            </svg>
                          </a>
                        ) : (
                          <button
                            type="button"
                            className={styles.notifyBtn}
                            onClick={(evt) => {
                              evt.stopPropagation()
                              handleNotifyMe(
                                track,
                                Boolean(activeDate?.soldOut)
                              )
                            }}
                          >
                            Notify me
                          </button>
                        )}

                        {track.trackUrl && (
                          <Link className={styles.detail} href={track.trackUrl}>
                            View track
                          </Link>
                        )}
                      </div>
                    </>
                  ) : firstDate ? (
                    <button
                      type="button"
                      className={styles.cal}
                      aria-label={`Show event dates for ${track.city}`}
                    >
                      <svg className={styles.ico} aria-hidden="true">
                        <use href={`#tf-calendar-${uid}`} />
                      </svg>
                      <span>
                        {formatEventRange(firstDate.start, firstDate.end, true)}
                      </span>
                      {track.dates.length > 1 && (
                        <span className={styles.more}>
                          +{track.dates.length - 1} more
                        </span>
                      )}
                    </button>
                  ) : (
                    <div className={styles.cal}>Dates to be announced</div>
                  )}
                </div>
              </article>
            )
          })
        )}
      </section>

      {/* Distance & Map Data Attribution */}
      <footer className={styles.footer}>
        <span>
          Approximate straight-line distances from {activeOrigin.label}. Check
          booking for current availability.
        </span>
        <span className={styles.credits}>
          Map data from the U.S. Census Bureau and{' '}
          <a
            href="https://www.geonames.org/"
            target="_blank"
            rel="noopener noreferrer"
          >
            GeoNames
          </a>{' '}
          (
          <a
            href="https://creativecommons.org/licenses/by/4.0/"
            target="_blank"
            rel="noopener noreferrer"
          >
            CC BY 4.0
          </a>
          ).
        </span>
      </footer>
    </div>
  )
}
