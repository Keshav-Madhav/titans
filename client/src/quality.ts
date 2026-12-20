// Automatic quality (user, 2026-11-01: "resolution, quality… game hitches").
//
// Two levers, used very differently:
//
//   resolution — the main one. The render's pixel ratio moves in small steps
//                (an eighth at a time) to hold the frame time: down when the
//                *median* frame over a few seconds is over budget (a hitch or
//                two does not count), back up after a steady stretch with room
//                to spare. Cheap to change, barely seen.
//   detail     — terrain resolution, shadow map, vegetation reach. Changing
//                these rebuilds the land and pops things in and out, so only
//                as a last resort: when the resolution is already at its floor
//                and frames are still long, a step down — and never back up in
//                the same session (no pops while you play).
//
// The old governor averaged frames over 2 s and changed the detail level on
// any bad window: one loading hitch dropped the whole game to pixel ratio 1,
// half-resolution terrain and small shadows, rebuilt everything (a hitch of
// its own, and a visible pop), and on a 60 Hz screen rarely climbed back.
// `?quality=0|1|2` pins a detail level (tools; the resolution then stays put too).

import { aoSwitch } from './ao'
import { grassQuality } from './grass'
import type * as THREE from 'three'
import type { TerrainView } from './terrain-view'

interface Level {
  splitK: number
  /** The same for the far ring of mountains (terrain-view.ts farSplitK). */
  farSplitK: number
  res: number
  shadow: number
  /** Vegetation: detailed trees, simple trees, grass radii. */
  veg: [number, number, number]
}

// (Foliage farther, the user, 2026-11-08: "extend foliage distance" — trees to 1.4 km and grass to
// 110 m at the top level; measured on the Green and in the Grove before raising it.)
const LEVELS: Level[] = [
  { splitK: 1.0, farSplitK: 3, res: 64, shadow: 4096, veg: [260, 1400, 110] },
  { splitK: 1.0, farSplitK: 2.5, res: 64, shadow: 2048, veg: [180, 900, 75] },
  { splitK: 1.0, farSplitK: 2.0, res: 32, shadow: 1024, veg: [110, 480, 40] },
  // Lowest (user, 2026-11-30: "low or even medium end devices may die"): for integrated graphics and
  // phones — the land coarser, the trees to 320 m, the grass ring 28 m, no multisampling (post.ts), and
  // the resolution may go down to half.
  { splitK: 0.85, farSplitK: 1.6, res: 32, shadow: 1024, veg: [80, 320, 28] },
]

/**
 * Where to start, from what the machine says it is — before the world is built, so a weak machine is
 * not first made to build the High world (1.4 km of trees, a 4096 shadow map) and then pull it down
 * window by window with a rebuild at each step. The governor still moves it either way after.
 */
export function startLevel(gl: WebGLRenderingContext | WebGL2RenderingContext): number {
  let r = ''
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    r = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '')
  } catch {
    r = ''
  }
  r = r.toLowerCase()
  const cores = navigator.hardwareConcurrency || 4
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 8
  const touchOnly = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches
  let level = 0
  // Software drawing, phones' GPUs, the older Intel chips most cheap laptops carry.
  if (/swiftshader|llvmpipe|software|basic render|mali|adreno|powervr|videocore|intel\(r\) (hd|uhd) graphics|intel hd|\bgma\b/.test(r)) level = 3
  // Other integrated graphics: Intel Iris, AMD's in its processors, entry discrete cards of old.
  else if (/intel|iris|radeon\(tm\) graphics|radeon graphics|\bvega\b|geforce (gt|mx) ?\d|geforce gtx (6|7|9)\d\d\b|radeon r[5-7]\b/.test(r)) level = 2
  // The first Apple chips without Pro/Max, and Safari, which says only "Apple GPU" (a Mac or a phone).
  // The first Apple chips without Pro/Max, and Safari, which says only "Apple GPU" (a Mac or a phone);
  // the slower discrete cards still about.
  else if (/apple m[12](?! (pro|max|ultra))|apple gpu|geforce gtx (1050|1060|1650)|radeon rx [45]\d0\b/.test(r)) level = 1
  if (cores <= 2 || mem <= 2) level = Math.max(level, 3)
  else if (cores <= 4 || mem <= 4) level = Math.max(level, 2)
  if (touchOnly) level = Math.max(level, 3)
  return level
}

