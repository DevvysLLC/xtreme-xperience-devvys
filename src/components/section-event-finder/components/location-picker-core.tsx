'use client'

import clsx from 'clsx'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from 'react'
import { ROUTES } from '../../../config/routes'
import type { EventDataFragment } from '../../../core/dato/fragments/event-data.typegen'
import type { TrackDataFragment } from '../../../core/dato/fragments/track-data.typegen'
import { initMainBus } from '../../../core/messaging/main'
import { SCROLL_TO_SECTION_MESSAGE_NAME } from '../../../core/messaging/main/messages/scrollto-section'
import { useLocation, useLocationSearchLabel } from '../../../features/location'
import {
  useTracksFiltered,
  useTracksSortedByDistance
} from '../../../features/tracks'
import { isEventPassed } from '../../../utils/is-event-passed'
import { BookingLocationCta } from '../../booking-location-cta'
import { CoreMap, type MapMarker } from '../../core-map'
import { DEFAULT_LAT, DEFAULT_LONG } from '../../core-map/config'
import styles from '../style.module.scss'
import { DateRangePicker } from './date-range-picker'
import { SearchBar } from './search-bar'
import { SortSelect } from './sort-select'

export type LocationPickerCoreProps = {
  initialSearchValue?: string
  onSearchChange?: (query: string) => void
  renderEvent: (
    event: EventDataFragment,
    tracks: TrackDataFragment[],
    index: number
  ) => ReactNode
  loadingMessage?: string
  emptyMessage?: string
  title?: ReactNode
  className?: string
}

type SearchSource = 'user' | 'track' | 'location' | 'marker'

const normalizeToStartOfDay = (date: Date): Date => {
  const normalizedDate = new Date(date)
  normalizedDate.setHours(0, 0, 0, 0)
  return normalizedDate
}

const addDays = (date: Date, days: number): Date => {
  const nextDate = new Date(date)
  nextDate.setDate(nextDate.getDate() + days)
  return nextDate
}

const filterEventsByDateRange = (
  events: EventDataFragment[],
  filterStart: Date | null,
  filterEnd: Date | null
): EventDataFragment[] => {
  const normalizedFilterStart = filterStart
    ? normalizeToStartOfDay(filterStart)
    : null
  const normalizedFilterEndExclusive = filterEnd
    ? addDays(normalizeToStartOfDay(filterEnd), 1)
    : null

  return events.filter((event) => {
    if (!event.model?.startDate) {
      return false
    }

    const eventStart = normalizeToStartOfDay(new Date(event.model.startDate))
    const eventEndExclusive = event.model.endDate
      ? addDays(normalizeToStartOfDay(new Date(event.model.endDate)), 1)
      : addDays(eventStart, 1)

    const isPassed = isEventPassed(event.model.startDate, event.model.endDate)

    // Past events are always retained so users can view track pages & click Notify Me
    if (isPassed) {
      return true
    }

    if (normalizedFilterStart && normalizedFilterEndExclusive) {
      return (
        eventStart < normalizedFilterEndExclusive &&
        eventEndExclusive > normalizedFilterStart
      )
    }

    if (normalizedFilterStart) {
      return eventEndExclusive > normalizedFilterStart
    }

    return true
  })
}

const getEventTrackKey = (event: EventDataFragment): string =>
  event.model?.track?.config?.handle ??
  event.model?.track?.model?.nickname ??
  ''

const getEventTrackDistance = (
  event: EventDataFragment,
  tracksDistanceMap: Map<string, number>
): number => {
  const key = getEventTrackKey(event)
  if (!key) {
    return Number.POSITIVE_INFINITY
  }
  return tracksDistanceMap.get(key) ?? Number.POSITIVE_INFINITY
}

const sortEventsByDate = (events: EventDataFragment[]) => {
  return events.sort((a, b) => {
    const aPassed = isEventPassed(a.model?.startDate, a.model?.endDate)
    const bPassed = isEventPassed(b.model?.startDate, b.model?.endDate)

    if (aPassed !== bPassed) {
      return aPassed ? 1 : -1
    }

    const startDateA = a.model?.startDate
    const startDateB = b.model?.startDate
    if (!startDateA) {
      return 1
    }
    if (!startDateB) {
      return -1
    }
    const timeA = new Date(startDateA).getTime()
    const timeB = new Date(startDateB).getTime()

    return timeA - timeB
  })
}

