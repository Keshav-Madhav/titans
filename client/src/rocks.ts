// Rock formations the heightfield cannot make: natural arches, caves with a
// chamber inside, hoodoos, overhangs you can shelter under, spires, piles of
// boulders (shapes in ./rock-fields.ts). Meshed in a worker when you come
// near, textured tri-planar with the ground's own rock layers (red in the
// Dune Sea; moss, litter or sand settling on top). The same fields are their
// collision: you walk through a cave, under an arch, onto a ledge.

import * as THREE from 'three'
import { mulberry32, SPREAD, type RegionName, type Terrain } from '@titans/shared'
import { LAYER, type TerrainTextures } from './terrain-material'
import { make, PLAN, type RockMesh, type Shape, type ShapeKind } from './rock-fields'

export interface Formation extends Shape {
  id: number
  /** 'built': architecture with its own geometry (see `addBuilt`). */
  kind: ShapeKind | 'built'
  seed: number
  x: number
  y: number
  z: number
  rot: number
  cos: number
  sin: number
  land: RegionName
  mesh: THREE.Mesh | null
  queued: boolean
  /** A colossus's coarse twin, shown from afar (null until built; undefined: none needed). */
  far?: THREE.Mesh | null
  /** A built work too small to see from here: its layer mask while it is culled (see update). */
  culled?: number
  farQueued?: boolean
  /** Mesh resolution (cells across its longest side). */
  res: number
  /** Built at once and kept, however far away (the colossi). */
  always: boolean
  /** Texture layers (sides, tops), metres per side texture tile, and a tint. */
  layers: [number, number]
  scale: number
  tint: [number, number, number]
  /** Hanging in the air, bobbing and turning slowly (no collision). */
  float: { amp: number; phase: number; spin: number } | null
}

/** How a colossus looks and where it stands (see `Rocks.addColossus`). */
export interface ColossusPlacement {
  kind: ShapeKind
  x: number
  z: number
  /** Ground level under it; default: the lowest ground under its footprint, minus `sink`. */
  y?: number
  sink?: number
  rot: number
  seed: number
  layers: [number, number]
  scale?: number
  tint?: [number, number, number]
  res?: number
  float?: { amp: number; phase: number; spin: number }
}

// --- material -------------------------------------------------------------------

/** Tri-planar rock from the ground's texture arrays; moss or sand settles on top. */
/**
 * `occlusion`: GLSL defining `float occlusion(vec3 worldPos, vec3 worldNormal)` (0 … 1, how
 * much of the sky a point sees), for built stone whose shape is known — corners where a wall
 * meets the floor go dark as they do in life — and its uniforms.
 */
/** Tools: switches on the rock shader, shared by every rock material (soil 0 = no earth at the foot). */
export const rockTools = {
  soil: { value: 1 },
  /**
   * Light thrown up off the sunlit land onto faces that look down (main.ts sets it from the sun):
   * the underside of a giant's limb, an arch, an overhang. Without it they took only the sky's dim
   * fill from below and came out as flat black slabs — the tour, 2026-11-07, a giant tree's low
   * limb over a sunny meadow, pitch black with no bark at all.
   */
  bounce: { value: new THREE.Color(0, 0, 0) },
}

