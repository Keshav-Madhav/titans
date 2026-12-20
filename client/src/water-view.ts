// Lake surfaces. One flat mesh per lake, built from the lake-bed mask dilated
// by a cell: water extends a little under the shore and the terrain's depth
// test cuts the shoreline cleanly. Rising water only moves the mesh; the
// geometry is rebuilt when the basin's shape changes (lake.version).

import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { makeSimplex2, type Lake, type LakeSystem } from '@titans/shared'

/**
 * Tileable ripple normals: a few octaves of periodic noise (wrapped by
 * sampling a torus-like 2D domain), turned into an RGB normal map.
 */
export function rippleNormals(size = 256): THREE.DataTexture {
  const n = makeSimplex2(777)
  const h = new Float32Array(size * size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0
      for (const [f, a] of [[4, 1], [9, 0.5], [17, 0.25]] as const) {
        // Periodic in x and y: blend the four wrapped copies.
        const u = x / size
        const w = y / size
        const s = (px: number, py: number) => n(px * f, py * f)
        v += a * (s(u, w) * (1 - u) * (1 - w) + s(u - 1, w) * u * (1 - w) + s(u, w - 1) * (1 - u) * w + s(u - 1, w - 1) * u * w)
      }
      h[y * size + x] = v
    }
  }
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = h[y * size + ((x + 1) % size)] - h[y * size + ((x - 1 + size) % size)]
      const dy = h[((y + 1) % size) * size + x] - h[((y - 1 + size) % size) * size + x]
      // (Gentle slopes: the steepest spots tilted the reflection under the horizon and
      // showed as small black ovals on the water.)
      const len = Math.hypot(dx * 1.6, dy * 1.6, 1)
      const i = (y * size + x) * 4
      data[i] = Math.round(((-dx * 1.6) / len) * 127.5 + 127.5)
      data[i + 1] = Math.round(((-dy * 1.6) / len) * 127.5 + 127.5)
      data[i + 2] = Math.round((1 / len) * 127.5 + 127.5)
      data[i + 3] = 255
    }
  }
  const tex = new THREE.DataTexture(data, size, size)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.generateMipmaps = true
  tex.needsUpdate = true
  return tex
}

interface Entry {
  mesh: THREE.Mesh
  version: number
}

/** Streams shorter than this (cells, ~metres) are not drawn. */
const MIN_STREAM = 24

/**
 * Where a lake's surface is drawn: a full one a little under its brim. Lakes fill to their spill point,
 * and in a giant's dragged trench — straight, steep-walled — that is level with the grass: the water was
 * a flat sheet laid on the field with hard straight edges (the user, 2026-11-06: "water bodies with hard
 * floating edges"). Drawn 0.45 m down, a strip of bank shows all round it.
 */
export function shown(lake: { level: number; basin: { spill: number; bottom: number } }): number {
  const full = THREE.MathUtils.smoothstep(lake.level, lake.basin.spill - 0.6, lake.basin.spill - 0.05)
  // How deep the water is, taken over every lake brimming at this same level: two basins that touch
  // share one water, and each sunk by its own depth drew the shallow one up to 0.3 m above its deep
  // neighbour — a pale sheet with a hard edge, standing on the grass beside the real lake.
  const depth = Math.max(lake.level - lake.basin.bottom, full > 0 ? (brimDepth.get(levelKey(lake.level)) ?? 0) : 0)
  return lake.level - 0.45 * full * Math.min(1, depth / 1.5)
}

/** The deepest water among lakes standing at a level (to the centimetre). Refreshed by WaterView.sync. */
const brimDepth = new Map<number, number>()
const levelKey = (level: number): number => Math.round(level * 100)

export class WaterView {
  readonly group = new THREE.Group()
  private readonly entries = new Map<number, Entry>()
  private readonly streams = new Map<number, { geo: THREE.BufferGeometry; sig: string }>()
  private streamMesh: THREE.Mesh | null = null
  private streamCheck = 0
  private streamSig = ''
  /** The ripples every still water shares (drifting): the lakes, their streams, the Spoon's pond. */
  readonly ripples = rippleNormals()
  private readonly material = new THREE.MeshStandardMaterial({
    // The reel's water: a deep, sky-mirroring blue, not a pale film.
    color: 0x2c5a80,
    roughness: 0.05,
    metalness: 0.1,
    envMapIntensity: 2.6,
    // Light scattered inside the water: without it, a lake seen from above was
    // only its dark body colour and read as a hole.
    emissive: 0x0d2a40,
    normalMap: this.ripples,
    normalScale: new THREE.Vector2(0.2, 0.2),
    transparent: true,
    opacity: 0.95,
  })
  private t = 0
  private readonly time = { value: 0 }

