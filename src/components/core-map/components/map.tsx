'use client'

import clsx from 'clsx'
import { useTranslations } from 'next-intl'
import {
  type FC,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { DEFAULT_LAT, DEFAULT_LONG } from '../config'
import { type MapPoint, projectLatLngToSvg } from '../projection'
import styles from '../style.module.scss'
import { Pin } from './pin'
import { US_MAP_SVG_INNER, US_MAP_VIEWBOX_SIZE } from './us-map-svg-content'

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
  zoom?: number
  interactive?: boolean
  onMarkerClick?: (marker: MapMarker) => void
}

type Camera = {
  cx: number
  cy: number
  zoom: number
}

const MIN_ZOOM = 1
const MAX_ZOOM = 5
const ZOOM_STEP = 1.45
const SINGLE_MARKER_ZOOM = 2.6
const MAX_FIT_BOUNDS_ZOOM = 3.2
const ANIMATION_DURATION_MS = 280
const DRAG_CLICK_THRESHOLD_PX = 5
const MAP_CENTER = US_MAP_VIEWBOX_SIZE / 2

const DEFAULT_CAMERA: Camera = {
  cx: MAP_CENTER,
  cy: MAP_CENTER,
  zoom: MIN_ZOOM
}

const StaticUsMapLayer = memo(function StaticUsMapLayer() {
  return <g dangerouslySetInnerHTML={{ __html: US_MAP_SVG_INNER }} />
})

const getViewSize = (zoom: number, aspect: number) => {
  const vw = US_MAP_VIEWBOX_SIZE / zoom
  const vh = vw / (aspect || 1)
  return { vw, vh }
}

const clampCamera = (camera: Camera, aspect: number): Camera => {
  const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, camera.zoom))
  const { vw, vh } = getViewSize(zoom, aspect)

  const minCx = Math.min(MAP_CENTER, vw / 2)
  const maxCx = Math.max(MAP_CENTER, US_MAP_VIEWBOX_SIZE - vw / 2)
  const minCy = Math.min(MAP_CENTER, vh / 2)
  const maxCy = Math.max(MAP_CENTER, US_MAP_VIEWBOX_SIZE - vh / 2)

  return {
    cx: Math.max(minCx, Math.min(maxCx, camera.cx)),
    cy: Math.max(minCy, Math.min(maxCy, camera.cy)),
    zoom
  }
}

const computeTargetCamera = (
  projectedMarkers: Array<MapMarker & MapPoint>,
  fallbackPoint: MapPoint,
  requestedZoom: number,
  aspect: number
): Camera => {
  if (projectedMarkers.length > 1) {
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity

    for (const m of projectedMarkers) {
      if (m.x < minX) {
        minX = m.x
      }
      if (m.x > maxX) {
        maxX = m.x
      }
      if (m.y < minY) {
        minY = m.y
      }
      if (m.y > maxY) {
        maxY = m.y
      }
    }

    const spanX = Math.max(maxX - minX, 40)
    const spanY = Math.max(maxY - minY, 40)
    // Add generous padding around the pins so markers and labels have breathing room
    const paddedW = spanX * 1.38 + 48
    const paddedH = spanY * 1.38 + 48

    const zoomX = US_MAP_VIEWBOX_SIZE / paddedW
    const zoomY = US_MAP_VIEWBOX_SIZE / (paddedH * (aspect || 1))
    const fitZoom = Math.min(zoomX, zoomY, MAX_FIT_BOUNDS_ZOOM)

    if (fitZoom <= 1.12) {
      return clampCamera(DEFAULT_CAMERA, aspect)
    }

    return clampCamera(
      {
        cx: (minX + maxX) / 2,
        cy: (minY + maxY) / 2,
        zoom: fitZoom
      },
      aspect
    )
  }

  if (projectedMarkers.length === 1 && projectedMarkers[0]) {
    return clampCamera(
      {
        cx: projectedMarkers[0].x,
        cy: projectedMarkers[0].y,
        zoom: SINGLE_MARKER_ZOOM
      },
      aspect
    )
  }

  const singleZoom =
    requestedZoom >= 6
      ? SINGLE_MARKER_ZOOM
      : Math.max(MIN_ZOOM, Math.min(MAX_FIT_BOUNDS_ZOOM, requestedZoom / 3))

  return clampCamera(
    {
      cx: fallbackPoint.x,
      cy: fallbackPoint.y,
      zoom: singleZoom
    },
    aspect
  )
}

/**
 * Interactive vector SVG US map replacing Mapbox GL JS.
 * Supports smooth zoom-in/out, drag-to-pan, pinch-to-zoom, and clickable dynamic track pins.
 */
