// The base land's heights on a lattice, off the main thread (lattice.ts asks). The base terrain is pure
// and seeded, so the heights here are the same bits the main thread would get.
import { BaseTerrain } from '@titans/shared'

let base: BaseTerrain | null = null

self.onmessage = (e: MessageEvent<{ seed: number } | { id: number; x0: number; z0: number; n: number; step: number }>) => {
  const d = e.data
  if ('seed' in d) {
    base = new BaseTerrain(d.seed)
    return
  }
  const { id, x0, z0, n, step } = d
  const h = new Float64Array(n * n)
  if (base) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = base.height(x0 + i * step, z0 + j * step)
  ;(self as unknown as Worker).postMessage({ id, h, ok: !!base }, [h.buffer])
}