  constructor() {
    this.group.name = 'water'
  }

  /**
   * Overflow, drawn: a ribbon of water along each stream's path, a hand above
   * the ground. Rebuilt only when a stream's signature changes; checked a few
   * times a second (path finding is not free).
   */
  syncStreams(dt: number, lakes: LakeSystem, heightAt: (x: number, z: number) => number): void {
    this.streamCheck -= dt
    if (this.streamCheck > 0) return
    this.streamCheck = 0.3
    // (Only when some lake changed: working out every overflow's path three times a second, with
    // nothing different, was up to 48 ms while a giant's footfalls re-solved lakes one by one.)
    const sig = lakes.lakes.map((l) => `${l.id}.${l.version}.${Math.round(l.level * 10)}`).join(",")
    if (sig === this.streamSig) return
    this.streamSig = sig
    const live = new Set<number>()
    let changed = false
    for (const s of lakes.streams()) {
      // (Q36: a run of a few metres that soaks into the first hollow is no stream — drawn, it is a
      // little hard slab of water standing on a slope with nothing feeding it.)
      if (s.cells.length < MIN_STREAM) continue
      live.add(s.id)
      const e = this.streams.get(s.id)
      if (e && e.sig === s.sig) continue
      if (e) e.geo.dispose()
      this.streams.set(s.id, { geo: ribbon(s.cells, heightAt), sig: s.sig })
      changed = true
    }
    for (const [id, e] of this.streams) {
      if (live.has(id)) continue
      e.geo.dispose()
      this.streams.delete(id)
      changed = true
    }
    // (All the streams one mesh, rebuilt when one changes: 36 ribbons of one material were 25 draw
    // calls a pass over the Dune Sea alone, 2026-11-18. Each ribbon's own geometry is kept, never drawn.)
    if (!changed) return
    if (this.streamMesh) {
      this.group.remove(this.streamMesh)
      this.streamMesh.geometry.dispose()
      this.streamMesh = null
    }
    if (this.streams.size === 0) return
    const merged = mergeGeometries([...this.streams.values()].map((e) => e.geo))
    if (!merged) return
    this.streamMesh = new THREE.Mesh(merged, this.material)
    this.streamMesh.renderOrder = 1
    this.streamMesh.receiveShadow = true
    this.streamMesh.matrixAutoUpdate = false
    this.group.add(this.streamMesh)
  }

  /**
   * The weather on the water (user: "raining without sun, water reflects sunrays"): under a
   * dark sky the surface is no mirror for a sun that isn't there, and rain roughens it.
   * `dark` 0 … 1, `rain` 0 … 1. Applied to every lake and to `extra` (the sea).
   */
  weather(dark: number, rain: number, extra: THREE.MeshStandardMaterial[] = []): void {
    const rough = 0.05 + 0.32 * dark + 0.3 * rain
    const ripple = 0.2 + 0.35 * rain
    const apply = (m: THREE.MeshStandardMaterial) => {
      m.roughness = rough
      m.normalScale.set(ripple, ripple)
    }
    for (const e of this.entries.values()) apply(e.mesh.material as THREE.MeshStandardMaterial)
    apply(this.material)
    for (const m of extra) apply(m)
  }

  /** Drift the ripples. */
  update(dt: number): void {
    this.t += dt
    this.time.value = this.t
    this.ripples.offset.set(this.t * 0.012, this.t * 0.007)
  }