export function rockMaterial(tex: TerrainTextures, occlusion?: { glsl: string; uniforms: Record<string, THREE.IUniform>; key: string }, weathered = false, giant = false): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 })
  // (Weathered: the formations, which carry each point's height above the land, aAbove.)
  if (weathered) mat.defines = { ...(mat.defines ?? {}), ROCK_ABOVE: '' }
  mat.customProgramCacheKey = () => 'rock' + (occlusion ? '-ao-' + occlusion.key : '') + (weathered ? '-w' : '') + (giant ? '-g' : '')
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.tLayerColor = { value: tex.color }
    sh.uniforms.tLayerNormal = { value: tex.normal }
    sh.uniforms.uRockSoil = rockTools.soil
    sh.uniforms.uRockBounce = rockTools.bounce
    if (occlusion) {
      Object.assign(sh.uniforms, occlusion.uniforms)
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\n' + occlusion.glsl)
        .replace(
          '#include <aomap_fragment>',
          `#include <aomap_fragment>
          {
            float occ = occlusion(vRockPos, normalize(vRockN));
            reflectedLight.indirectDiffuse *= occ;
            reflectedLight.indirectSpecular *= occ;
            reflectedLight.directDiffuse *= mix(1.0, occ, 0.6);
            #ifdef ROCK_WEATHER
            // (The building's own weathering, if it has one: a tint on the stone, as an albedo would be.)
            vec3 wtint = weather(vRockPos, normalize(vRockN));
            reflectedLight.directDiffuse *= wtint;
            reflectedLight.indirectDiffuse *= wtint;
            #endif
          }`,
        )
    }
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aLayer;\nvarying vec3 vLayer;\nvarying vec3 vRockPos;\nvarying vec3 vRockN;\n#ifdef ROCK_ABOVE\nattribute vec2 aAbove;\n#endif\nvarying vec2 vAbove;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vLayer = aLayer;
        #ifdef ROCK_ABOVE
        vAbove = aAbove;
        #else
        vAbove = vec2(1e4, 1.0);
        #endif
        #ifdef USE_INSTANCING
          vRockPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
          vRockN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
        #else
          vRockPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vRockN = normalize(mat3(modelMatrix) * objectNormal);
        #endif`,
      )
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform highp sampler2DArray tLayerColor;
        uniform highp sampler2DArray tLayerNormal;
        uniform float uRockSoil;
        uniform vec3 uRockBounce;
        varying vec3 vLayer;
        varying vec3 vRockPos;
        varying vec3 vRockN;
        varying vec2 vAbove;
        vec3 rockN;
        vec3 triTex(float L, float s, vec3 p, vec3 N, out vec3 nrm) {
          vec3 w = pow(abs(N), vec3(4.0));
          w /= (w.x + w.y + w.z);
          vec3 cx = texture(tLayerColor, vec3(p.zy * s, L)).rgb;
          vec3 cy = texture(tLayerColor, vec3(p.xz * s, L)).rgb;
          vec3 cz = texture(tLayerColor, vec3(p.xy * s, L)).rgb;
          vec2 nx = texture(tLayerNormal, vec3(p.zy * s, L)).rg * 2.0 - 1.0;
          vec2 ny = texture(tLayerNormal, vec3(p.xz * s, L)).rg * 2.0 - 1.0;
          vec2 nz = texture(tLayerNormal, vec3(p.xy * s, L)).rg * 2.0 - 1.0;
          nx.y = -nx.y; ny.y = -ny.y; nz.y = -nz.y;
          vec3 tx = vec3(nx + N.zy, N.x);
          vec3 ty = vec3(ny + N.xz, N.y);
          vec3 tz = vec3(nz + N.xy, N.z);
          nrm = normalize(tx.zyx * w.x + ty.xzy * w.y + tz.xyz * w.z);
          return cx * w.x + cy * w.y + cz * w.z;
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `vec3 rN = normalize(vRockN);
        vec3 nA; vec3 nB;
        vec3 cA = triTex(vLayer.x, 1.0 / vLayer.z, vRockPos, rN, nA);
        // Never one texture's repeat across a body hundreds of metres long (the user, 2026-11-04:
        // "the Drowned One and other titan statues have a tiling, plain, placeholder-like texture" —
        // its moss repeated every few metres and read as an even knit from afar). Two more looks at
        // the same surface, ~5× and ~20× larger, taking over with distance, and broad swathes of
        // light and dark that repeat at nothing near the body's size.
        {
          float rd = distance(vRockPos, cameraPosition);
          float kMid = smoothstep(20.0, 160.0, rd);
          float kFar = smoothstep(180.0, 900.0, rd);
          vec3 nT;
          float macro = triTex(vLayer.x, 1.0 / (vLayer.z * 37.0), vRockPos + 211.0, rN, nT).g;
          if (kMid > 0.01) {
            vec3 n2;
            vec3 c2 = triTex(vLayer.x, 1.0 / (vLayer.z * 4.7), vRockPos + 53.0, rN, n2);
            float k = max(0.8 * kMid, 0.3 * smoothstep(0.35, 0.65, macro));
            cA = mix(cA, c2, k);
            nA = normalize(mix(nA, n2, k));
          }
          if (kFar > 0.01) {
            vec3 n3;
            vec3 c3 = triTex(vLayer.x, 1.0 / (vLayer.z * 21.0), vRockPos + 11.0, rN, n3);
            cA = mix(cA, c3, 0.65 * kFar);
          }
          cA *= 0.7 + 0.6 * smoothstep(0.2, 0.8, macro);
        }
        // Bone that has lain out for ages (the Fallen's ribs and skull read as clean white tubes):
        // its faint cracks and stains drawn out, aged toward ivory, darker and dirtier underneath
        // where it stays shaded and sand-stained.
        if (abs(vLayer.x - 10.0) < 0.5) {
          float bl = dot(cA, vec3(0.333));
          cA = clamp(vec3(bl) + (cA - vec3(bl)) * 1.4 + (bl - 0.66) * 1.6, 0.0, 1.0);
          cA *= vec3(1.02, 0.97, 0.86);
          cA *= mix(1.0, 0.6, smoothstep(0.1, -0.7, rN.y));
        }
        // Metal (the Thimble, the Ring, the Lantern: a layer id with a fraction, 10.3 — the array
        // still samples bone): cast and worn smooth, so none of the bone's cracks (inside the Thimble
        // at golden hour they were black seams down a brass wall). An even ground under the tint, in
        // broad patches of patina, the normal map all but flattened; darker where it faces down.
        if (fract(vLayer.x) > 0.2) {
          vec3 nM;
          float pat = triTex(vLayer.x, 1.0 / (vLayer.z * 9.0), vRockPos + 77.0, rN, nM).g;
          vec3 nM2;
          float fine = triTex(vLayer.x, 1.0 / (vLayer.z * 1.3), vRockPos + 5.0, rN, nM2).g;
          cA = vec3(0.62) * (0.78 + 0.34 * smoothstep(0.3, 0.7, pat) + 0.08 * (fine - 0.5));
          cA *= mix(1.0, 0.62, smoothstep(0.1, -0.7, rN.y));
          nA = normalize(mix(rN, nA, 0.12));
        }
        // Carving worn away (the Colonnade: "carved all over with figures too worn to read" — it was
        // crisp, even wallpaper to the clouds). In broad patches, and more toward the weather side
        // (up), the carved stone gives way to plain worn rock: the relief softened and gone.
        if (abs(vLayer.x - 8.0) < 0.5 || abs(vLayer.x - 9.0) < 0.5) {
          vec3 nE;
          float wear = triTex(vLayer.x, 1.0 / 61.0, vRockPos + 141.0, rN, nE).g;
          vec3 nP;
          vec3 plain = triTex(6.0, 1.0 / 7.0, vRockPos + 9.0, rN, nP) * vec3(1.05, 1.0, 0.92);
          float worn = smoothstep(0.38, 0.62, wear + 0.18 * rN.y);
          cA = mix(cA, mix(plain, vec3(dot(cA, vec3(0.333))), 0.35), worn * 0.85);
          nA = normalize(mix(nA, nP, worn * 0.85));
        }
        // Weathered from the ground up (the user, 2026-11-04: the statues "look like someone placed
        // them there — something that has existed for a while, the environment would have grown round
        // it"). A damp band climbing a ragged height off the land — taller on taller things — dark and
        // mottled, with moss in it in green lands and wind-blown dust where the ground is sand.
        if (vAbove.x < 1e3) {
          vec3 nW;
          float wn = triTex(vLayer.x, 1.0 / 23.0, vRockPos + 91.0, rN, nW).g;
          // (Taller things gather more: a boulder a metre or two, a 400 m statue tens of metres.)
          float creep = clamp(vAbove.y * 0.08, 1.5, 34.0) * (0.55 + 0.9 * smoothstep(0.25, 0.75, wn));
          float band = 1.0 - smoothstep(creep * 0.55, creep, vAbove.x);
          // Vines and runs of moss climbing higher in narrow ragged streaks (vertical: stretched in y).
          vec3 nV;
          float vine = triTex(vLayer.x, 1.0, vec3(vRockPos.x * 0.35, vRockPos.y * 0.02, vRockPos.z * 0.35) + 3.0, vec3(rN.x, 0.0, rN.z) + 1e-3, nV).g;
          float vines = smoothstep(0.62, 0.72, vine) * (1.0 - smoothstep(creep * 1.2, creep * 2.6, vAbove.x)) * (1.0 - abs(rN.y));
          // (Not on cast metal: inside the Thimble the vines' narrow streaks read as scratches down the brass.)
          if (fract(vLayer.x) > 0.2) vines = 0.0;
          band = max(band, vines * 0.9);
          if (band > 0.001) {
            // (Bone on bone — the Flute on its beach — dusty too: a green damp line along its foot.)
            bool dusty = abs(vLayer.y - 4.0) < 0.5 || abs(vLayer.y - 10.0) < 0.5;
            vec3 damp = dusty ? vec3(0.93, 0.82, 0.62) : vec3(0.5, 0.56, 0.4);
            vec3 nM;
            vec3 mossC = triTex(13.0, 1.0 / 2.5, vRockPos, rN, nM);
            vec3 grown = dusty ? cA * damp : mix(cA * vec3(0.62, 0.66, 0.55), mossC * vec3(0.85, 0.95, 0.8), smoothstep(0.3, 0.7, wn) * 0.75);
            cA = mix(cA, grown, band);
          }
          // Earth heaped against the foot (Q45): the ground's own soil and turf banked up the stone,
          // a ragged line — a hand's breadth on a boulder, a few metres on a colossus. In sand,
          // drifted sand.
          // (Only against faces steep enough to bank earth on, and never metres of it: a figure lying
          // on its back is low all over — the first try, 5 m on any face, buried the Drowned One's
          // whole body in dirt.)
          float heap = clamp(vAbove.y * 0.008, 0.3, 2.5) * (0.5 + 1.0 * smoothstep(0.2, 0.8, wn));
          float soil = (1.0 - smoothstep(heap * 0.55, heap, vAbove.x)) * (1.0 - smoothstep(0.3, 0.7, rN.y)) * uRockSoil;
          // (Not on bark: a giant tree's roots heap their own "ground" in 6 m cells, and the earth banked
          // against it came out as straight-edged blocks of soil over the bark — tour review, 2026-11-07.
          // A tree stands in its own litter; the moss band already greens its foot.)
          if (abs(vLayer.x - 11.0) < 0.5) soil = 0.0;
          if (soil > 0.001) {
            bool boneOnBone = abs(vLayer.y - 10.0) < 0.5;
            bool sandy = abs(vLayer.y - 4.0) < 0.5 || boneOnBone;
            vec3 nG;
            vec3 ground = triTex(boneOnBone ? 4.0 : vLayer.y, 1.0 / 3.2, vRockPos, rN, nG);
            vec3 nE2;
            vec3 mud = triTex(3.0, 1.0 / 2.0, vRockPos + 53.0, rN, nE2);
            vec3 groundT = vLayer.y < 2.5 ? ground * vec3(0.8, 1.15, 0.7) : ground;
            vec3 earth = sandy ? groundT : mix(mud * 0.9, groundT, smoothstep(0.35, 0.75, wn));
            cA = mix(cA, earth, soil);
            nA = normalize(mix(nA, nG, soil * 0.7));
          }
        }
        vec3 cB = triTex(vLayer.y, 1.0 / 3.2, vRockPos, rN, nB);
        // Moss, leaf litter or sand on the faces that look up — in patches, the
        // stone showing through (a big flat top must not read as one green sheet).
        vec3 nTmp;
        float patchy = triTex(vLayer.x, 1.0 / (vLayer.z * 6.0), vRockPos + 17.0, rN, nTmp).g;
        // (Snow: its patches from its own texture, not the side's — on dark bark the side's was ~0.2 and the
        // Snowshoe stood bare in a snowstorm; and it clings to steeper faces than moss does.)
        bool snowTop = abs(vLayer.y - 7.0) < 0.5;
        if (snowTop) patchy = triTex(vLayer.y, 1.0 / (vLayer.z * 6.0), vRockPos + 17.0, rN, nTmp).g;
        float topT = smoothstep(snowTop ? 0.35 : 0.55, snowTop ? 0.65 : 0.8, rN.y + 0.15 * (cA.r - 0.3)) * smoothstep(0.25, 0.55, patchy + 0.12);
        // Ground layers on top get the ground's green; generated moss is coloured already.
        // (Green only for the grassy layers — grass, dry grass, forest litter: the Fallen's skull wore
        // its drifted sand as a lemon-green smear. Sand and snow keep their own colour.)
        // (And bone on bone — the Flute, the feathers' quills — weathers pale, not green: the Flute's top
        // on the beach read as moss, 2026-11-22.)
        vec3 topTint = vLayer.y < 2.5 ? vec3(0.8, 1.15, 0.7) : (vLayer.y < 7.5 || abs(vLayer.y - 10.0) < 0.5) ? vec3(1.0, 0.97, 0.9) : vec3(0.72, 0.8, 0.66);
        // The moss's repeat (QA cycle 7: on the Drowned One, 200 m long, its 3.2 m tile read as one
        // even knit from a few hundred metres). A second look at ~17 m, taking over with distance,
        // and broad lighter/darker swathes — only where there is moss.
        if (topT > 0.01) {
          float rd = distance(vRockPos, cameraPosition);
          vec3 nB2;
          vec3 cB2 = triTex(vLayer.y, 1.0 / 17.0, vRockPos + 31.0, rN, nB2);
          float k2 = max(0.85 * smoothstep(30.0, 220.0, rd), 0.35 * smoothstep(0.3, 0.7, patchy));
          cB = mix(cB, cB2, k2);
          nB = normalize(mix(nB, nB2, k2));
          vec3 nS;
          float swath = triTex(vLayer.y, 1.0 / 90.0, vRockPos + 7.0, rN, nS).g;
          cB *= 0.72 + 0.56 * smoothstep(0.2, 0.8, swath);
        }
        diffuseColor.rgb = mix(cA, cB * topTint, topT) * vColor.rgb;
        rockN = normalize(mix(nA, nB, topT));`,
      )
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize((viewMatrix * vec4(rockN, 0.0)).xyz);')
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.indirectDiffuse += diffuseColor.rgb * uRockBounce * smoothstep(0.15, -0.85, rockN.y);')
    // The colossi and the giant trees (their own copy): in thick weather they stay a darker shape in
    // the murk, as the walking giants do (titan.ts), not a flat card of the air's colour — the
    // Sentinel in a storm was the grey of the fog round it. Past a few km they still go.
    if (giant)
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
        #ifdef USE_FOG
        gl_FragColor.rgb -= fogColor * fogFactor * 0.34 * (1.0 - smoothstep(1800.0, 4500.0, fogDist));
        #endif`,
      )
  }
  return mat
}

