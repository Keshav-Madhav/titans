// The Spoon (the user, 2026-11-23: "more random trinkets thrown around, like the flute, ring, hourglass"):
// on the Green, a giant's silver spoon, dropped and left — gone dark with tarnish, lying as a spoon lies on a
// table: its bowl on the turf, the rain of years standing in it; its handle running 41 m down to the grass, a
// ramp you can walk up to the rim. At the water's edge in the bowl, a drop of honey gone to amber.
//
// Its own model (an egg-shaped bowl, a long handle widening to its end, a bead along its edges), drawn by
// rocks.addBuilt in the metal layer tinted to tarnished silver; one signed field for standing, climbing and
// the grapple. The water a plain disc in the bowl.

import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { Shape } from './rock-fields'

/** The bowl: half-length toward the tip (−x) and toward the neck (+x), half-width, inner depth, the metal's
 *  thickness, and how far its bottom is sunk into the turf. */
// (×1.3 on the first cut: 60 m long with a 3 m rim, from across the meadow it was a thin line on the grass —
// size against the neighbours. Not ×1.5: 90 m of the Green is never near enough to a plane to lie on.)
const S = 1.3
const A_TIP = 11 * S
const A_NECK = 9 * S
const B = 7.6 * S
const D = 3.0 * S
const T = 0.45 * S
const SINK = 0.5 * S
/** The rim's height above the turf. */
export const SPOON_RIM = D + T - SINK
/** The handle: from just inside the neck, its length along the ground. */
// (Begun a little inside the lip and dipping into it: started at the rim's edge, its square end stood on the
// lip like a block — first looks.)
const H0 = A_NECK - 0.7 * S
const HL = 41 * S
/** The water's surface, below the rim. */
/** The whole spoon is centred on its local origin (the collision box is symmetric): bowl centre at −OX. */
const OX = (H0 + HL - A_TIP) / 2

const halfLen = (x: number) => (x < 0 ? A_TIP : A_NECK)
/** The bowl's inner surface at plan (x, z) about the bowl's centre (s² ≤ 1 inside). */
const s2 = (x: number, z: number) => (x / halfLen(x)) ** 2 + (z / B) ** 2
const inner = (x: number, z: number) => SPOON_RIM - D * (1 - Math.min(1, s2(x, z)))
/** The handle's centre line (height of the bar's middle) and width at t (0 the neck … 1 the end). */
// (Its first metre, over the bowl's inner wall, dips down the wall into the metal: level there, its end stood
// 0.66 m proud of the wall, a little pale block on the far rim seen from across the water — dusk look.)
const HANDLE_DIP = 0.017
const handleY = (t: number) => 0.27 * S + (SPOON_RIM - 0.62 * S) * Math.pow(1 - t, 1.5) - (t < HANDLE_DIP ? 0.75 * S * Math.pow((HANDLE_DIP - t) / HANDLE_DIP, 1.2) : 0)
// (A neck from the bowl, narrow, then widening to the end: begun at full width a metre inside the bowl, its
// square end stood in the water like a block — first look.)
// (Its start rounded in plan as its end is: cut square, it read as a bar laid on the lip.)
const handleW = (t: number) => S * (1.05 + 0.5 * Math.min(1, t / 0.12) + 1.9 * t * t) * (t > 0.93 ? Math.sqrt(Math.max(0.05, 1 - ((t - 0.93) / 0.07) ** 2)) : t < 0.025 ? Math.sqrt(Math.max(0.05, 1 - ((0.025 - t) / 0.025) ** 2)) : 1)
const HANDLE_T = 0.5 * S

