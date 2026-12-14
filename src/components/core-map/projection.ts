import { US_MAP_VIEWBOX_SIZE } from './components/us-map-svg-content'

const DEG_TO_RAD = Math.PI / 180

// Standard US Albers Equal-Area Conic parameters (calibrated against state border vertices
// in XX-City-Map.svg; RMS error ~1.15px across 1000x1000 map space).
const PHI_1 = 29.5 * DEG_TO_RAD
const PHI_2 = 45.5 * DEG_TO_RAD
const LON_0 = -96
const ALBERS_N = 0.5 * (Math.sin(PHI_1) + Math.sin(PHI_2))
const ALBERS_C = Math.cos(PHI_1) ** 2 + 2 * ALBERS_N * Math.sin(PHI_1)

// Affine fit from raw Albers coordinates to the SVG's inner 1000x1000 coordinate system
const AFFINE_X: readonly [number, number, number] = [1268.831, 79.653, 418.177]
const AFFINE_Y: readonly [number, number, number] = [
  -89.546,
  1258.731,
  -1115.166
]

// Matches the root <g transform="translate(0 .2997) scale(.5994006)"> in XX-City-Map.svg
const SVG_INNER_SCALE = 0.5994006
const SVG_INNER_OFFSET_Y = 0.2997

export type MapPoint = {
  x: number
  y: number
}

/**
 * Projects a WGS84 latitude/longitude coordinate to the SVG viewBox coordinate space (0..600).
 */
export const projectLatLngToSvg = (lat: number, lng: number): MapPoint => {
  const sinLat = Math.sin(lat * DEG_TO_RAD)
  const rho = Math.sqrt(Math.max(0, ALBERS_C - 2 * ALBERS_N * sinLat)) / ALBERS_N
  const theta = ALBERS_N * (lng - LON_0) * DEG_TO_RAD

  const px = rho * Math.sin(theta)
  const py = rho * Math.cos(theta)

  const x1000 = AFFINE_X[0] * px + AFFINE_X[1] * py + AFFINE_X[2]
  const y1000 = AFFINE_Y[0] * px + AFFINE_Y[1] * py + AFFINE_Y[2]

  const x = x1000 * SVG_INNER_SCALE
  const y = SVG_INNER_OFFSET_Y + y1000 * SVG_INNER_SCALE

  return {
    x: Math.max(0, Math.min(US_MAP_VIEWBOX_SIZE, x)),
    y: Math.max(0, Math.min(US_MAP_VIEWBOX_SIZE, y))
  }
}