export const CoreMapInternal: FC<Props> = ({
  aspectRatio = '16/9',
  lat = DEFAULT_LAT,
  long = DEFAULT_LONG,
  markers,
  zoom = 4,
  interactive = true,
  onMarkerClick
}) => {
  const tIcon = useTranslations('core_icon')
  const mapContainerRef = useRef<HTMLDivElement>(null)
  const [containerSize, setContainerSize] = useState({ width: 600, height: 600 })
  const aspect =
    containerSize.width > 0 && containerSize.height > 0
      ? containerSize.width / containerSize.height
      : 1
  const aspectRef = useRef(aspect)
  aspectRef.current = aspect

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

  const markersKey = useMemo(() => {
    if (!markers || markers.length === 0) {
      return ''
    }
    return markers.map((m) => `${m.id}:${m.latitude}:${m.longitude}`).join('|')
  }, [markers])

  const [camera, setCamera] = useState<Camera>(() =>
    computeTargetCamera(projectedMarkers, fallbackPoint, zoom, 1)
  )
  const cameraRef = useRef<Camera>(camera)
  cameraRef.current = camera

  const [isDragging, setIsDragging] = useState(false)
  const animFrameRef = useRef<number | null>(null)
  const hasInitializedRef = useRef(false)
  const didDragRef = useRef(false)
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(
    new Map()
  )
  const dragStateRef = useRef<{
    startX: number
    startY: number
    startCx: number
    startCy: number
  } | null>(null)
  const pinchStateRef = useRef<{
    initialDistance: number
    initialCamera: Camera
    midClientX: number
    midClientY: number
  } | null>(null)

  const cancelAnimation = useCallback(() => {
    if (animFrameRef.current !== null) {
      cancelAnimationFrame(animFrameRef.current)
      animFrameRef.current = null
    }
  }, [])

  const animateToCamera = useCallback(
    (target: Camera, immediate = false) => {
      cancelAnimation()
      const clampedTarget = clampCamera(target, aspectRef.current)

      if (immediate) {
        cameraRef.current = clampedTarget
        setCamera(clampedTarget)
        return
      }

      const start = cameraRef.current
      const startTime = performance.now()

      const step = (now: number) => {
        const elapsed = now - startTime
        const t = Math.min(1, elapsed / ANIMATION_DURATION_MS)
        const eased = 1 - (1 - t) ** 3

        const next: Camera = {
          cx: start.cx + (clampedTarget.cx - start.cx) * eased,
          cy: start.cy + (clampedTarget.cy - start.cy) * eased,
          zoom: start.zoom + (clampedTarget.zoom - start.zoom) * eased
        }
        cameraRef.current = next
        setCamera(next)

        if (t < 1) {
          animFrameRef.current = requestAnimationFrame(step)
        } else {
          animFrameRef.current = null
        }
      }

      animFrameRef.current = requestAnimationFrame(step)
    },
    [cancelAnimation]
  )

  useEffect(() => {
    return () => {
      cancelAnimation()
    }
  }, [cancelAnimation])

  // Track rendered container dimensions so SVG viewBox matches container aspect ratio 1:1
  useEffect(() => {
    const el = mapContainerRef.current
    if (!el) {
      return
    }

    const updateSize = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setContainerSize((prev) =>
          Math.abs(prev.width - rect.width) < 1 &&
          Math.abs(prev.height - rect.height) < 1
            ? prev
            : { width: rect.width, height: rect.height }
        )
      }
    }

    updateSize()

    if (typeof ResizeObserver === 'undefined') {
      return
    }

    const observer = new ResizeObserver(updateSize)
    observer.observe(el)
    return () => {
      observer.disconnect()
    }
  }, [])

  // Fit bounds or focus marker whenever markers or coordinates change
  useEffect(() => {
    const target = computeTargetCamera(
      projectedMarkers,
      fallbackPoint,
      zoom,
      aspectRef.current
    )
    animateToCamera(target, !hasInitializedRef.current)
    hasInitializedRef.current = true
  }, [markersKey, lat, long, zoom, projectedMarkers, fallbackPoint, animateToCamera])

  // Keep camera clamped if container aspect ratio changes (e.g. window resize)
  useEffect(() => {
    setCamera((prev) => clampCamera(prev, aspect))
  }, [aspect])

  // Convert client pointer coordinates to SVG coordinates under a given camera
  const clientToSvg = useCallback((clientX: number, clientY: number, cam: Camera) => {
    const el = mapContainerRef.current
    if (!el) {
      return { x: cam.cx, y: cam.cy }
    }
    const rect = el.getBoundingClientRect()
    const nx = rect.width > 0 ? (clientX - rect.left) / rect.width : 0.5
    const ny = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5
    const { vw, vh } = getViewSize(cam.zoom, aspectRef.current)
    return {
      x: cam.cx - vw / 2 + nx * vw,
      y: cam.cy - vh / 2 + ny * vh
    }
  }, [])

  const zoomAtPoint = useCallback(
    (nextZoom: number, clientX?: number, clientY?: number, animate = false) => {
      const current = cameraRef.current
      const clampedZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom))
      if (Math.abs(clampedZoom - current.zoom) < 0.001) {
        return false
      }

      if (clientX == null || clientY == null || !mapContainerRef.current) {
        animateToCamera({ ...current, zoom: clampedZoom }, !animate)
        return true
      }

      const rect = mapContainerRef.current.getBoundingClientRect()
      const nx = rect.width > 0 ? (clientX - rect.left) / rect.width : 0.5
      const ny = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5
      const anchor = clientToSvg(clientX, clientY, current)
      const { vw: nextVw, vh: nextVh } = getViewSize(
        clampedZoom,
        aspectRef.current
      )

      const nextCam = clampCamera(
        {
          cx: anchor.x - (nx - 0.5) * nextVw,
          cy: anchor.y - (ny - 0.5) * nextVh,
          zoom: clampedZoom
        },
        aspectRef.current
      )

      animateToCamera(nextCam, !animate)
      return true
    },
    [animateToCamera, clientToSvg]
  )

  // Wheel / trackpad zoom listener (non-passive so we can prevent page scroll while zooming)
  useEffect(() => {
    if (!interactive) {
      return
    }
    const el = mapContainerRef.current
    if (!el) {
      return
    }

    const handleWheel = (e: WheelEvent) => {
      const current = cameraRef.current
      const factor = e.ctrlKey
        ? Math.exp(-e.deltaY * 0.01)
        : e.deltaY < 0
          ? 1.18
          : 1 / 1.18
      const nextZoom = Math.max(
        MIN_ZOOM,
        Math.min(MAX_ZOOM, current.zoom * factor)
      )

      if (Math.abs(nextZoom - current.zoom) > 0.001) {
        e.preventDefault()
        zoomAtPoint(nextZoom, e.clientX, e.clientY, false)
      }
    }

    el.addEventListener('wheel', handleWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', handleWheel)
    }
  }, [interactive, zoomAtPoint])

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!interactive) {
        return
      }
      // Don't hijack clicks on zoom buttons or pins
      if (e.target instanceof Element && e.target.closest('button')) {
        return
      }

      cancelAnimation()
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

      if (activePointersRef.current.size === 2) {
        e.currentTarget.setPointerCapture(e.pointerId)
        const pts = Array.from(activePointersRef.current.values())
        if (pts[0] && pts[1]) {
          const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
          pinchStateRef.current = {
            initialDistance: Math.max(dist, 1),
            initialCamera: cameraRef.current,
            midClientX: (pts[0].x + pts[1].x) / 2,
            midClientY: (pts[0].y + pts[1].y) / 2
          }
          dragStateRef.current = null
          setIsDragging(true)
        }
        return
      }

      // On touch devices at 1x zoom, let 1-finger drag scroll the page naturally
      if (e.pointerType === 'touch' && cameraRef.current.zoom <= MIN_ZOOM + 0.01) {
        return
      }

      e.currentTarget.setPointerCapture(e.pointerId)
      didDragRef.current = false
      dragStateRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        startCx: cameraRef.current.cx,
        startCy: cameraRef.current.cy
      }
      setIsDragging(true)
    },
    [interactive, cancelAnimation]
  )

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!interactive || !activePointersRef.current.has(e.pointerId)) {
        return
      }
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

      // 2-finger pinch zoom
      if (activePointersRef.current.size === 2 && pinchStateRef.current) {
        const pts = Array.from(activePointersRef.current.values())
        if (pts[0] && pts[1]) {
          const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
          const scale = dist / pinchStateRef.current.initialDistance
          const init = pinchStateRef.current.initialCamera
          const nextZoom = Math.max(
            MIN_ZOOM,
            Math.min(MAX_ZOOM, init.zoom * scale)
          )
          const el = mapContainerRef.current
          if (el) {
            const rect = el.getBoundingClientRect()
            const midX = (pts[0].x + pts[1].x) / 2
            const midY = (pts[0].y + pts[1].y) / 2
            const nx = rect.width > 0 ? (midX - rect.left) / rect.width : 0.5
            const ny = rect.height > 0 ? (midY - rect.top) / rect.height : 0.5
            const anchor = clientToSvg(
              pinchStateRef.current.midClientX,
              pinchStateRef.current.midClientY,
              init
            )
            const { vw: nextVw, vh: nextVh } = getViewSize(
              nextZoom,
              aspectRef.current
            )
            const nextCam = clampCamera(
              {
                cx: anchor.x - (nx - 0.5) * nextVw,
                cy: anchor.y - (ny - 0.5) * nextVh,
                zoom: nextZoom
              },
              aspectRef.current
            )
            cameraRef.current = nextCam
            setCamera(nextCam)
          }
        }
        return
      }

      if (!dragStateRef.current || !mapContainerRef.current) {
        return
      }

      const dxPx = e.clientX - dragStateRef.current.startX
      const dyPx = e.clientY - dragStateRef.current.startY

      if (Math.hypot(dxPx, dyPx) > DRAG_CLICK_THRESHOLD_PX) {
        didDragRef.current = true
      }

      const rect = mapContainerRef.current.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) {
        return
      }

      const { vw, vh } = getViewSize(cameraRef.current.zoom, aspectRef.current)
      const dxSvg = (dxPx / rect.width) * vw
      const dySvg = (dyPx / rect.height) * vh

      const nextCam = clampCamera(
        {
          cx: dragStateRef.current.startCx - dxSvg,
          cy: dragStateRef.current.startCy - dySvg,
          zoom: cameraRef.current.zoom
        },
        aspectRef.current
      )
      cameraRef.current = nextCam
      setCamera(nextCam)
    },
    [interactive, clientToSvg]
  )

  const handlePointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      activePointersRef.current.delete(e.pointerId)
      if (activePointersRef.current.size < 2) {
        pinchStateRef.current = null
      }
      if (activePointersRef.current.size === 0) {
        dragStateRef.current = null
        setIsDragging(false)
      }
    },
    []
  )

  const handleDoubleClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (
        !interactive ||
        (e.target instanceof Element && e.target.closest('button'))
      ) {
        return
      }
      zoomAtPoint(cameraRef.current.zoom * ZOOM_STEP, e.clientX, e.clientY, true)
    },
    [interactive, zoomAtPoint]
  )

  const handleZoomIn = useCallback(() => {
    zoomAtPoint(cameraRef.current.zoom * ZOOM_STEP, undefined, undefined, true)
  }, [zoomAtPoint])

  const handleZoomOut = useCallback(() => {
    zoomAtPoint(cameraRef.current.zoom / ZOOM_STEP, undefined, undefined, true)
  }, [zoomAtPoint])

  const handleReset = useCallback(() => {
    animateToCamera(DEFAULT_CAMERA, false)
  }, [animateToCamera])

  const { vw, vh } = getViewSize(camera.zoom, aspect)
  const vx = camera.cx - vw / 2
  const vy = camera.cy - vh / 2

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

  const isZoomed = camera.zoom > MIN_ZOOM + 0.02

  return (
    <div className={styles.map}>
      <div
        ref={mapContainerRef}
        className={clsx(
          styles.container,
          styles.svgViewport,
          interactive && styles['svgViewport--interactive'],
          interactive && isZoomed && styles['svgViewport--pannable'],
          isDragging && styles['svgViewport--dragging']
        )}
        style={{ aspectRatio }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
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
            const isOutOfBounds =
              leftPct < -10 || leftPct > 110 || topPct < -10 || topPct > 110
            if (isOutOfBounds) {
              return null
            }

            const isClickable = Boolean(
              onMarkerClick && projectedMarkers.length > 0
            )
            const label = pin.label ?? tIcon('pin')

            return (
              <button
                key={pin.id}
                type="button"
                className={clsx(
                  styles.pinButton,
                  isClickable && styles['pinButton--clickable']
                )}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`
                }}
                aria-label={label}
                title={label}
                onClick={(e) => {
                  e.stopPropagation()
                  if (didDragRef.current) {
                    return
                  }
                  if (isClickable) {
                    onMarkerClick?.(pin)
                  }
                }}
              >
                <Pin ariaLabel={label} className={styles.pinIcon} />
                {pin.label && projectedMarkers.length > 0 && (
                  <span className={styles.pinTooltip} aria-hidden="true">
                    {pin.label}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        {interactive && (
          <div className={styles.controls} aria-label="Map zoom controls">
            <button
              type="button"
              className={styles.controlButton}
              onClick={handleZoomIn}
              disabled={camera.zoom >= MAX_ZOOM - 0.01}
              aria-label="Zoom in"
              title="Zoom in"
            >
              +
            </button>
            <button
              type="button"
              className={styles.controlButton}
              onClick={handleZoomOut}
              disabled={camera.zoom <= MIN_ZOOM + 0.01}
              aria-label="Zoom out"
              title="Zoom out"
            >
              −
            </button>
            {isZoomed && (
              <button
                type="button"
                className={styles.controlButton}
                onClick={handleReset}
                aria-label="Reset map view"
                title="Reset map view"
              >
                ↺
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