/** The geometry (local; turf at y 0), tilted with the ground it lies on (`tilt`: a rotation about its centre). */
export function spoonGeometry(tilt: THREE.Matrix4): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  // The bowl: inner and outer surfaces on a polar grid (s 0 … 1, the angle round), and the rolled lip.
  const NS = 28
  const NA = 96
  const pos: number[] = []
  const idx: number[] = []
  const at = (s: number, a: number, off: number, out: boolean): [number, number, number] => {
    const ca = Math.cos(a)
    const sa = Math.sin(a)
    const A = ca < 0 ? A_TIP : A_NECK
    const k = s + off
    const x = A * k * ca
    const z = B * k * sa
    const y = SPOON_RIM - D * (1 - Math.min(1, s * s)) - (out ? T : 0)
    return [x, y, z]
  }
  const grid = (out: boolean) => {
    const base = pos.length / 3
    for (let i = 0; i <= NS; i++) for (let j = 0; j < NA; j++) pos.push(...at(i / NS, (j / NA) * Math.PI * 2, 0, out))
    for (let i = 0; i < NS; i++)
      for (let j = 0; j < NA; j++) {
        const a = base + i * NA + j
        const b = base + i * NA + ((j + 1) % NA)
        const c = a + NA
        const d = b + NA
        // (Each surface facing out of the metal: the inside up, the outside down.)
        if (out) idx.push(a, b, c, b, d, c)
        else idx.push(a, c, b, b, c, d)
      }
    return base
  }
  const inB = grid(false)
  const outB = grid(true)
  // The lip: a rounded bead joining the inner rim to the outer, standing a hand proud.
  const lipB = pos.length / 3
  const LIP = 6
  for (let r = 0; r <= LIP; r++) {
    const u = r / LIP
    const ang = Math.PI * u
    for (let j = 0; j < NA; j++) {
      const a = (j / NA) * Math.PI * 2
      const p = at(1, a, 0.02 * Math.sin(ang) + 0.012, false)
      pos.push(p[0], p[1] + 0.16 * S * Math.sin(ang) - T * u, p[2])
    }
  }
  for (let r = 0; r < LIP; r++)
    for (let j = 0; j < NA; j++) {
      const a = lipB + r * NA + j
      const b = lipB + r * NA + ((j + 1) % NA)
      idx.push(a, a + NA, b, b, a + NA, b + NA)
    }
  void inB
  const bowl = new THREE.BufferGeometry()
  bowl.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  // (Which of it is the bowl's inner surface — spoonMesh's reflections.)
  const innerFlag = new Float32Array(pos.length / 3)
  innerFlag.fill(1, 0, outB)
  bowl.setAttribute('aInner', new THREE.BufferAttribute(innerFlag, 1))
  bowl.setIndex(idx)
  // (Indexed, its normals averaged: made non-indexed, every facet shaded flat — stripes down the inner wall —
  // and five times the vertices.)
  parts.push(bowl)
  // The handle: a bar bent along its centre line, widening to a rounded end; a domed top with a raised bead
  // along each edge (relief in real metres — 1-2 % of its width does not show).
  const handle = new THREE.BoxGeometry(HL, HANDLE_T, 1, 90, 1, 8)
  const hp = handle.getAttribute('position') as THREE.BufferAttribute
  for (let i = 0; i < hp.count; i++) {
    // (Its first 4 % in 12 of the 90 steps: the dip and the rounded start in two 0.6 m steps were a notch.)
    const k = ((hp.getX(i) + HL / 2) / HL) * 90
    const t = k < 12 ? (0.04 * k) / 12 : 0.04 + (0.96 * (k - 12)) / 78
    const w = handleW(t)
    const zr = hp.getZ(i) * 2 // −1 … 1 across
    let y = hp.getY(i) + handleY(t)
    if (hp.getY(i) > 0) {
      // the domed top, and the bead a little in from each edge
      y += S * (0.07 * (1 - zr * zr) + 0.09 * Math.exp(-(((Math.abs(zr) - 0.8) / 0.09) ** 2)))
    }
    hp.setXYZ(i, H0 + t * HL, y, zr * (w / 2))
  }
  handle.setAttribute('aInner', new THREE.BufferAttribute(new Float32Array(hp.count), 1))
  parts.push(handle)
  const geo = mergeGeometries(parts.map((g) => (g.getAttribute('uv') && g.deleteAttribute('uv'), g.getAttribute('normal') && g.deleteAttribute('normal'), g)))!
  geo.translate(-OX, 0, 0)
  geo.applyMatrix4(tilt)
  geo.computeVertexNormals()
  return geo
}

