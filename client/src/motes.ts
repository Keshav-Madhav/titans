// The air itself, per land (CHECKLIST A1: "dust in the Dune Sea, mist in the
// Wood"): a box of tiny things drifting round the camera, wrapped so it never
// runs out, one draw call.
//
//   sand     — the Dune Sea: fine grit streaming low with the wind
//   spores   — the Old Wood: slow motes hanging in the light
//   seeds    — the Green: a few seed tufts carried along on the breeze
//   drifts   — the Dune Sea again: soft low sheets of blown sand racing over it
//   leaves   — the Old Wood: a few leaves coming down, tumbling, carried by the wind
//   darters  — the Mire: dragonflies darting low over it by day, hover and dash
//
// All of them light up when they are between you and the sun (forward
// scattering), which is most of the look: dust only shows against the light.

import * as THREE from 'three'
import { mulberry32 } from '@titans/shared'

const _want = new THREE.Vector4()

const COUNTS = [1400, 700, 320, 300, 420, 140]
/** The box round the camera (metres): wide, and lower than it is wide. */
const BOX = new THREE.Vector3(56, 22, 56)

const vert = /* glsl */ `
attribute vec4 aSeed;
attribute float aKind;
uniform vec3 uCam;
uniform vec3 uBox;
uniform float uTime;
uniform vec4 uDensity;
/** x: the Mire's dragonflies. */
uniform vec4 uDensity2;
uniform vec3 uWind;
uniform float uWindK;
uniform vec3 uSun;
uniform vec3 uSunCol;
uniform vec3 uAmb;
uniform float uPx;
/** The ground under the camera, relative to it. */
uniform float uFloor;
varying vec4 vCol;
/** A leaf: x 1 for one, y its turn on screen, z how edge-on it is as it tumbles. */
varying vec3 vLeaf;

void main() {
  int k = int(aKind + 0.5);
  vLeaf = vec3(0.0);
  float dens = k == 0 || k == 3 ? uDensity.x : k == 1 ? uDensity.y : k == 4 ? uDensity.w : k == 5 ? uDensity2.x : uDensity.z;
  if (aSeed.w >= dens) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  float t = uTime;
  float s = aSeed.w * 61.0;
  vec3 drift;
  vec3 base;
  float size;
  if (k == 0) {
    // Grit: fast along the wind, skipping a little.
    drift = uWind * t * (3.0 + 12.0 * uWindK) * (0.7 + 0.6 * aSeed.x) + vec3(0.0, 0.35 * sin(t * 3.1 + s), 0.0);
    // (Sand-coloured: darker, against a bright cliff a layer of it read as rows of dark dashes.)
    base = vec3(0.86, 0.72, 0.52);
    size = 0.06;
  } else if (k == 1) {
    // Spores: hang, turn slowly, rise a little.
    drift = vec3(2.0 * sin(t * 0.13 + s), 1.4 * sin(t * 0.21 + s * 1.7) + t * 0.06, 2.0 * cos(t * 0.11 + s * 2.3)) + uWind * t * 0.35;
    base = vec3(1.0, 0.93, 0.78);
    size = 0.05;
  } else if (k == 2) {
    // Seed tufts: carried along, bobbing.
    drift = uWind * t * (1.4 + 3.0 * uWindK) + vec3(1.2 * sin(t * 0.5 + s), 0.8 * sin(t * 0.37 + s * 1.3), 1.2 * cos(t * 0.43 + s * 0.7));
    base = vec3(1.0, 0.98, 0.94);
    size = 0.2;
  } else if (k == 3) {
    // A sheet of blown sand: big, faint, fast, hugging the ground.
    drift = uWind * t * (4.0 + 18.0 * uWindK) * (0.8 + 0.4 * aSeed.x);
    base = vec3(0.88, 0.74, 0.56);
    size = 2.6 + 2.0 * aSeed.y;
  } else if (k == 5) {
    // A dragonfly: hovers, then dashes to the next spot a few metres off, low over the ground.
    float seg = floor(t * (0.7 + 0.5 * aSeed.y) + s);
    float f = fract(t * (0.7 + 0.5 * aSeed.y) + s);
    vec3 h0 = vec3(fract(sin(seg * 12.9898 + s) * 43758.5), fract(sin(seg * 78.233 + s) * 12345.6), fract(sin(seg * 37.719 + s) * 24680.1)) - 0.5;
    vec3 h1 = vec3(fract(sin((seg + 1.0) * 12.9898 + s) * 43758.5), fract(sin((seg + 1.0) * 78.233 + s) * 12345.6), fract(sin((seg + 1.0) * 37.719 + s) * 24680.1)) - 0.5;
    drift = mix(h0, h1, smoothstep(0.0, 0.22, f)) * vec3(7.0, 1.2, 7.0) + vec3(0.0, 0.08 * sin(t * 31.0 + s), 0.0);
    base = mix(vec3(0.15, 0.55, 0.65), vec3(0.35, 0.7, 0.3), aSeed.y);
    // (Larger than life, as the leaves are: at their true size you saw one in a minute.)
    size = 0.34;
    vLeaf = vec3(1.0, 0.6 + 0.4 * aSeed.x, 0.18);
  } else {
    // A leaf coming down: falling slowly, swinging side to side as it goes, carried by the wind.
    float sw = sin(t * (0.9 + 0.5 * aSeed.y) + s);
    drift = vec3(1.6 * sw, -t * (0.7 + 0.5 * aSeed.x), 1.1 * cos(t * 0.8 + s * 1.3)) + uWind * t * (0.6 + 2.2 * uWindK);
    // Autumn in the wood: gold, rust and a few still green.
    // (Larger than life and bright: at a leaf's true size they were a few dark pixels in the dim wood.)
    base = aSeed.y < 0.45 ? vec3(1.0, 0.72, 0.26) : aSeed.y < 0.8 ? vec3(0.86, 0.42, 0.16) : vec3(0.62, 0.72, 0.26);
    size = 0.3 + 0.12 * aSeed.x;
    vLeaf = vec3(1.0, t * (1.2 + aSeed.x) + s, abs(sin(t * (2.1 + aSeed.y) + s * 3.0)));
  }
  vec3 rel = mod(aSeed.xyz * uBox + drift - uCam + 0.5 * uBox, uBox) - 0.5 * uBox;
  // Grit and flies keep low: a layer a few metres deep lying on the ground.
  if (k == 0) rel.y = uFloor + (rel.y / uBox.y + 0.5) * (rel.y / uBox.y + 0.5) * 5.0;
  if (k == 3) rel.y = uFloor + 0.3 + (rel.y / uBox.y + 0.5) * 1.1;
  if (k == 5) rel.y = uFloor + 0.5 + (rel.y / uBox.y + 0.5) * 1.6 + drift.y;
  vec4 mv = viewMatrix * vec4(uCam + rel, 1.0);
  gl_Position = projectionMatrix * mv;
  float d = length(rel);
  // Gone near the edge of the box (so it never shows) and right at the lens.
  float fade = (1.0 - smoothstep(0.28 * uBox.x, 0.5 * uBox.x, d)) * smoothstep(k == 3 ? 3.0 : 0.6, k == 3 ? 9.0 : 2.2, d);
  float px = size * uPx / max(-mv.z, 0.1);
  // Smaller than a pixel: draw a pixel, fainter, so they do not crawl.
  float a = fade * min(1.0, px * px);
  // (A speck of dust or a spore a few metres off is already tens of pixels: past ~24 px it fades out, by
  // 64 gone — one drifting past the lens was a big soft grey disc on the grass, golden tour 1126g spot 6.
  // Leaves and dragonflies are meant to be seen; they keep their size.)
  if (k != 4 && k != 5) a *= 1.0 - smoothstep(24.0, 64.0, px);
  gl_PointSize = clamp(px, 1.0, 256.0);
  // Lit by the sun from the side, and far brighter between you and it
  // (forward scattering: dust only really shows against the light).
  float g = max(dot(normalize(rel), uSun), 0.0);
  float glow = 0.55 + 0.9 * pow(g, 3.0) + 3.0 * pow(g, 24.0);
  vec3 col = base * (uAmb + uSunCol * glow);
  if (k == 0) {
    // A grain in three turns to the sun as it tumbles: a glint.
    float spin = pow(max(sin(t * (7.0 + 9.0 * aSeed.y) + s * 5.0), 0.0), 18.0) * step(0.66, fract(s));
    col += uSunCol * spin * 2.2;
    // Near you only: farther off the thin layer is seen edge-on, as bands.
    a *= 0.75 * (1.0 - smoothstep(12.0, 24.0, d));
  } else if (k == 3) {
    // A sheet lying low over the sand: seen edge-on it shows, from above you would look down
    // through the whole layer of them at once (looking down at your feet, the dunes went white).
    float steep = abs(rel.y) / max(d, 0.1);
    a *= 0.075 * (1.0 - 0.9 * smoothstep(0.12, 0.45, steep));
  } else if (k == 5) {
    // A dragonfly: a glint of blue-green when the sun catches it.
    a *= 1.0 - smoothstep(10.0, 18.0, d);
    col = base * (uAmb * 1.4 + uSunCol * (0.6 + 1.2 * pow(g, 4.0)));
  } else if (k == 4) {
    // A leaf is solid, lit like the rest (and dimmer: leaves do not glow like dust in the light).
    a *= 0.95;
    col = base * (uAmb * 1.6 + uSunCol * (0.6 + 0.7 * g));
  } else {
    a *= k == 1 ? 0.75 : 0.9;
  }
  vCol = vec4(col, a);
}
`

