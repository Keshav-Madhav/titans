// The four lands of the world, as weights that sum to 1 at every point:
//
//   valley — the quiet green valley at the centre, where you start
//   forest — the Old Wood, to the north-west
//   desert — the Dune Sea, to the south
//   ruins  — the Steps of the First Ones, to the north-east
//   mire   — marsh: patches of the Old Wood's ground gone low and flooded,
//            the trees drowned (user: "more patchy and not this big"); the
//            biggest round the one who lies drowned in it
//
// Beyond about 7 km, all three rise into the mountains that ring the world.
// Terrain shape, ground textures, plants and air all read these weights, so a
// border is the same border for each. Pure and seeded: same answer every time.

import { makeSimplex2, smoothstep, type Noise2 } from './noise'
import { SPREAD } from './constants'

export interface RegionWeights {
  valley: number
  forest: number
  desert: number
  ruins: number
  mire: number
}

/** The marsh round the one lying drowned (the biggest patch): its centre and radius. */
export const DROWNED_AT = { x: -0.866 * 6900, z: -0.5 * 6900, r: 950 }

export type RegionName = keyof RegionWeights

/** Unit directions from the centre toward the heart of each land. */
const AXES: Array<[RegionName, number, number]> = [
  ['forest', -0.866, -0.5],
  ['desert', 0, 1],
  ['ruins', 0.866, -0.5],
]

const [, FX, FZ] = AXES[0]
const [, DX, DZ] = AXES[1]
const [, RX, RZ] = AXES[2]

/** The Green (the valley) gives way to the three lands between these distances (metres). */
export const VALLEY_RADIUS: [number, number] = [800 * SPREAD, 1400 * SPREAD]

export class Regions {
  private readonly warp: Noise2
  private readonly marsh: Noise2

  constructor(seed: number) {
    this.warp = makeSimplex2(seed + 7070)
    this.marsh = makeSimplex2(seed + 9191)
  }

  /** Weights at (x, z), written into `out`. */
  at(x: number, z: number, out: RegionWeights = { valley: 0, forest: 0, desert: 0, ruins: 0, mire: 0 }): RegionWeights {
    // Bend the borders so they wander instead of running straight out.
    const k = 0.0006 / SPREAD
    const wx = x + 420 * SPREAD * this.warp(x * k, z * k)
    const wz = z + 420 * SPREAD * this.warp(x * k + 41.3, z * k - 12.7)
    const d = Math.sqrt(wx * wx + wz * wz)
    const valley = 1 - smoothstep(VALLEY_RADIUS[0], VALLEY_RADIUS[1], d)
    out.valley = valley
    out.mire = 0
    if (d < 1) {
      out.forest = out.desert = out.ruins = (1 - valley) / 3
      return out
    }
    // Each land claims the directions nearest its axis; the sixth power makes
    // the borders a few hundred metres wide instead of a smear.
    // (Written out, not a loop over AXES: the tuple destructuring and the stores by a computed key boxed
    // every number on the path every height sample takes. The same sums in the same order — the same bits.)
    const fs = Math.max(0, (wx * FX + wz * FZ) / d + 0.5)
    const ds = Math.max(0, (wx * DX + wz * DZ) / d + 0.5)
    const rs = Math.max(0, (wx * RX + wz * RZ) / d + 0.5)
    const fs2 = fs * fs
    const ds2 = ds * ds
    const rs2 = rs * rs
    const fw = fs2 * fs2 * fs2
    const dw = ds2 * ds2 * ds2
    const rw = rs2 * rs2 * rs2
    let sum = 0
    sum += fw
    sum += dw
    sum += rw
    out.forest = ((1 - valley) * fw) / sum
    out.desert = ((1 - valley) * dw) / sum
    out.ruins = ((1 - valley) * rw) / sum
    // Marsh: patches of the Old Wood (not its inner edge) gone low and wet,
    // a few hundred metres across; and the one round the Drowned.
    const pn = this.marsh(x * 0.00075, z * 0.00075) + 0.35 * this.marsh(x * 0.0021 + 5.1, z * 0.0021 - 2.7)
    const patch = smoothstep(0.5, 0.66, pn) * smoothstep(3600, 4400, d)
    // (sqrt, not Math.hypot, on this path — every height sample comes through here: hypot is a builtin call
    // that boxed its result, ~70 MB of garbage in 15 s of walking, and is not required to round the same
    // in every engine; a sum of squares and a sqrt are.)
    const ddx = x - DROWNED_AT.x
    const ddz = z - DROWNED_AT.z
    const dd = Math.sqrt(ddx * ddx + ddz * ddz)
    const m = out.forest * Math.max(patch, 1 - smoothstep(DROWNED_AT.r * 0.7, DROWNED_AT.r, dd))
    out.mire = m
    out.forest -= m
    return out
  }

  /** The land that holds most of (x, z). */
  name(x: number, z: number): RegionName {
    const w = this.at(x, z, scratch)
    let best: RegionName = 'valley'
    for (const k of ['forest', 'desert', 'ruins', 'mire'] as const) if (w[k] > w[best]) best = k
    return best
  }
}

const scratch: RegionWeights = { valley: 0, forest: 0, desert: 0, ruins: 0, mire: 0 }