/**
 * The spoon as drawn: silver gone dark with tarnish — its own vertex colours (blacker on its undersides, low in
 * the bowl and in broad patches; brighter where hands and weather wore it), a dull metal finish (the rock
 * material made it stone: chalk-white or mossy green, first looks).
 */
export function spoonMesh(tilt: THREE.Matrix4): THREE.Mesh {
  const g = spoonGeometry(tilt)
  const p = g.getAttribute('position') as THREE.BufferAttribute
  const n = g.getAttribute('normal') as THREE.BufferAttribute
  const col = new Float32Array(p.count * 3)
  const inv = tilt.clone().invert()
  const q = new THREE.Vector3()
  for (let i = 0; i < p.count; i++) {
    q.set(p.getX(i), p.getY(i), p.getZ(i)).applyMatrix4(inv)
    const x = q.x
    const y = q.y
    const z = q.z
    // broad patches of tarnish (two slow waves), blacker facing down and low in the bowl
    const patch = 0.5 + 0.25 * Math.sin(x * 0.31 + Math.sin(z * 0.23) * 2.1) + 0.25 * Math.sin(z * 0.37 + x * 0.11 + 1.7)
    const down = Math.max(0, -n.getY(i))
    const low = 1 - Math.min(1, Math.max(0, y / SPOON_RIM))
    // (Its underside not much darker: half again, it was a black band under the rim seen from the meadow.)
    const t = Math.min(1, 0.25 + 0.45 * patch + 0.22 * down + 0.25 * low)
    const k = 0.9 - 0.55 * t
    col[i * 3] = 0.78 * k + 0.03 * t
    col[i * 3 + 1] = 0.8 * k + 0.02 * t
    col[i * 3 + 2] = 0.83 * k
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3))
  // (The sky in it stronger: lit mostly by what it reflects, its shaded inner wall came out near black.)
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.7, roughness: 0.42, envMapIntensity: 1.45 })
  // (Inside the bowl, what a reflection going down would meet is more bowl, and the sky in it — not the
  // ground the sky map holds below its horizon: from the rim the near inner wall was a black band, by day and
  // in a storm. There it reflects up instead; the outside still sees the turf.)
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aInner;\nvarying float vInner;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInner = aInner;')
    const line = 'reflectVec = transformDirectionByInverseViewMatrix( reflectVec, viewMatrix );'
    if (!THREE.ShaderChunk.envmap_physical_pars_fragment.includes(line)) console.warn('spoon: the sky-map lookup changed; its bowl will reflect the ground')
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <envmap_physical_pars_fragment>',
      'varying float vInner;\n' + THREE.ShaderChunk.envmap_physical_pars_fragment.replace(line, line + '\nreflectVec.y = mix( reflectVec.y, abs( reflectVec.y ), vInner );'),
    )
  }
  mat.customProgramCacheKey = () => 'spoon-metal'
  const m = new THREE.Mesh(g, mat)
  m.castShadow = true
  m.receiveShadow = true
  m.name = 'spoon'
  return m
}

/** A point of the bowl's inner surface (plan radius s, angle a about the bowl's centre), tilted (local). */
const innerAt = (s: number, a: number, tilt: THREE.Matrix4, out = new THREE.Vector3()): THREE.Vector3 => {
  const A = Math.cos(a) < 0 ? A_TIP : A_NECK
  return out.set(A * s * Math.cos(a) - OX, SPOON_RIM - D * (1 - s * s), B * s * Math.sin(a)).applyMatrix4(tilt)
}

/** The water's level (local y): the rain stands until it would spill over the lowest point of the tilted rim. */
export function spoonWaterLevel(tilt: THREE.Matrix4): number {
  let lo = Infinity
  const p = new THREE.Vector3()
  for (let j = 0; j < 96; j++) lo = Math.min(lo, innerAt(1, (j / 96) * Math.PI * 2, tilt, p).y)
  return lo - 0.75 * S
}

/** Where the bowl's inner surface meets the level `y` along angle a (its plan radius s). */
function waterline(a: number, y: number, tilt: THREE.Matrix4): number {
  const p = new THREE.Vector3()
  let lo = 0
  let hi = 1
  for (let k = 0; k < 30; k++) {
    const m = (lo + hi) / 2
    if (innerAt(m, a, tilt, p).y < y) lo = m
    else hi = m
  }
  return (lo + hi) / 2
}