const frag = /* glsl */ `
varying vec4 vCol;
varying vec3 vLeaf;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float r = length(p);
  if (vLeaf.x > 0.5) {
    // A leaf: an almond shape turning, thinning to a sliver as it tumbles edge-on.
    float c = cos(vLeaf.y);
    float sn = sin(vLeaf.y);
    vec2 q = vec2(c * p.x - sn * p.y, sn * p.x + c * p.y);
    q.y /= 0.12 + 0.88 * vLeaf.z;
    r = length(vec2(q.x * 0.95, q.y * 2.1)) + 0.15 * abs(q.x);
  }
  float a = vCol.a * (1.0 - smoothstep(0.18, 0.5, r));
  if (a < 0.003) discard;
  gl_FragColor = vec4(vCol.rgb, a);
}
`

export interface AirHere {
  /** 0 … 1 of each land where the camera is. */
  desert: number
  forest: number
  open: number
  /** Height of the camera above the ground (m). */
  above: number
  wind: number
  rain: number
  night: number
  /** Under a roof (the Undercroft): no sun on them. */
  indoors: number
  /** 0 … 1 of the Mire. */
  mire?: number
}

export class Motes {
  readonly points: THREE.Points
  private readonly u: Record<string, THREE.IUniform>
  private time = 0
  /** Eased densities (a land's air comes and goes as you walk, never at once). */
  private readonly dens = new THREE.Vector4()
  private readonly dens2 = new THREE.Vector4()