/** The frame time we hold (ms): 60 a second, a little slack. */
const BUDGET = 17.6
/** Resolution steps, and its floor (as a pixel ratio). */
const DPR_STEP = 0.125
// (0.67: FSR's "Quality" ratio — the grade pass upscales and sharpens (RCAS) what the scene drew. At
// 0.875 a 1x screen — most Windows laptops, external monitors — had one step of resolution to give
// before the governor fell back on detail, which pops the land and never comes back that session.)
const DPR_FLOOR = 0.67
/** How long a window of frames is judged over (ms). */
const WINDOW = 2500

export class Quality {
  level = 0
  /** The pixel ratio we render at now. */
  dpr: number
  private readonly maxDpr: number
  private readonly pinned: boolean
  private times: number[] = []
  /** Each frame's main-thread time over the window (main.ts measures it). */
  private cpu: number[] = []
  /** The last judged window (tools). */
  lastWindow = { med: 0, cpu: 0, cpuBound: false }
  private since = performance.now()
  private last = 0
  private goodFor = 0
  private badAtFloor = 0
  private easyFor = 0
  /** Windows running that were far over budget, held back by the GPU (frame). */
  private farOver = 0

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly terrain: TerrainView,
    private readonly sun: THREE.DirectionalLight,
    pin: string | null,
    /** Set later (it is built after the governor). */
    public vegetation: { nearR: number; midR: number; grassR: number; markDirty?: unknown } | null = null,
  ) {
    this.pinned = pin !== null && /^[0-3]$/.test(pin)
    // (The game is bound by work per pixel, so the pixel ratio is the big lever. Measured on a
    // MacBook-sized window, GPU time per frame on the Green: ratio 2 → 58 ms, 1.5 → 23 ms, 1 → 15 ms.
    // It starts at 1 and may rise to 1.5 when there is clear room — never 2 — the user, on an
    // M5 Pro: "massive performance issues".)
    // (Up to the screen's own ratio now, 2 on a Retina panel — "full resolution", the user. Measured at
    // ratio 2 on the M-series with 2x multisampling there (post.ts): 10–17 ms a frame on the Green and
    // in the Grove. It only climbs while the median frame has clear room, and steps back at once.)
    this.maxDpr = Math.min(devicePixelRatio, 2)
    this.dpr = Math.min(this.maxDpr, 1)
    this.initGpuTimer()
    const start = this.pinned ? Number(pin) : startLevel(renderer.getContext())
    // (The Lowest starts below the screen's resolution too: the machines it is for are fill-bound first.)
    if (start >= 3 && !this.pinned) this.dpr = Math.min(this.dpr, 0.75)
    this.apply(start)
  }

  /** Draw the sun's shadow map every this many frames (2 at the Lowest: half its draws, a frame's lag). */
  get shadowEvery(): number {
    return this.level >= 3 ? 2 : 1
  }

  /** The lowest pixel ratio the governor goes to: half at the Lowest detail. */
  private floor(): number {
    return this.level >= 3 ? 0.5 : DPR_FLOOR
  }

  /** Told after every change of level or resolution (the post pipeline follows the size). */
  onApply: (level: number) => void = () => {}

  /** Re-apply the current level (after late-built parts attach). */
  refresh(): void {
    this.apply(this.level)
  }

  private apply(level: number): void {
    this.level = level
    const L = LEVELS[level]
    // Ambient occlusion (ao.ts): on at High and Medium, off at Low (a full-screen pass at half size).
    aoSwitch.quality = level < 2
    // Real grass blades round you (grass.ts): 16 m at High, 10 at Medium and Low. (None at Low left the
    // Grove's floor bare tufts — and cost nothing measurable: Low at full resolution in the Grove ran
    // 15.7 ms a frame with a 10 m ring and 15.8 without, eight runs each; qa/cycle7/bladecost.mjs.)
    grassQuality.bladeR = [16, 10, 10, 6][level]
    // Ambient occlusion (ao.ts): on at High and Medium, off at Low (a full-screen pass at half size).
    aoSwitch.quality = level < 2
    this.terrain.splitK = L.splitK
    this.terrain.farSplitK = L.farSplitK
    if (this.vegetation) [this.vegetation.nearR, this.vegetation.midR, this.vegetation.grassR] = L.veg
    this.terrain.setResolution(L.res)
    this.setDpr(this.dpr)
    if (this.sun.shadow.mapSize.x !== L.shadow) {
      this.sun.shadow.mapSize.set(L.shadow, L.shadow)
      this.sun.shadow.map?.dispose()
      this.sun.shadow.map = null
    }
  }

  private setDpr(dpr: number): void {
    this.dpr = dpr
    // (The canvas stays at the screen's own ratio; only the frame drawn inside it changes — post.ts
    // renders the scene at `dpr` and the grade pass scales it up to the canvas. Resizing the canvas
    // itself reallocated the browser's drawing buffer: 110-220 ms, a hitch at every governor step,
    // measured 2026-11-19 at ratio 2.)
    if (this.renderer.getPixelRatio() !== this.maxDpr) {
      this.renderer.setPixelRatio(this.maxDpr)
      this.renderer.setSize(innerWidth, innerHeight, false)
    }
    this.onApply(this.level)
  }

  private fixedRes: number | null = null
  private fixedDetail: number | null = null

  /**
   * The player's choice (settings): resolution 'auto' or a fixed share of the
   * screen's pixels; detail 'auto' or a fixed level. Fixed means the governor
   * leaves that lever alone.
   */
  choose(resolution: 'auto' | number, detail: 'auto' | number): void {
    this.fixedRes = resolution === 'auto' ? null : Math.max(0.5, Math.min(2, devicePixelRatio * resolution))
    this.fixedDetail = detail === 'auto' ? null : detail
    if (this.fixedDetail !== null && this.fixedDetail !== this.level) this.apply(this.fixedDetail)
    if (this.fixedRes !== null) this.setDpr(this.fixedRes)
    else if (resolution === 'auto' && this.dpr > this.maxDpr) this.setDpr(this.maxDpr)
  }

  // GPU time per frame, measured (EXT_disjoint_timer_query_webgl2), where the browser has it: the
  // interval between frames does not show a GPU that is behind until it is far behind, and the
  // governor held a ratio costing 23 ms a frame while it read 60 fps.
  private gpuExt: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null
  private gpuPending: WebGLQuery[] = []
  private gpuLast = 0
  private gpuAt = 0
  private initGpuTimer(): void {
    try {
      this.gpuExt = this.renderer.getContext().getExtension('EXT_disjoint_timer_query_webgl2')
    } catch {
      this.gpuExt = null
    }
  }
  /** Wrap the frame's rendering: `begin` before, `end` after. */
  gpuBegin(): void {
    const ext = this.gpuExt
    if (!ext) return
    // (Results that never come — a GPU reset, a disjoint — are dropped, and a reading older than
    // half a second is forgotten: a stale number held the governor at a long-gone cost.)
    if (this.gpuPending.length > 4) {
      const gl = this.renderer.getContext() as WebGL2RenderingContext
      for (const q of this.gpuPending) gl.deleteQuery(q)
      this.gpuPending = []
    }
    if (performance.now() - this.gpuAt > 500) this.gpuLast = 0
    const gl = this.renderer.getContext() as WebGL2RenderingContext
    const q = gl.createQuery()
    if (!q) return
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q)
    this.gpuPending.push(q)
    this.gpuOpen = true
  }
  private gpuOpen = false
  gpuEnd(): void {
    const ext = this.gpuExt
    if (!ext || !this.gpuOpen) return
    const gl = this.renderer.getContext() as WebGL2RenderingContext
    gl.endQuery(ext.TIME_ELAPSED_EXT)
    this.gpuOpen = false
    while (this.gpuPending.length > 1 || (this.gpuPending.length === 1 && !this.gpuOpen)) {
      const q = this.gpuPending[0]
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) {
        this.gpuLast = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6
        this.gpuAt = performance.now()
      }
      gl.deleteQuery(q)
      this.gpuPending.shift()
    }
  }
  /** The last measured GPU ms per frame (0: not measured here). */
  get gpuMs(): number {
    return this.gpuLast
  }

  /** Call once per rendered frame (not while the loading veil is up). */
  frame(now: number, cpuMs = 0): void {
    // The frame's cost: the longer of its interval and its measured GPU time — the GPU reading only
    // while it is believable. (On the M-series in Chrome the query reads ~2.5x the real cost — 36–44 ms
    // for frames that ran steadily at 14–17 ms uncapped — and held the game at a ratio of 1.125 where
    // 2 ran at 60. The case it was added for, 23 ms read against a 16.7 ms interval, is within 1.6x.)
    const iv = now - this.last
    if (this.last) this.times.push(Math.max(iv, this.gpuLast <= iv * 1.6 ? this.gpuLast : 0))
    if (this.last) this.cpu.push(cpuMs)
    this.last = now
    const span = now - this.since
    if (span < WINDOW) return
    this.since = now
    const t = this.times.sort((a, b) => a - b)
    this.times = []
    const c = this.cpu.sort((a, b) => a - b)
    this.cpu = []
    if (this.pinned || t.length < 20 || (this.fixedRes !== null && this.fixedDetail !== null)) return
    // The median frame: what the game is running at, not its worst moments.
    const med = t[t.length >> 1]
    // Held back by the processor, not the pixels: the main thread's own work fills most of each frame.
    // Fewer pixels would only blur the picture for nothing — go to detail (less to draw) instead.
    // (The GPU's queue costs the main thread a little too, but a frame bound by the GPU leaves its
    // thread mostly idle: ~40 % of the frame on the M-series at full resolution; bound by the CPU, ~95 %.)
    // (Also by its own length: the screen's refresh rounds a frame up — 26 ms of work shows as a 33 ms
    // frame, 0.79 of it — and main-thread work past ~15 ms cannot fit a 60 Hz frame whatever the GPU does.)
    const cpuMed = c.length > 0 ? c[c.length >> 1] : 0
    const cpuBound = cpuMed > med * 0.8 || cpuMed > BUDGET * 0.85
    this.lastWindow = { med, cpu: cpuMed, cpuBound }
    if (med > BUDGET) {
      this.goodFor = 0
      // (Far over — twice the budget and more, 30 frames a second or worse — for two windows running and held
      // back by the pixels: a step of detail at once, not three windows first at the lowest resolution; on a
      // weak GPU every window of that was seconds of a game crawling. Not on one window, nor when the main
      // thread is what is slow: right after a jump, the near trees filling in, even a fast machine has a
      // window like that, and was dropped to Medium for it.)
      this.farOver = med > BUDGET * 2 && !cpuBound ? this.farOver + 1 : 0
      if (this.fixedDetail === null && this.farOver >= 2 && this.level < LEVELS.length - 1) {
        this.farOver = 0
        this.apply(this.level + 1)
        this.badAtFloor = 0
        if (this.fixedRes === null) this.setDpr(Math.max(this.floor(), this.dpr - DPR_STEP * 2))
        return
      }
      if (this.fixedRes === null && this.dpr > this.floor() + 1e-3 && !cpuBound) {
        // Further over budget, a bigger step.
        const steps = med > BUDGET * 1.5 ? 2 : 1
        this.setDpr(Math.max(this.floor(), this.dpr - DPR_STEP * steps))
      } else if (this.fixedDetail === null && ++this.badAtFloor >= 3 && this.level < LEVELS.length - 1) {
        // At the floor and still slow for three windows running: less detail, for good.
        this.apply(this.level + 1)
        this.badAtFloor = 0
      }
    } else {
      this.badAtFloor = 0
      this.farOver = 0
      // Clear headroom for a steady stretch: a little sharper.
      if (med < BUDGET * 0.8) this.goodFor += span
      else this.goodFor = 0
      if (this.fixedRes === null && this.goodFor > 8000 && this.dpr < this.maxDpr - 1e-3) {
        this.setDpr(Math.min(this.maxDpr, this.dpr + DPR_STEP))
        this.goodFor = 0
      }
      // (Detail comes back too, after a long clear stretch: it was dropped "for good", and a few slow
      // windows while the world built round you after a jump — a waystone, the map, a teleport — left
      // the Grove at Medium for the rest of the session though it ran at 80 fps; the governor probe.)
      if (med < BUDGET * 0.6) this.easyFor += span
      else this.easyFor = 0
      if (this.fixedDetail === null && this.level > 0 && this.easyFor > 20000) {
        this.apply(this.level - 1)
        this.easyFor = 0
      }
    }
  }
}