/** The water standing in the bowl: level, its edge where it meets the tilted metal (a little into it; local). */
export function spoonWater(tilt: THREE.Matrix4, level: number): THREE.BufferGeometry {
  const NA = 96
  const c = innerAt(0, 0, tilt)
  const pos: number[] = [c.x, level, c.z]
  // (The lakes' ripple tile, 30 m: with no uv the ripple map never touched it, a perfect mirror.)
  const uv: number[] = [c.x / 30, c.z / 30]
  const idx: number[] = []
  const p = new THREE.Vector3()
  for (let j = 0; j < NA; j++) {
    const a = (j / NA) * Math.PI * 2
    innerAt(Math.min(1, waterline(a, level, tilt) * 1.015), a, tilt, p)
    pos.push(p.x, level, p.z)
    uv.push(p.x / 30, p.z / 30)
  }
  for (let j = 0; j < NA; j++) idx.push(0, 1 + ((j + 1) % NA), 1 + j)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

/** Where the find lies: on the bowl's inner slope just above the water, toward the tip (local). */
export function spoonFindAt(tilt: THREE.Matrix4, level: number): THREE.Vector3 {
  const a = Math.PI * 0.95
  return innerAt(waterline(a, level + 0.06, tilt), a, tilt).add(new THREE.Vector3(0, 0.02, 0))
}

/** The tilt that lays it on ground falling `sx` metres per metre along it and `sz` across (a rotation). */
export function spoonTilt(sx: number, sz: number): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationZ(Math.atan(sx)).multiply(new THREE.Matrix4().makeRotationX(-Math.atan(sz)))
}

/** Signed distance (local; the turf at y 0; negative inside the metal), tilted as the geometry. */
export function spoonShape(tilt: THREE.Matrix4): Shape {
  const inv = tilt.clone().invert()
  const q = new THREE.Vector3()
  const field = (lx0: number, y0: number, z0: number): number => {
    q.set(lx0, y0, z0).applyMatrix4(inv)
    const y = q.y
    const z = q.z
    const x = q.x + OX
    // The bowl's shell: between the outer and inner surfaces, inside its plan; distances from the vertical
    // gap, eased by the surface's slope (close enough for feet, hands and the grapple).
    const ss = s2(x, z)
    const A = halfLen(x)
    const gx = (2 * D * x) / (A * A)
    const gz = (2 * D * z) / (B * B)
    const g = Math.sqrt(1 + gx * gx + gz * gz)
    const yi = inner(x, z)
    const yo = yi - T
    let shell = Math.max((yo - y) / g, (y - yi) / g)
    // outside the plan: the rim's bead and beyond
    const sq = Math.sqrt(ss)
    if (sq > 1) shell = Math.max(shell, (sq - 1) * Math.min(A, B) - 0.08)
    // and nothing above the lip
    shell = Math.max(shell, y - (SPOON_RIM + 0.16 * S))
    // The handle: a box around its centre line.
    const t = Math.min(1, Math.max(0, (x - H0) / HL))
    const w = handleW(t)
    const qx = x < H0 ? H0 - x : x > H0 + HL ? x - (H0 + HL) : -Math.min(x - H0, H0 + HL - x)
    const qy = Math.abs(y - handleY(t) - 0.04) - HANDLE_T / 2 - 0.05
    const qz = Math.abs(z) - w / 2
    const handle = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0)
    return Math.min(shell, handle)
  }
  // (Tilted, its ends rise and fall: the box grows by as much.)
  const e = new THREE.Vector3(1, 0, 0).applyMatrix4(tilt)
  const lean = Math.abs(e.y) * (OX + A_TIP) + Math.abs(new THREE.Vector3(0, 0, 1).applyMatrix4(tilt).y) * B
  return { field, hx: OX + A_TIP + 1, hy: (SPOON_RIM + 1) / 2 + 1 + lean, hz: B + 1.5, cy: SPOON_RIM / 2 }
}

export const SPOON_HALF = OX + A_TIP
export const SPOON_WIDTH = B