  constructor() {
    const n = COUNTS.reduce((a, b) => a + b, 0)
    const seed = new Float32Array(n * 4)
    const kind = new Float32Array(n)
    const rand = mulberry32(4401)
    let i = 0
    COUNTS.forEach((c, k) => {
      for (let j = 0; j < c; j++, i++) {
        seed.set([rand(), rand(), rand(), rand()], i * 4)
        kind[i] = k
      }
    })
    const g = new THREE.BufferGeometry()
    // Positions are made in the shader; three still wants an attribute to count.
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4))
    g.setAttribute('aKind', new THREE.BufferAttribute(kind, 1))
    this.u = {
      uCam: { value: new THREE.Vector3() },
      uBox: { value: BOX.clone() },
      uTime: { value: 0 },
      uDensity: { value: new THREE.Vector4() },
      uDensity2: { value: new THREE.Vector4() },
      uWind: { value: new THREE.Vector3(1, 0, 0.4).normalize() },
      uWindK: { value: 0 },
      uSun: { value: new THREE.Vector3() },
      uSunCol: { value: new THREE.Color() },
      uAmb: { value: new THREE.Color() },
      uPx: { value: 500 },
      uFloor: { value: -2 },
    }
    const m = new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: vert,
      fragmentShader: frag,
      transparent: true,
      depthWrite: false,
    })
    this.points = new THREE.Points(g, m)
    this.points.frustumCulled = false
    this.points.renderOrder = 3
  }

  /** How many of each kind are showing now (0 … 1), for tools. */
  get density(): THREE.Vector4 {
    return this.dens
  }

  update(dt: number, camera: THREE.PerspectiveCamera, viewH: number, sun: THREE.DirectionalLight, sunDir: THREE.Vector3, fog: THREE.Color, air: AirHere): void {
    this.time += dt
    const low = 1 - THREE.MathUtils.smoothstep(air.above, 6, 40)
    const dry = 1 - air.rain
    const day = 1 - air.night
    const want = _want.set(
      air.desert * low * dry * (0.3 + 0.7 * air.wind),
      air.forest * dry * (0.35 + 0.65 * day) * (1 - 0.6 * air.indoors),
      air.open * (1 - air.desert) * dry * day * (0.4 + 0.6 * air.wind) * 0.8,
      // (Leaves: in the wood, under the trees, by day and in the dusk; more when it blows.)
      air.forest * low * (1 - 0.7 * air.rain) * (0.25 + 0.75 * day) * (0.4 + 0.6 * air.wind) * (1 - air.indoors),
    )
    // A land's air eases in over a few seconds.
    const e = 1 - Math.exp(-dt * 0.6)
    this.dens.lerp(want, e)
    // (Dragonflies: over the Mire, low, in daylight, not in rain or a gale.)
    this.dens2.x += ((air.mire ?? 0) * low * day * dry * (1 - 0.7 * air.wind) - this.dens2.x) * e
    const u = this.u
    u.uTime.value = this.time
    ;(u.uCam.value as THREE.Vector3).copy(camera.position)
    ;(u.uDensity.value as THREE.Vector4).copy(this.dens)
    ;(u.uDensity2.value as THREE.Vector4).copy(this.dens2)
    u.uWindK.value = air.wind
    ;(u.uSun.value as THREE.Vector3).copy(sunDir)
    const sc = u.uSunCol.value as THREE.Color
    sc.copy(sun.color).multiplyScalar((sun.intensity / 3) * day * (1 - air.indoors))
    ;(u.uAmb.value as THREE.Color).copy(fog).multiplyScalar(0.35)
    u.uFloor.value = -air.above
    u.uPx.value = viewH * 0.5 * camera.projectionMatrix.elements[5]
    // (All the kinds: the leaves (w) and the darters were left out, and with nothing else in the air they
    // would not have drawn.)
    this.points.visible = this.dens.x + this.dens.y + this.dens.z + this.dens.w + this.dens2.x > 0.003
  }
}