  /** `eye`: the camera, for leaving out lakes too small to see from it. */
  sync(lakes: readonly Lake[], heightAt: (x: number, z: number) => number, eye?: THREE.Vector3): void {
    const live = new Set<number>()
    brimDepth.clear()
    for (const lake of lakes) {
      const k = levelKey(lake.level)
      brimDepth.set(k, Math.max(brimDepth.get(k) ?? 0, lake.level - lake.basin.bottom))
    }
    for (const lake of lakes) {
      live.add(lake.id)
      let e = this.entries.get(lake.id)
      if (!e) {
        // A new lake: built at once (there is nothing to show meanwhile).
        e = { mesh: this.makeLake(lake, heightAt), version: lake.version }
        this.entries.set(lake.id, e)
      } else if (e.version !== lake.version && !this.jobs.has(lake.id)) {
        // A lake changed (a giant's footfall, mostly): the new water is built a few milliseconds a
        // frame while the old one stays — the user, 2026-11-05: "whenever giants take a step, there
        // is big frame lag" (a whole lake rebuilt in one frame was 36 ms of a 117 ms hitch). Steps
        // in quick succession are taken together: the job reads the lake as it is when it starts.
        this.jobs.set(lake.id, { lake, version: lake.version, data: null, row: 0 })
      }
      e.mesh.position.y = shown(lake)
      e.mesh.updateMatrix()
      let wet = lake.level > lake.basin.bottom + 0.05
      // (A pond a few pixels across is a draw call for nothing: from the High Places, 57 lakes were
      // drawn, most of them specks kilometres off. Out of sight under ~3 px across; a big lake
      // still shines from as far as it ever did.)
      if (wet && eye) {
        const g = e.mesh.geometry
        if (!g.boundingSphere) g.computeBoundingSphere()
        const bs = g.boundingSphere!
        const d = Math.hypot(bs.center.x + e.mesh.position.x - eye.x, bs.center.y + e.mesh.position.y - eye.y, bs.center.z + e.mesh.position.z - eye.z)
        wet = bs.radius > d * 0.0012
      }
      e.mesh.visible = wet
    }
    for (const [id, e] of this.entries) {
      if (live.has(id)) continue
      this.group.remove(e.mesh)
      e.mesh.geometry.dispose()
      disposeLakeMaterial(e.mesh.material as THREE.MeshStandardMaterial)
      this.entries.delete(id)
      this.jobs.delete(id)
    }
    this.work(heightAt, live)
  }

  /** Lakes being rebuilt in the background: the bed's rows filled a few ms a frame, then swapped. */
  private readonly jobs = new Map<number, { lake: Lake; version: number; data: Uint16Array | null; row: number }>()

  private work(heightAt: (x: number, z: number) => number, live: Set<number>, budgetMs = 2.5): void {
    const t0 = performance.now()
    for (const [id, j] of this.jobs) {
      if (!live.has(id)) {
        this.jobs.delete(id)
        continue
      }
      const b = j.lake.basin
      const W = b.w + 2
      const H = b.h + 2
      if (!j.data) j.data = new Uint16Array(W * H * 2)
      while (j.row < H) {
        const r = j.row++
        for (let i = 0; i < W; i++) {
          const k = (r * W + i) * 2
          j.data[k] = THREE.DataUtils.toHalfFloat(heightAt(b.x0 + i - 1, b.z0 + r - 1) - b.bottom)
          const bi = i - 1
          const bj = r - 1
          j.data[k + 1] = THREE.DataUtils.toHalfFloat(bi >= 0 && bj >= 0 && bi < b.w && bj < b.h && b.mask[bj * b.w + bi] ? 1 : 0)
        }
        if (performance.now() - t0 > budgetMs) return
      }
      // Done: swap the new water in for the old.
      const e = this.entries.get(id)
      if (e) {
        this.group.remove(e.mesh)
        e.mesh.geometry.dispose()
        disposeLakeMaterial(e.mesh.material as THREE.MeshStandardMaterial)
        e.mesh = this.makeLake(j.lake, heightAt, j.data)
        e.version = j.version
        e.mesh.position.y = shown(j.lake)
        e.mesh.updateMatrix()
        e.mesh.visible = j.lake.level > j.lake.basin.bottom + 0.05
      }
      this.jobs.delete(id)
      if (performance.now() - t0 > budgetMs) return
    }
  }

  private makeLake(lake: Lake, heightAt: (x: number, z: number) => number, pre?: Uint16Array): THREE.Mesh {
    const mesh = new THREE.Mesh(surface(lake), this.lakeMaterial(lake, heightAt, pre))
    mesh.receiveShadow = true
    mesh.renderOrder = 1
    // (Moved only when its level changes, in sync: no matrix recomputed every frame.)
    mesh.matrixAutoUpdate = false
    this.group.add(mesh)
    return mesh
  }

