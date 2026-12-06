import { LOUISIANA_OUTLINE_PATH } from './louisiana-path'

// The same camera as louisiana-relief.wgsl, in plain math. The SVG fallback
// and the pin labels use it, so they land where the shader draws.

type Vec3 = [number, number, number]

const CAMERA: Vec3 = [0.7, 7.6, 4.2]
const LOOK_AT: Vec3 = [0, -0.02, -0.03]
const ZOOM = 1.26
const PITCH = -0.03
export const EXTRUSION = 0.12

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const normalize = (a: Vec3): Vec3 => {
  const length = Math.hypot(a[0], a[1], a[2])
  return [a[0] / length, a[1] / length, a[2] / length]
}

const FORWARD = normalize(sub(LOOK_AT, CAMERA))
const RIGHT = normalize(cross(FORWARD, [0, 1, 0]))
const UP = cross(RIGHT, FORWARD)

// The viewBox both layers share: x runs -120 to 120, y runs -100 to 100.
export const VIEW = { width: 240, height: 200 } as const

export type Point = { x: number; y: number }

// A point on the map (x east, y north, in shader units) at a height, to
// viewBox coordinates.
export function project(mapX: number, mapY: number, height: number): Point {
  const cos = Math.cos(-PITCH)
  const sin = Math.sin(-PITCH)
  const local: Vec3 = [mapX, height, -mapY]
  const world: Vec3 = [
    local[0],
    cos * local[1] - sin * local[2],
    sin * local[1] + cos * local[2],
  ]
  const fromCamera = sub(world, CAMERA)
  return {
    x: (dot(fromCamera, RIGHT) / ZOOM) * 100,
    y: (-dot(fromCamera, UP) / ZOOM) * 100,
  }
}

// The outline path is drawn in a 260 by 240 box. The shader centers it and
// divides by 100.
const OUTLINE: Array<[number, number]> = [
  ...LOUISIANA_OUTLINE_PATH.matchAll(/(-?[\d.]+) (-?[\d.]+)/g),
].map((match) => [
  (Number(match[1]) - 130) / 100,
  (120 - Number(match[2])) / 100,
])

const round = (value: number) => Math.round(value * 10) / 10
const at = (point: Point) => `${round(point.x)} ${round(point.y)}`

function ring(height: number) {
  return OUTLINE.map(([x, y]) => project(x, y, height))
}

const TOP = ring(EXTRUSION)
const BOTTOM = ring(-EXTRUSION)

export const TOP_PATH = `M${TOP.map(at).join('L')}Z`
export const BOTTOM_PATH = `M${BOTTOM.map(at).join('L')}Z`

// One quad per outline edge, with how much of it faces the light (0 to 1).
// The top face is drawn after these and hides the walls that face away.
export const WALLS = TOP.map((start, index) => {
  const next = (index + 1) % TOP.length
  const [x0, y0] = OUTLINE[index]
  const [x1, y1] = OUTLINE[next]
  const length = Math.hypot(x1 - x0, y1 - y0) || 1
  // The outward normal of a counterclockwise outline edge.
  const normal = [(y1 - y0) / length, -(x1 - x0) / length]
  const lit = Math.max(0, normal[0] * 0.55 - normal[1] * 0.83)
  return {
    d: `M${at(start)}L${at(TOP[next])}L${at(BOTTOM[next])}L${at(BOTTOM[index])}Z`,
    lit,
  }
})

// The three parishes with their own feeds, where the shader puts their pins.
export const PINS = {
  'lafayette-parish': project(-0.2796, -0.3807 + 0.024, EXTRUSION),
  'rapides-parish': project(-0.4731, 0.1963 + 0.024, EXTRUSION),
  'east-baton-rouge-parish': project(0.1205, -0.26 + 0.024, EXTRUSION),
} as const
