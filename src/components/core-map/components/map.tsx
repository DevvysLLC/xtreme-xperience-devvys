'use client'

import clsx from 'clsx'
import { useTranslations } from 'next-intl'
import { type FC, memo, useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_LAT, DEFAULT_LONG } from '../config'
import { projectLatLngToSvg } from '../projection'
import styles from '../style.module.scss'
import { Pin } from './pin'
import { US_MAP_SVG_INNER } from './us-map-svg-content'

export type MapMarker = {
  id: string
  latitude: number
  longitude: number
  label?: string
  trackHandle?: string
}

export type Props = {
  aspectRatio?: string
  lat?: number
  long?: number
  className?: string
  markers?: MapMarker[]
  highlightedMarkerIds?: string[]
  selectedMarkerId?: string | null
  zoom?: number
  interactive?: boolean
  onMarkerClick?: (marker: MapMarker) => void
}

// Tight bounding box around the lower 48 US states in XX-Map-Clean.svg (0..600 space)
// Natural continental US extent: x in [28.4, 570.6], y in [131.4, 469.0]
// Adding comfortable padding for pin heads on top and clean edges on left/right/bottom:
const US_BOUNDS_MIN_X = 14
const US_BOUNDS_MAX_X = 586
const US_BOUNDS_MIN_Y = 98
const US_BOUNDS_MAX_Y = 486
const US_BOUNDS_WIDTH = US_BOUNDS_MAX_X - US_BOUNDS_MIN_X // 572
const US_BOUNDS_HEIGHT = US_BOUNDS_MAX_Y - US_BOUNDS_MIN_Y // 388
const US_CENTER_X = (US_BOUNDS_MIN_X + US_BOUNDS_MAX_X) / 2 // 300
const US_CENTER_Y = (US_BOUNDS_MIN_Y + US_BOUNDS_MAX_Y) / 2 // 292

const StaticUsMapLayer = memo(function StaticUsMapLayer() {
  return <g dangerouslySetInnerHTML={{ __html: US_MAP_SVG_INNER }} />
})

/**
 * Computes a viewBox matching the container's aspect ratio that tightly fits the entire
 * lower 48 US states with zero clipping and no excessive dead vertical space.
 */
const computeFittedViewBox = (containerAspect: number) => {
  const safeAspect = containerAspect > 0 ? containerAspect : 16 / 10
  const boundsAspect = US_BOUNDS_WIDTH / US_BOUNDS_HEIGHT

  let vw = US_BOUNDS_WIDTH
  let vh = US_BOUNDS_HEIGHT

  if (safeAspect > boundsAspect) {
    vw = US_BOUNDS_HEIGHT * safeAspect
  } else {
    vh = US_BOUNDS_WIDTH / safeAspect
  }

  return {
    vx: US_CENTER_X - vw / 2,
    vy: US_CENTER_Y - vh / 2,
    vw,
    vh
  }
}

/**
 * Clean, fixed, tightly-framed vector SVG US map with clickable dynamic track pins.
 */
export const CoreMapInternal: FC<Props> = ({
  aspectRatio = '16 / 10',
  lat = DEFAULT_LAT,
  long = DEFAULT_LONG,
  markers,
  highlightedMarkerIds,
  selectedMarkerId = null,
  onMarkerClick
}) => {
  const tIcon = useTranslations('core_icon')
  const mapContainerRef = useRef<HTMLDivElement>(null)
  const [containerAspect, setContainerAspect] = useState(16 / 10)

  useEffect(() => {
    const el = mapContainerRef.current
    if (!el) {
      return
    }

    const updateAspect = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        const nextAspect = rect.width / rect.height
        setContainerAspect((prev) =>
          Math.abs(prev - nextAspect) < 0.005 ? prev : nextAspect
        )
      }
    }

    updateAspect()

    if (typeof ResizeObserver === 'undefined') {
      return
    }

    const observer = new ResizeObserver(updateAspect)
    observer.observe(el)
    return () => {
      observer.disconnect()
    }
  }, [])

  const projectedMarkers = useMemo(() => {
    if (!markers || markers.length === 0) {
      return []
    }
    return markers.map((marker) => ({
      ...marker,
      ...projectLatLngToSvg(marker.latitude, marker.longitude)
    }))
  }, [markers])

  const fallbackPoint = useMemo(
    () => projectLatLngToSvg(lat, long),
    [lat, long]
  )

  const highlightedSet = useMemo(() => {
    if (!highlightedMarkerIds) {
      return null
    }
    return new Set(highlightedMarkerIds)
  }, [highlightedMarkerIds])

  const hasFilterHighlight = Boolean(
    selectedMarkerId || highlightedSet !== null
  )

  const displayPins = useMemo(() => {
    if (projectedMarkers.length > 0) {
      return projectedMarkers
    }
    return [
      {
        id: 'single-pin',
        latitude: lat,
        longitude: long,
        label: tIcon('pin'),
        x: fallbackPoint.x,
        y: fallbackPoint.y
      }
    ]
  }, [projectedMarkers, lat, long, fallbackPoint, tIcon])

  const { vx, vy, vw, vh } = useMemo(
    () => computeFittedViewBox(containerAspect),
    [containerAspect]
  )

  return (
    <div className={styles.map}>
      <div
        ref={mapContainerRef}
        className={clsx(styles.container, styles.svgViewport)}
        style={{ aspectRatio }}
      >
        <svg
          className={styles.svgMap}
          viewBox={`${vx} ${vy} ${vw} ${vh}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="Xtreme Xperience US track locations map"
        >
          <StaticUsMapLayer />
        </svg>

        <div className={styles.pinsLayer}>
          {displayPins.map((pin) => {
            const leftPct = ((pin.x - vx) / vw) * 100
            const topPct = ((pin.y - vy) / vh) * 100
            const isClickable = Boolean(
              onMarkerClick && projectedMarkers.length > 0
            )
            const isSelected = Boolean(
              selectedMarkerId && pin.id === selectedMarkerId
            )
            const isHighlighted =
              isSelected || Boolean(highlightedSet && highlightedSet.has(pin.id))
            const isDimmed = hasFilterHighlight && !isHighlighted
            const label = (pin.label ?? tIcon('pin')).trim()
            const alignLeft = leftPct < 24
            const alignRight = leftPct > 76
            const placeBelow = topPct < 18

            return (
              <button
                key={pin.id}
                type="button"
                className={clsx(
                  styles.pinButton,
                  isClickable && styles['pinButton--clickable'],
                  isHighlighted && styles['pinButton--highlighted'],
                  isSelected && styles['pinButton--selected'],
                  isDimmed && styles['pinButton--dimmed']
                )}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`
                }}
                aria-label={label}
                aria-pressed={isClickable ? isSelected : undefined}
                title={label}
                onClick={() => {
                  if (isClickable) {
                    onMarkerClick?.(pin)
                  }
                }}
              >
                <Pin ariaLabel={label} className={styles.pinIcon} />
                {pin.label && projectedMarkers.length > 0 && (
                  <span
                    className={clsx(
                      styles.pinTooltip,
                      alignLeft && styles['pinTooltip--alignLeft'],
                      alignRight && styles['pinTooltip--alignRight'],
                      placeBelow && styles['pinTooltip--below']
                    )}
                    aria-hidden="true"
                  >
                    {label}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