const sortEventsByDistance = (
  events: EventDataFragment[],
  tracksDistanceMap: Map<string, number>
) => {
  const formattedEvents = events.map((event) => ({
    ...event,
    distance: getEventTrackDistance(event, tracksDistanceMap),
    isPassed: isEventPassed(event.model?.startDate, event.model?.endDate)
  }))

  return formattedEvents.sort((a, b) => {
    if (a.isPassed !== b.isPassed) {
      return a.isPassed ? 1 : -1
    }
    if (a.distance === b.distance) {
      return 0
    }
    return a.distance - b.distance
  })
}

const sortEvents = (
  events: EventDataFragment[],
  sortBy: string,
  tracksDistanceMap: Map<string, number> | null
): EventDataFragment[] => {
  if (!events.length) {
    return events
  }

  const eventsCopy = [...events]

  switch (sortBy) {
    case 'date-asc':
      return sortEventsByDate(eventsCopy)
    case 'distance-asc': {
      if (!tracksDistanceMap?.size) {
        return eventsCopy
      }

      return sortEventsByDistance(eventsCopy, tracksDistanceMap)
    }
    default:
      return eventsCopy
  }
}

export const LocationPickerCore = ({
  initialSearchValue,
  onSearchChange,
  renderEvent,
  loadingMessage,
  emptyMessage,
  title,
  className
}: LocationPickerCoreProps) => {
  const t = useTranslations('section_event_finder')
  const router = useRouter()
  const { data: location } = useLocation()
  const sectionContentId = `event-finder-content-${useId()}`

  // Use explicit initialSearchValue when provided (e.g. state name on Choose Location page);
  // otherwise default to empty string so the map shows all locations by default.
  const effectiveInitialValue = initialSearchValue ?? ''

  const [searchQuery, setSearchQuery] = useState(effectiveInitialValue)
  const [filterSortBy, setFilterSortBy] = useState('distance-asc')
  const [filterStartDate, setFilterStartDate] = useState<Date | null>(null)
  const [filterEndDate, setFilterEndDate] = useState<Date | null>(null)
  const [selectedMarkerCoordinates, setSelectedMarkerCoordinates] = useState<{
    latitude: number
    longitude: number
  } | null>(null)
  const [searchSource, setSearchSource] = useState<SearchSource>(
    effectiveInitialValue.trim() ? 'track' : 'user'
  )

  // Track the previous initialSearchValue to detect changes from store hydration
  const prevInitialSearchValue = useRef(initialSearchValue)

  // Sync search query when initialSearchValue changes
  useEffect(() => {
    if (
      initialSearchValue &&
      initialSearchValue !== prevInitialSearchValue.current
    ) {
      setSearchSource('track')
      setSearchQuery(initialSearchValue)
      setFilterSortBy('distance-asc')
      prevInitialSearchValue.current = initialSearchValue
    }
  }, [initialSearchValue])

  // Sync search query when user explicitly triggers "Find My Location" or clears it
  const prevCoordsRef = useRef<{
    lat: number | null | undefined
    lng: number | null | undefined
  }>({
    lat: location?.latitude,
    lng: location?.longitude
  })
  const handleLocationLabelChange = useCallback(
    (label: string) => {
      const coordsChanged =
        location?.latitude !== prevCoordsRef.current.lat ||
        location?.longitude !== prevCoordsRef.current.lng
      prevCoordsRef.current = {
        lat: location?.latitude,
        lng: location?.longitude
      }

      // Ignore label changes caused only by a persisted track nickname;
      // keep default view showing all locations sorted by nearest coordinates.
      const isTrackNickname = label === location?.track?.model?.nickname
      if (isTrackNickname && !coordsChanged) {
        return
      }

      if (!label && !initialSearchValue) {
        setSearchSource('user')
        setSelectedMarkerCoordinates(null)
        setSearchQuery('')
        setFilterSortBy('distance-asc')
        onSearchChange?.('')
      }
    },
    [
      initialSearchValue,
      location?.latitude,
      location?.longitude,
      location?.track?.model?.nickname,
      onSearchChange
    ]
  )
  useLocationSearchLabel(handleLocationLabelChange)

  const {
    tracks,
    events: trackEvents,
    markers,
    searchLocation,
    isLoading,
    isGeocoding
  } = useTracksFiltered(searchQuery)

  // When the location store has coordinates, use them directly for distance
  // calculation instead of geocoding the search text (which may be a track
  // name that geocodes to the wrong place)
  const locationCoordinates = useMemo(() => {
    if (location?.latitude && location?.longitude) {
      return { latitude: location.latitude, longitude: location.longitude }
    }
    return null
  }, [location?.latitude, location?.longitude])

  const selectedTrackCoordinates = useMemo(() => {
    if (searchSource !== 'track') {
      return null
    }

    const normalizedQuery = searchQuery.trim().toLowerCase()
    if (!normalizedQuery) {
      return null
    }

    const homeTrack = location?.track
    const normalizedHomeTrackNickname = homeTrack?.model?.nickname
      ?.trim()
      .toLowerCase()
    const normalizedHomeTrackState = homeTrack?.model?.state
      ?.trim()
      .toLowerCase()
    const homeTrackLocation = homeTrack?.model?.location
    if (
      (normalizedHomeTrackNickname === normalizedQuery ||
        normalizedHomeTrackState === normalizedQuery) &&
      homeTrackLocation?.latitude &&
      homeTrackLocation?.longitude
    ) {
      return {
        latitude: homeTrackLocation.latitude,
        longitude: homeTrackLocation.longitude
      }
    }

    const matchedTrack = tracks.find((track) => {
      const nickname = track.model?.nickname?.trim().toLowerCase()
      const state = track.model?.state?.trim().toLowerCase()
      return nickname === normalizedQuery || state === normalizedQuery
    })

    const matchedTrackLocation = matchedTrack?.model?.location
    if (matchedTrackLocation?.latitude && matchedTrackLocation?.longitude) {
      return {
        latitude: matchedTrackLocation.latitude,
        longitude: matchedTrackLocation.longitude
      }
    }

    return null
  }, [location?.track, searchQuery, searchSource, tracks])

  const { data: tracksSortedByDistance } = useTracksSortedByDistance({
    searchQuery,
    coordinates:
      selectedMarkerCoordinates ??
      selectedTrackCoordinates ??
      (searchQuery.trim() ? searchLocation : locationCoordinates)
  })

  const tracksDistanceMap = useMemo(() => {
    const map = new Map<string, number>()
    if (!tracksSortedByDistance) {
      return map
    }
    for (const item of tracksSortedByDistance) {
      const key = item.track.config?.handle ?? item.track.model?.nickname ?? ''
      if (key) {
        map.set(key, item.distance)
      }
    }
    return map
  }, [tracksSortedByDistance])

  const handleSearchChange = useCallback(
    (query: string) => {
      setSearchSource('user')
      setSelectedMarkerCoordinates(null)
      setSearchQuery(query)
      setFilterSortBy(query.trim() ? 'distance-asc' : 'date-asc')
      onSearchChange?.(query)
    },
    [onSearchChange]
  )

  const handleMarkerClick = useCallback(
    (marker: MapMarker) => {
      // 1. Direct track handle on marker
      if (marker.trackHandle) {
        router.push(`${ROUTES.FRONTEND.TRACKS.LISTING}/${marker.trackHandle}`)
        return
      }

      // 2. Lookup handle from tracks by nickname or title
      const matchedTrack = tracks.find((track) => {
        const nickname = track.model?.nickname?.trim().toLowerCase()
        const trackTitle = track.config?.title?.trim().toLowerCase()
        const markerLabel = marker.label?.trim().toLowerCase()
        return (
          (nickname && nickname === markerLabel) ||
          (trackTitle && trackTitle === markerLabel)
        )
      })

      const trackHandle = matchedTrack?.config?.handle
      if (trackHandle) {
        router.push(`${ROUTES.FRONTEND.TRACKS.LISTING}/${trackHandle}`)
        return
      }

      // 3. Secondary fallback: filtering and scroll
      setSearchSource('marker')
      setSelectedMarkerCoordinates({
        latitude: marker.latitude,
        longitude: marker.longitude
      })

      if (marker.label) {
        setSearchQuery(marker.label)
        setFilterSortBy('distance-asc')
        onSearchChange?.(marker.label)
      }

      requestAnimationFrame(() => {
        initMainBus().send({
          name: SCROLL_TO_SECTION_MESSAGE_NAME,
          details: { id: sectionContentId }
        })
      })
    },
    [router, tracks, onSearchChange, sectionContentId]
  )

  const handleDateRangeChange = useCallback(
    (startDate: Date | null, endDate: Date | null) => {
      setFilterStartDate(startDate)
      setFilterEndDate(endDate)
    },
    []
  )

  const handleSortChange = useCallback(
    (sortBy: string) => {
      setFilterSortBy(sortBy)

      // "Soonest" should show global upcoming events without location/search bias.
      if (sortBy === 'date-asc') {
        setSearchSource('user')
        setSelectedMarkerCoordinates(null)
        setSearchQuery('')
        onSearchChange?.('')
      }
    },
    [onSearchChange]
  )

  // Filter events by date range
  const filteredEvents = useMemo(
    () => filterEventsByDateRange(trackEvents, filterStartDate, filterEndDate),
    [trackEvents, filterStartDate, filterEndDate]
  )

  // Sort events by sortBy
  const sortedEvents = useMemo(
    () => sortEvents(filteredEvents, filterSortBy, tracksDistanceMap),
    [filteredEvents, filterSortBy, tracksDistanceMap]
  )

  // Get unique track keys from filtered events so tracks with no matching/enabled events don't show pins
  const filteredEventTrackKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const event of filteredEvents) {
      const key = getEventTrackKey(event)
      if (key) {
        keys.add(key)
      }
    }
    return keys
  }, [filteredEvents])

  // Prepare map markers - only show markers for tracks that have events matching the search & date filter
  const mapMarkers: MapMarker[] = useMemo(() => {
    return markers
      .filter((marker) => {
        const key = marker.trackHandle ?? marker.label
        return Boolean(key && filteredEventTrackKeys.has(key))
      })
      .map((marker) => ({
        id: marker.id,
        latitude: marker.latitude,
        longitude: marker.longitude,
        label: marker.label,
        trackHandle: marker.trackHandle
      }))
  }, [markers, filteredEventTrackKeys])

  // Determine map center - use search location if available, otherwise default
  const mapCenter = useMemo(() => {
    if (searchLocation) {
      return {
        lat: searchLocation.latitude,
        long: searchLocation.longitude
      }
    }
    return {
      lat: DEFAULT_LAT,
      long: DEFAULT_LONG
    }
  }, [searchLocation])

  const displayLoadingMessage = loadingMessage ?? t('loading')
  const displayEmptyMessage = emptyMessage ?? t('no_events')

  return (
    <div className={clsx(styles.section__body, className)}>
      <div className={styles.section__left}>
        <div className={styles.section__controls}>
          {title}

          <div className={styles.search}>
            <SearchBar
              onSearch={handleSearchChange}
              initialValue={effectiveInitialValue}
              value={searchQuery}
            />
          </div>

          <div className={styles.filters}>
            <DateRangePicker onDateRangeChange={handleDateRangeChange} />
            <SortSelect
              value={filterSortBy}
              onSortChange={handleSortChange}
              label={t('sort.label')}
            />
          </div>

          <div className={styles.locationCta}>
            <BookingLocationCta />
          </div>
        </div>

        <div id={sectionContentId} className={styles.section__content}>
          <div className={styles.events}>
            <div className={styles.events__inner}>
              {isLoading || isGeocoding ? (
                <div className={styles.events__loading}>
                  {displayLoadingMessage}
                </div>
              ) : sortedEvents.length === 0 ? (
                <div className={styles.events__empty}>
                  {displayEmptyMessage}
                </div>
              ) : (
                sortedEvents.map((event, index) =>
                  renderEvent(event, tracks, index)
                )
              )}
            </div>
          </div>
        </div>
      </div>

      <div className={styles.section__media}>
        <CoreMap
          lat={mapCenter.lat}
          long={mapCenter.long}
          markers={mapMarkers}
          aspectRatio="1 / 1"
          zoom={searchLocation ? 12 : 3}
          onMarkerClick={handleMarkerClick}
        />
      </div>
    </div>
  )
}