// --- the set --------------------------------------------------------------------

const BUILD_R = 1700
const DROP_R = 2300

/** Past this a big colossus shows its coarse twin (metres). Far jobs' ids are offset by FAR_ID. */
const LOD_R = 1600
const FAR_ID = 1_000_000

export class Rocks {
  private readonly farWaiting: Formation[] = []
  readonly group = new THREE.Group()
  readonly formations: Formation[] = []
  private readonly material: THREE.MeshStandardMaterial
  /** The colossi's and giant trees' copy (it keeps them dark in thick weather). */
  private readonly giantMaterial: THREE.MeshStandardMaterial
  private readonly textures: TerrainTextures
  /** A small pool of meshing workers; each takes one formation at a time. */
  private readonly workers: Worker[] = []
  private readonly idle: Worker[] = []
  private readonly waiting: Formation[] = []
  /** Meshes built so far (tools wait on it). */
  built = 0

  constructor(
    private readonly terrain: Terrain,
    private readonly seed: number,
    textures: TerrainTextures,
    /** Somewhere a formation must not stand (lakes, the start). */
    keepClear: (x: number, z: number, r: number) => boolean,
  ) {
    this.material = rockMaterial(textures, undefined, true)
    this.giantMaterial = rockMaterial(textures, undefined, true, true)
    this.textures = textures
    const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1))
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL('./rocks-worker.ts', import.meta.url), { type: 'module' })
      w.onmessage = (e: MessageEvent<{ id: number; mesh: RockMesh }>) => {
        this.idle.push(w)
        this.receive(e.data.id, e.data.mesh)
      }
      this.workers.push(w)
      this.idle.push(w)
    }
    const rand = mulberry32(seed ^ 0x40c45)
    const regions = terrain.base.regions
    for (const land of Object.keys(PLAN) as RegionName[]) {
      for (const [kind, count] of PLAN[land]) {
        let placed = 0
        for (let tries = 0; tries < count * 60 && placed < count; tries++) {
          const a = rand() * Math.PI * 2
          const d = (land === 'valley' ? 250 + rand() * 650 : 700 + rand() * 2000) * SPREAD
          const x = Math.cos(a) * d
          const z = Math.sin(a) * d
          if (regions.name(x, z) !== land) continue
          const fseed = (rand() * 4294967296) >>> 0
          const made = make(kind, fseed, seed)
          const r = Math.max(made.hx, made.hz)
          if (!keepClear(x, z, r) || this.formations.some((f) => Math.hypot(f.x - x, f.z - z) < Math.max(f.hx, f.hz) + r + 30)) continue
          // On ground level enough for its footprint (it sits on the lowest point).
          let lo = Infinity
          let hi = -Infinity
          for (let k = 0; k < 8; k++) {
            const h = terrain.heightAt(x + Math.cos(k * 0.785) * r * 0.7, z + Math.sin(k * 0.785) * r * 0.7)
            lo = Math.min(lo, h)
            hi = Math.max(hi, h)
          }
          if (hi - lo > Math.max(6, r * 0.35)) continue
          const rot = rand() * Math.PI * 2
          const layers: [number, number] = [land === 'desert' ? LAYER.redrock : LAYER.rock, land === 'desert' ? LAYER.sand : land === 'forest' ? LAYER.forest : LAYER.grass]
          this.formations.push({ id: this.formations.length, kind, seed: fseed, x, y: lo, z, rot, cos: Math.cos(rot), sin: Math.sin(rot), ...made, land, mesh: null, queued: false, res: 64, always: false, layers, scale: 9, tint: [1.15, 1.25, 1.4], float: null })
          placed++
        }
      }
    }
  }

  /** The field in world space (rotated, translated). */
  sdf(f: Formation, x: number, y: number, z: number): number {
    const dx = x - f.x
    const dz = z - f.z
    return f.field(dx * f.cos - dz * f.sin, y - f.y, dx * f.sin + dz * f.cos)
  }

  /**
   * Add one of the colossi (hand-placed). It is meshed at once (before any
   * rock) and kept whatever the distance; unless it floats, it is solid.
   */
  addColossus(p: ColossusPlacement): void {
    const made = make(p.kind, p.seed, this.seed)
    let y = p.y
    if (y === undefined) {
      const r = Math.min(Math.max(made.hx, made.hz), 160)
      let lo = this.terrain.heightAt(p.x, p.z)
      for (let k = 0; k < 12; k++) lo = Math.min(lo, this.terrain.heightAt(p.x + Math.cos(k * 0.524) * r * 0.6, p.z + Math.sin(k * 0.524) * r * 0.6))
      y = lo - (p.sink ?? 0)
    }
    this.formations.push({
      id: this.formations.length,
      kind: p.kind,
      seed: p.seed,
      x: p.x,
      y,
      z: p.z,
      rot: p.rot,
      cos: Math.cos(p.rot),
      sin: Math.sin(p.rot),
      ...made,
      land: this.terrain.base.regions.name(p.x, p.z),
      mesh: null,
      queued: false,
      res: p.res ?? 110,
      always: true,
      layers: p.layers,
      scale: p.scale ?? 12,
      tint: p.tint ?? [1, 1, 1],
      float: p.float ?? null,
    })
  }

  /**
   * A built colossus (architecture: pillars, stairs, gates): its own crisp
   * geometry (local, y up from `y`), and an exact field for collision.
   */
  addBuilt(shape: Shape, geometry: THREE.BufferGeometry, p: { x: number; y: number; z: number; rot: number; layers: [number, number]; scale: number; tint?: [number, number, number]; occlusion?: Parameters<typeof rockMaterial>[1] }): void {
    const n = geometry.getAttribute('position').count
    const tint = p.tint ?? [1, 1, 1]
    const col = new Float32Array(n * 3)
    const layer = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) {
      col.set(tint, i * 3)
      layer.set([p.layers[0], p.layers[1], p.scale], i * 3)
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(col, 3))
    geometry.setAttribute('aLayer', new THREE.BufferAttribute(layer, 3))
    // Weathered from the ground up too (the Colonnade's pillars stood spotless to the clouds): each
    // point's height above the land under it, and how tall the work is.
    {
      const pos = geometry.getAttribute('position')
      geometry.computeBoundingBox()
      const bb = geometry.boundingBox!
      const tall = Math.max(1, bb.max.y - bb.min.y)
      const c = Math.cos(p.rot)
      const sn = Math.sin(p.rot)
      const above = new Float32Array(n * 2)
      // The land's height on a 1 m grid under the work, each corner sampled once and eased between
      // (per vertex it was ~85k samples for the lantern paths' posts alone: 90 ms of the start).
      const corner = new Map<number, number>()
      const H = (ix: number, iz: number): number => {
        const k = (ix + 32768) * 65536 + (iz + 32768)
        let h = corner.get(k)
        if (h === undefined) corner.set(k, (h = this.terrain.heightAt(ix, iz)))
        return h
      }
      for (let i = 0; i < n; i++) {
        const lx = pos.getX(i)
        const lz = pos.getZ(i)
        const wx = p.x + lx * c + lz * sn
        const wz = p.z - lx * sn + lz * c
        const ix = Math.floor(wx)
        const iz = Math.floor(wz)
        const fx = wx - ix
        const fz = wz - iz
        const land = (H(ix, iz) * (1 - fx) + H(ix + 1, iz) * fx) * (1 - fz) + (H(ix, iz + 1) * (1 - fx) + H(ix + 1, iz + 1) * fx) * fz
        above[i * 2] = p.y + pos.getY(i) - land
        above[i * 2 + 1] = tall
      }
      geometry.setAttribute('aAbove', new THREE.BufferAttribute(above, 2))
    }
    geometry.computeBoundingSphere()
    const mesh = new THREE.Mesh(geometry, p.occlusion ? rockMaterial(this.textures, p.occlusion, true) : this.material)
    mesh.position.set(p.x, p.y, p.z)
    mesh.rotation.y = p.rot
    // (Placed once: no matrix recomputed every frame. ~2,100 objects did, most never moving.)
    mesh.matrixAutoUpdate = false
    mesh.updateMatrix()
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.name = 'colossus-built'
    this.group.add(mesh)
    this.formations.push({
      id: this.formations.length,
      kind: 'built',
      seed: 0,
      x: p.x,
      y: p.y,
      z: p.z,
      rot: p.rot,
      cos: Math.cos(p.rot),
      sin: Math.sin(p.rot),
      ...shape,
      land: this.terrain.base.regions.name(p.x, p.z),
      mesh,
      queued: false,
      res: 0,
      always: true,
      layers: p.layers,
      scale: p.scale,
      tint,
      float: null,
    })
  }

  /** Floating colossi bob and turn. */
  animate(t: number): void {
    for (const f of this.formations) {
      if (!f.float || !f.mesh) continue
      f.mesh.position.y = f.y + Math.sin(t * 0.13 + f.float.phase) * f.float.amp
      f.mesh.rotation.y = f.rot + t * f.float.spin
      f.mesh.updateMatrix()
      if (f.far) {
        f.far.position.y = f.mesh.position.y
        f.far.rotation.y = f.mesh.rotation.y
        f.far.updateMatrix()
      }
    }
  }

  /** Mesh formations coming near (in the worker, nearest first); drop far ones. */
  update(cam: THREE.Vector3, fov = 58): void {
    // A built work under ~2 px across (at DPR 2; 58°) is not drawn: the acorns, shells and lantern
    // posts round the giant trees were 9,600-vertex meshes drawn 8-10 km off, a third of a pixel
    // each — 40 draw calls a pass from the Dune Sea, 2026-11-18. By layer mask, not `visible`,
    // so what is hidden on purpose stays hidden. (A narrower lens, zoomed, sees smaller.)
    const minRatio = (1 / 1500) * (Math.tan(THREE.MathUtils.degToRad(fov) / 2) / Math.tan(THREE.MathUtils.degToRad(29)))
    for (const f of this.formations) {
      if (f.kind === 'built' && f.mesh) {
        const m = f.mesh
        const bs = m.geometry.boundingSphere!
        _c.copy(bs.center).applyMatrix4(m.matrixWorld)
        const small = bs.radius < minRatio * _c.distanceTo(cam)
        if (small && f.culled === undefined) {
          f.culled = m.layers.mask
          m.layers.mask = 0
        } else if (!small && f.culled !== undefined) {
          m.layers.mask = f.culled
          f.culled = undefined
        }
        continue
      }
      const d = Math.hypot(f.x - cam.x, f.z - cam.z)
      // A big colossus seen from afar: its coarse twin (built first — it is quick), the
      // detailed mesh only within LOD_R. (At 2 km a 200-cell mesh was ~half a million
      // triangles for a few hundred pixels.)
      if (f.always && f.res >= 100) {
        if (f.far === undefined) f.far = null
        if (!f.far && !f.farQueued) {
          f.farQueued = true
          this.farWaiting.push(f)
        }
        const useFar = !!f.far && (d > LOD_R || !f.mesh)
        if (f.mesh) f.mesh.visible = !useFar
        if (f.far) {
          // Up close the coarse twin still has a job: it casts the shadow, drawn only into the
          // shadow map (layer 2), while the detailed mesh is seen and casts nothing. (A giant
          // tree's trunk or a colossus near you was half a million triangles in the shadow pass.)
          f.far.visible = true
          const shadowOnly = !useFar
          f.far.layers.set(shadowOnly ? 2 : 0)
          f.far.castShadow = shadowOnly
          if (f.mesh) f.mesh.castShadow = !shadowOnly
        }
      }
      if ((d < BUILD_R || f.always) && !f.mesh && !f.queued) {
        f.queued = true
        this.waiting.push(f)
      } else if (d > DROP_R && f.mesh && !f.always) {
        this.group.remove(f.mesh)
        f.mesh.geometry.dispose()
        f.mesh = null
      }
    }
    while (this.idle.length && this.farWaiting.length) {
      const f = this.farWaiting.pop()!
      this.idle.pop()!.postMessage({ id: f.id + FAR_ID, kind: f.kind, seed: f.seed, worldSeed: this.seed, res: Math.max(48, Math.round(f.res * 0.34)) })
    }
    if (!this.idle.length || !this.waiting.length) return
    // The colossi first (they are seen from everywhere), then the nearest rock.
    const key = (f: Formation) => (f.always ? -1e9 : 0) + Math.hypot(f.x - cam.x, f.z - cam.z)
    this.waiting.sort((a, b) => key(b) - key(a))
    while (this.idle.length && this.waiting.length) {
      const f = this.waiting.pop()!
      this.idle.pop()!.postMessage({ id: f.id, kind: f.kind, seed: f.seed, worldSeed: this.seed, res: f.res })
    }
  }

  /** Nothing left to mesh near the camera. */
  get settled(): boolean {
    return this.idle.length === this.workers.length && this.waiting.length === 0 && this.farWaiting.length === 0
  }

  private receive(id: number, m: RockMesh): void {
    const far = id >= FAR_ID
    const f = this.formations[far ? id - FAR_ID : id]
    if (far) f.farQueued = false
    else f.queued = false
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(m.position, 3))
    g.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3))
    const col = new Float32Array(m.ao.length * 3)
    const layer = new Float32Array(m.ao.length * 3)
    const [tr, tg, tb] = f.tint
    const contact = f.float ? null : this.groundContact(f, m.position, m.normal)
    for (let i = 0; i < m.ao.length; i++) {
      const ao = m.ao[i] * (contact ? contact[i] : 1)
      col.set([ao * tr, ao * tg, ao * tb], i * 3)
      layer.set([f.layers[0], f.layers[1], f.scale], i * 3)
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3))
    g.setAttribute('aLayer', new THREE.BufferAttribute(layer, 3))
    // How high each point stands above the land: weathering climbs from the ground (rocks shader).
    // [height above ground (m), how tall the formation is (m)]
    {
      const above = new Float32Array(m.ao.length * 2)
      const tall = Math.max(1, f.cy + f.hy)
      for (let i = 0; i < m.ao.length; i++) {
        above[i * 2] = contact ? this.lastAbove[i] : 1e4
        above[i * 2 + 1] = tall
      }
      g.setAttribute('aAbove', new THREE.BufferAttribute(above, 2))
    }
    g.setIndex(new THREE.BufferAttribute(m.index, 1))
    g.computeBoundingSphere()
    const mesh = new THREE.Mesh(g, f.always ? this.giantMaterial : this.material)
    mesh.position.set(f.x, f.y, f.z)
    mesh.rotation.y = f.rot
    // (Placed once; the floating ones' bob and turn update theirs in animate.)
    mesh.matrixAutoUpdate = false
    mesh.updateMatrix()
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.name = `rock-${f.kind}${far ? '-far' : ''}`
    if (far) {
      f.far = mesh
      // (Only seen from afar: it need not cast the near shadows.)
      mesh.castShadow = false
      this.group.add(mesh)
      return
    }
    f.mesh = mesh
    this.group.add(mesh)
    this.built++
  }

  /**
   * Where the stone meets the ground it darkens (user: "the corners where pillars or wall
   * meet floor are not darker… like real life would be"): per vertex, 0.5 at the grass
   * line rising to 1 a few metres above it. The ground is sampled on a coarse grid over the
   * formation and read back bilinearly (one lookup per vertex would be a hitch on a colossus).
   */
  /** Height of each vertex above the land (m), from the last groundContact() call. */
  private lastAbove: Float32Array = new Float32Array(0)

  private groundContact(f: Formation, pos: Float32Array, nrm?: Float32Array): Float32Array {
    const n = pos.length / 3
    const out = new Float32Array(n)
    this.lastAbove = new Float32Array(n)
    const c = Math.cos(f.rot)
    const sn = Math.sin(f.rot)
    const wx = new Float32Array(n)
    const wz = new Float32Array(n)
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
    for (let i = 0; i < n; i++) {
      const lx = pos[i * 3]
      const lz = pos[i * 3 + 2]
      // (Object rotation about y: x' = x cos + z sin, z' = −x sin + z cos.)
      wx[i] = f.x + lx * c + lz * sn
      wz[i] = f.z - lx * sn + lz * c
      x0 = Math.min(x0, wx[i]); x1 = Math.max(x1, wx[i])
      z0 = Math.min(z0, wz[i]); z1 = Math.max(z1, wz[i])
    }
    const G = 24
    const sx = Math.max(1e-3, (x1 - x0) / (G - 1))
    const sz = Math.max(1e-3, (z1 - z0) / (G - 1))
    const grid = new Float32Array(G * G)
    for (let j = 0; j < G; j++) for (let k = 0; k < G; k++) grid[j * G + k] = this.terrain.heightAt(x0 + k * sx, z0 + j * sz)
    const reach = 2.2 + 0.012 * Math.max(x1 - x0, z1 - z0)
    for (let i = 0; i < n; i++) {
      const u = Math.min(G - 1.001, (wx[i] - x0) / sx)
      const v = Math.min(G - 1.001, (wz[i] - z0) / sz)
      const k = Math.floor(u)
      const j = Math.floor(v)
      const fu = u - k
      const fv = v - j
      const a = grid[j * G + k], b = grid[j * G + k + 1], cc = grid[(j + 1) * G + k], d = grid[(j + 1) * G + k + 1]
      const ground = (a + (b - a) * fu) * (1 - fv) + (cc + (d - cc) * fu) * fv
      const above = f.y + pos[i * 3 + 1] - ground
      this.lastAbove[i] = above
      const t = Math.min(1, Math.max(0, above / reach))
      out[i] = 0.5 + 0.5 * t * t * (3 - 2 * t)
    }
    // The ground a statue stands on may be its own: a plinth, a mound of moss and earth it was made
    // with, tens of metres above the land (the Sentinel's foot is ~20 m up). For the weathering the
    // height that counts is above the highest flat ground under each point — the land, or the
    // statue's own upward-facing surfaces in its lower quarter.
    if (nrm) {
      const C = 6
      const cells = new Map<number, number[]>()
      const tall = Math.max(1, f.cy + f.hy)
      for (let i = 0; i < n; i++) {
        if (nrm[i * 3 + 1] < 0.72 || this.lastAbove[i] < -0.5 || this.lastAbove[i] > tall * 0.25) continue
        const k = Math.floor(wx[i] / C) * 100003 + Math.floor(wz[i] / C)
        const y = f.y + pos[i * 3 + 1]
        const list = cells.get(k)
        if (!list) cells.set(k, [y])
        else if (list.every((v) => Math.abs(v - y) > 2)) list.push(y)
      }
      for (let i = 0; i < n; i++) {
        const y = f.y + pos[i * 3 + 1]
        const cx = Math.floor(wx[i] / C)
        const cz = Math.floor(wz[i] / C)
        let best = -Infinity
        for (let dz = -1; dz <= 1; dz++)
          for (let dx = -1; dx <= 1; dx++) {
            const list = cells.get((cx + dx) * 100003 + cz + dz)
            if (list) for (const v of list) if (v <= y + 0.3 && v > best) best = v
          }
        if (best > -Infinity) this.lastAbove[i] = Math.min(this.lastAbove[i], Math.max(0, y - best))
      }
    }
    return out
  }

  /** Formations near (x, z) within `r`. */
  // A grid over the formations (256 m cells, each holding every formation whose box, grown by
  // GRID_MARGIN, reaches into it — in formation order), so a point query reads one cell instead of
  // filtering them all: near() and occupies() ran over every formation in the world for each grass
  // blade, each sdfAt, each floor test (~3 ms of every 9 ms grass re-lay at a run; 2026-11-22).
  // Rebuilt when formations are added; they never move in x/z (floaters only bob).
  private readonly grid = new Map<number, Formation[]>()
  private gridN = -1
  private cellOf(x: number, z: number): Formation[] {
    if (this.gridN !== this.formations.length) {
      this.grid.clear()
      for (const f of this.formations) {
        const e = f.hx + f.hz + GRID_MARGIN
        for (let gx = Math.floor((f.x - e) / GRID); gx <= Math.floor((f.x + e) / GRID); gx++)
          for (let gz = Math.floor((f.z - e) / GRID); gz <= Math.floor((f.z + e) / GRID); gz++) {
            const k = (gx + 4096) * 8192 + (gz + 4096)
            let l = this.grid.get(k)
            if (!l) this.grid.set(k, (l = []))
            l.push(f)
          }
      }
      this.gridN = this.formations.length
    }
    return this.grid.get((Math.floor(x / GRID) + 4096) * 8192 + (Math.floor(z / GRID) + 4096)) ?? NONE
  }

  private near(x: number, z: number, r: number): Formation[] {
    // (A stone held still — a chained one, float with no drift — is solid
    // like any other: you can climb it and stand on it.)
    return this.cellOf(x, z).filter((f) => (!f.float || (f.float.amp === 0 && f.float.spin === 0)) && Math.abs(f.x - x) < f.hx + f.hz + r && Math.abs(f.z - z) < f.hx + f.hz + r)
  }

  /**
   * The rock floor under a body at (x, y, z), if a formation's surface lies
   * between `y + reach` and `y - drop` (null if none): a ledge, an arch's
   * top, a cave floor.
   */
  /** Which of them the last floorAt() found the floor on (for what your feet sound like). */
  floorFrom: Formation | null = null

  floorAt(x: number, y: number, z: number, reach = 0.6, drop = 3): number | null {
    // The highest floor of any of them (it returned the first found: a giant tree's bark bulging
    // 1.5 m under a stone slab set against it was "the floor", and you fell through the slab).
    let best: number | null = null
    this.floorFrom = null
    for (const f of this.near(x, z, 2)) {
      if (this.sdf(f, x, y + reach, z) < 0) continue // our head is in rock: not a floor
      for (let t = reach; t >= -drop; t -= 0.2) {
        if (best !== null && y + t + 0.2 <= best) break // (nothing higher to find in this one)
        if (this.sdf(f, x, y + t, z) < 0) {
          // Refine to the surface between this step and the one above.
          let lo = y + t
          let hi = y + t + 0.2
          for (let k = 0; k < 6; k++) {
            const m = (lo + hi) / 2
            if (this.sdf(f, x, m, z) < 0) lo = m
            else hi = m
          }
          if (best === null || hi > best) {
            best = hi
            this.floorFrom = f
          }
          break
        }
      }
    }
    return best
  }

  /**
   * A climbable solid just ahead of `p` (facing `yaw`): the formation and the
   * point where reaching out meets it, or null.
   */
  solidAhead(p: THREE.Vector3, yaw: number): { solid: { sdf(x: number, y: number, z: number): number }; at: THREE.Vector3 } | null {
    const fx = Math.sin(yaw)
    const fz = Math.cos(yaw)
    // Reach out from the chest (outside the rock) until the hand meets the
    // surface: the hold is on the face you are looking at, never inside.
    for (const f of this.near(p.x, p.z, 3)) {
      if (this.sdf(f, p.x, p.y, p.z) <= 0) continue
      for (let t = 0; t <= 2.2; t += 0.1) {
        const x = p.x + fx * t
        const z = p.z + fz * t
        if (this.sdf(f, x, p.y, z) < 0.05) return { solid: { sdf: (a, b, c) => this.sdf(f, a, b, c) }, at: new THREE.Vector3(x, p.y, z) }
      }
    }
    return null
  }

  /** Distance to the nearest solid rock at a point (Infinity when none is near). */
  sdfAt(x: number, y: number, z: number): number {
    let d = Infinity
    for (const f of this.near(x, z, 2)) d = Math.min(d, this.sdf(f, x, y, z))
    return d
  }

  /** The highest solid surface over (x, z) among the formations (null if none is there). */
  topAt(x: number, z: number, floor = -Infinity): number | null {
    let best: number | null = null
    for (const f of this.near(x, z, 1)) {
      let y = f.y + f.cy + f.hy + 2
      // (`floor`: only a top above it matters — the search for a highest point. The march stops half a step
      // under it: the same steps, so the same answer wherever it is above; a column that missed the Sentinel
      // walked its whole height in 0.5 m steps, ~100 ms of the start for its hood.)
      const lo = Math.max(f.y + f.cy - f.hy - 2, floor - 0.5)
      for (; y > lo; y -= 0.5) if (this.sdf(f, x, y, z) < 0) break
      if (y <= lo) continue
      let a = y
      let b = y + 0.5
      for (let k = 0; k < 8; k++) {
        const m = (a + b) / 2
        if (this.sdf(f, x, m, z) < 0) a = m
        else b = m
      }
      if (best === null || b > best) best = b
    }
    return best
  }

  /** Push a body of radius `r` (its centre at `p`) out of any rock. */
  pushOut(p: THREE.Vector3, r = 0.45): boolean {
    let moved = false
    for (const f of this.near(p.x, p.z, r)) {
      const d = this.sdf(f, p.x, p.y, p.z)
      if (d >= r) continue
      const e = 0.15
      let gx = this.sdf(f, p.x + e, p.y, p.z) - this.sdf(f, p.x - e, p.y, p.z)
      let gy = this.sdf(f, p.x, p.y + e, p.z) - this.sdf(f, p.x, p.y - e, p.z)
      let gz = this.sdf(f, p.x, p.y, p.z + e) - this.sdf(f, p.x, p.y, p.z - e)
      const gl = Math.hypot(gx, gy, gz) || 1
      gx /= gl
      gy /= gl
      gz /= gl
      p.x += gx * (r - d)
      p.y += gy * (r - d)
      p.z += gz * (r - d)
      moved = true
    }
    return moved
  }

  /** Is (x, z) under or inside a formation's footprint (plants keep off)? */
  occupies(x: number, z: number): boolean {
    // (The ground here asked once, not once a formation near: the same number each time — ~33 MB of
    // garbage in 15 s walking the Grove, the wood asking for every plant it places; 2026-12-21.)
    let gy = NaN
    for (const f of this.cellOf(x, z)) {
      if (f.float) continue
      // Cheap reject, then the field itself near the ground.
      if (Math.abs(f.x - x) > f.hx + f.hz || Math.abs(f.z - z) > f.hx + f.hz) continue
      if (!f.always && Math.hypot(f.x - x, f.z - z) < Math.max(f.hx, f.hz) * 0.75) return true
      // (A fallen giant keeps the wood off it by more: the crowns of trees beside it hung over and
      // read as trees growing through the trunk.)
      if (!f.always) continue
      if (gy !== gy) gy = this.terrain.heightAt(x, z)
      if (this.sdf(f, x, gy + 2, z) < (f.kind === 'log' ? 16 : 3)) return true
    }
    return false
  }
}

const _c = new THREE.Vector3()
/** The formations' grid: cell size (m), and how far past a box it is entered (near()'s largest r). */
const GRID = 256
const GRID_MARGIN = 4
const NONE: Formation[] = []