  /**
   * A lake's own water (user, 2026-11-01: water read as a flat painted sheet).
   * Each lake knows the bed under it — a small texture of the ground's height —
   * so the water knows its depth everywhere: clear and green over the shallows
   * (the bed showing through), deep blue further out, and a soft broken line of
   * foam where it laps the shore.
   */
  private lakeMaterial(lake: Lake, heightAt: (x: number, z: number) => number, pre?: Uint16Array): THREE.MeshStandardMaterial {
    const b = lake.basin
    const W = b.w + 2
    const H = b.h + 2
    // (Stored above the lake's lowest point, as half floats: centimetres near the shore.)
    // (And whether each cell is the lake's at all, in G: the mesh runs a cell past the shore for the
    // ground to cut, but where the land just past the rim dips below the water that border cell stood
    // as a floating blue slab over the grass — QA Q36. The water fades out where G does.)
    const data = pre ?? new Uint16Array(W * H * 2)
    if (!pre)
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        const k = (j * W + i) * 2
        data[k] = THREE.DataUtils.toHalfFloat(heightAt(b.x0 + i - 1, b.z0 + j - 1) - b.bottom)
        const bi = i - 1
        const bj = j - 1
        data[k + 1] = THREE.DataUtils.toHalfFloat(bi >= 0 && bj >= 0 && bi < b.w && bj < b.h && b.mask[bj * b.w + bi] ? 1 : 0)
      }
    const bed = new THREE.DataTexture(data, W, H, THREE.RGFormat, THREE.HalfFloatType)
    bed.magFilter = bed.minFilter = THREE.LinearFilter
    bed.needsUpdate = true
    const m = this.material.clone()
    m.opacity = 1
    m.userData.bed = bed
    const u = {
      uBed: { value: bed },
      uBedO: { value: new THREE.Vector2(b.x0 - 1 - 0.5, b.z0 - 1 - 0.5) },
      uBedS: { value: new THREE.Vector2(W, H) },
      uBottom: { value: b.bottom },
      uTime: this.time,
    }
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u)
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWaterW;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvWaterW = (modelMatrix * vec4(transformed, 1.0)).xyz;')
      sh.fragmentShader = sh.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vWaterW;
          uniform sampler2D uBed;
          uniform vec2 uBedO, uBedS;
          uniform float uBottom, uTime;
          float wHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float wNoise(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(wHash(i), wHash(i + vec2(1, 0)), f.x), mix(wHash(i + vec2(0, 1)), wHash(i + vec2(1, 1)), f.x), f.y);
          }`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          vec2 wBed = texture2D(uBed, (vWaterW.xz - uBedO) / uBedS).rg;
          float wDepth = vWaterW.y - (wBed.r + uBottom);
          // The shore is where the water runs out, not where the lake's 1 m cells end (the user,
          // 2026-11-05: over a flat bank the water lay on the grass and stopped in a staircase of
          // cells). Outside the cells it fades over the mask's soft edge; at the waterline it fades
          // to nothing over the last few centimetres of depth.
          float wMask = smoothstep(0.15, 0.6, wBed.g);
          if (wMask < 0.01 || wDepth < -0.02) discard;
          float wDeep = smoothstep(0.15, 5.0, wDepth);
          // Shallows: clear, a dark green over the bed; further out the deep blue. (Two metres over a
          // drowned meadow was 85% opaque and pale: a milky slab laid on the grass, its edge a hard
          // line — the user, 2026-11-06: "hard floating edges". Clear to 4 m now, the bed showing.)
          diffuseColor.rgb = mix(vec3(0.13, 0.25, 0.22), diffuseColor.rgb, wDeep);
          diffuseColor.a = smoothstep(-0.02, 0.22, wDepth) * mix(0.22, 0.95, smoothstep(0.3, 4.5, wDepth)) * wMask;
          // Foam where it laps the shore: a soft line, broken and moving.
          float wFoamN = wNoise(vWaterW.xz * 0.9 + vec2(uTime * 0.15, uTime * 0.1)) * 0.6 + wNoise(vWaterW.xz * 2.7 - uTime * 0.2) * 0.4;
          // (A thin broken line at the very edge: a still lake hardly foams. Over the last 32 cm at up
          // to 85% it lay round a gently sloping bank as a thick white band — paper, or snow — and
          // far off it thickened into a white stroke; it fades with distance now.)
          float wFoamFar = 1.0 - smoothstep(60.0, 220.0, distance(vWaterW, cameraPosition));
          // (A band of the same width on any bank: the depth over the bed's slope is the distance from the
          // waterline. Cut by a threshold on noise, a long smooth shore came out in even dashes — a road's
          // painted line round a pond, tour seed 66; by depth alone, a gentle bank's band was metres wide.)
          vec2 wUv = (vWaterW.xz - uBedO) / uBedS;
          vec2 wE = 1.0 / uBedS;
          vec2 wG = vec2(texture2D(uBed, wUv + vec2(wE.x, 0.0)).r - texture2D(uBed, wUv - vec2(wE.x, 0.0)).r, texture2D(uBed, wUv + vec2(0.0, wE.y)).r - texture2D(uBed, wUv - vec2(0.0, wE.y)).r);
          float wShore = max(0.0, wDepth) / max(0.03, 0.5 * length(wG));
          // (And faint, in patches: a still pond hardly foams — at full strength the even band was a white
          // outline drawn round it.)
          float wFoam = (1.0 - smoothstep(0.1, 0.6, wShore)) * (0.1 + 0.9 * smoothstep(0.35, 0.85, wFoamN)) * step(-0.05, wDepth) * wFoamFar;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.88, 0.86), wFoam * 0.2);
          diffuseColor.a = max(diffuseColor.a, wFoam * 0.25 * wMask);`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          // The light inside the water: only where it is deep enough to hold some.
          totalEmissiveRadiance *= wDeep;`,
        )
    }
    m.customProgramCacheKey = () => 'lake-water'
    return m
  }
}

function disposeLakeMaterial(m: THREE.MeshStandardMaterial): void {
  ;(m.userData.bed as THREE.Texture | undefined)?.dispose()
  m.dispose()
}

/** Quads over the dilated bed mask, merged into horizontal runs per row. */
function surface(lake: Lake): THREE.BufferGeometry {
  const b = lake.basin
  const W = b.w + 2
  const Hh = b.h + 2
  const dil = new Uint8Array(W * Hh)
  for (let j = 0; j < b.h; j++) {
    for (let i = 0; i < b.w; i++) {
      if (!b.mask[j * b.w + i]) continue
      for (let dj = 0; dj <= 2; dj++) for (let di = 0; di <= 2; di++) dil[(j + dj) * W + (i + di)] = 1
    }
  }
  const pos: number[] = []
  const uv: number[] = []
  const idx: number[] = []
  for (let j = 0; j < Hh; j++) {
    let i = 0
    while (i < W) {
      if (!dil[j * W + i]) {
        i++
        continue
      }
      const start = i
      while (i < W && dil[j * W + i]) i++
      // Cell (x, z) spans x ± 0.5; dilated grid is offset by one cell.
      const xa = b.x0 + start - 1 - 0.5
      const xb = b.x0 + i - 1 - 0.5
      const za = b.z0 + j - 1 - 0.5
      const zb = za + 1
      const v = pos.length / 3
      pos.push(xa, 0, za, xb, 0, za, xa, 0, zb, xb, 0, zb)
      // Ripples in world space (one tile per 13 m: finer, not big dark blobs), continuous across quads and lakes.
      uv.push(xa / 13, za / 13, xb / 13, za / 13, xa / 13, zb / 13, xb / 13, zb / 13)
      idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  const n = new Float32Array(pos.length)
  for (let k = 1; k < n.length; k += 3) n[k] = 1
  g.setAttribute('normal', new THREE.BufferAttribute(n, 3))
  g.setIndex(idx)
  g.computeBoundingSphere()
  return g
}

/** A smoothed strip of water along a cell path, `width` metres wide, sitting just above the ground. */
function ribbon(cells: Array<[number, number]>, heightAt: (x: number, z: number) => number, width = 2.6): THREE.BufferGeometry {
  // Grid paths zig-zag; average neighbours (twice) for a natural line.
  let pts = cells.map(([x, z]) => new THREE.Vector2(x, z))
  for (let pass = 0; pass < 2; pass++) {
    pts = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 2)]
      const b = pts[Math.min(pts.length - 1, i + 2)]
      return new THREE.Vector2((a.x + 2 * p.x + b.x) / 4, (a.y + 2 * p.y + b.y) / 4)
    })
  }
  const pos: number[] = []
  const uv: number[] = []
  const idx: number[] = []
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)]
    const b = pts[Math.min(pts.length - 1, i + 1)]
    let dx = b.x - a.x
    let dz = b.y - a.y
    const len = Math.hypot(dx, dz) || 1
    dx /= len
    dz /= len
    // Narrow at the source, full width once running.
    const w = (width / 2) * Math.min(1, 0.3 + i / 12)
    const p = pts[i]
    for (const s of [-1, 1]) {
      const x = p.x - dz * w * s
      const z = p.y + dx * w * s
      pos.push(x, heightAt(x, z) + 0.22, z)
      uv.push(x / 30, z / 30)
    }
    if (i > 0) {
      const v = i * 2
      idx.push(v - 2, v, v - 1, v - 1, v, v + 1)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex(idx)
  g.computeVertexNormals()
  // Water lies flat for lighting purposes, whatever the slope.
  const n = g.getAttribute('normal')
  for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0)
  g.computeBoundingSphere()
  return g
}
