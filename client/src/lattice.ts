// The base land's heights on an n × n lattice, made in a worker (lattice-worker.ts).
//
// Profiling the walk (2026-11-30): ~2,000 base-height samples a frame, 3.4 ms of the main thread, and
// 62 % of them were the vegetation cells' 2 m ground grids (3,025 samples a 96 m cell). In this Chrome
// every sample also left ~1.1 KB of garbage (numbers boxed between the noise calls), ~3 MB a frame.
// The grid is pure base terrain, so a worker can make it while the main thread does other work; the
// land's changes (the delta field) are added on the main thread when it is used.
import { BaseTerrain } from '@titans/shared'

export interface LatticeReq {
  /** The base heights, row by row (null until they arrive). */
  h: Float64Array | null
  /** When it was asked for (performance.now()). */
  readonly at: number
  /** Make it here and now, if it has not come (no worker, or it is late). */
  now(): void
}

export class Lattice {
  private w: Worker | null = null
  private next = 1
  private readonly pending = new Map<number, LatticeReq>()

  constructor(private readonly base: BaseTerrain) {
    try {
      const w = new Worker(new URL('./lattice-worker.ts', import.meta.url), { type: 'module' })
      w.onmessage = (e: MessageEvent<{ id: number; h: Float64Array; ok: boolean }>) => {
        const r = this.pending.get(e.data.id)
        if (!r) return
        this.pending.delete(e.data.id)
        if (!r.h && e.data.ok) r.h = e.data.h
      }
      // (A worker that cannot start: everything asked of it is made here instead, when it is used.)
      w.onerror = () => {
        this.w = null
        this.pending.clear()
      }
      w.postMessage({ seed: base.seed })
      this.w = w
    } catch {
      this.w = null
    }
  }

  request(x0: number, z0: number, n: number, step: number): LatticeReq {
    const base = this.base
    const req: LatticeReq = {
      h: null,
      at: performance.now(),
      now() {
        if (req.h) return
        const h = new Float64Array(n * n)
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = base.height(x0 + i * step, z0 + j * step)
        req.h = h
      },
    }
    if (!this.w) {
      req.now()
      return req
    }
    const id = this.next++
    this.pending.set(id, req)
    this.w.postMessage({ id, x0, z0, n, step })
    return req
  }
}
