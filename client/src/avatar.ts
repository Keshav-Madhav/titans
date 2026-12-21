// The wanderer's body (user, 2026-11-05: "everything is bad about the wanderer except the idea" —
// a free rigged character, heavily customised). Quaternius' Male Ranger outfit (CC0: hood, coat,
// gloved arms, legs, boots — one skinned body on a 65-bone rig, tools/avatar/build.mjs) moved by the
// Universal Animation Library's clips (CC0, same rig), in the wanderer's colours: the red hood, the
// dark hollow where a face would be, a worn brown coat.
//
// Locomotion is not crossfaded clip to clip: idle, walk, jog and sprint play together on one stride
// phase, weighted by speed, so the feet never fall out of step in a blend, and the phase runs at the
// rate the ground goes by (no sliding). Jumps, swimming and the pick-up crossfade over it.

import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

/** The figure's height (m, to the hood's top) — the old wanderer's. */
const HEIGHT = 1.74
const SOURCE_HEIGHT = 1.87
export const AVATAR_SCALE = HEIGHT / SOURCE_HEIGHT

/** Each locomotion clip: how far one cycle carries you (m, at the scale above). */
const STRIDE = { Walk_Loop: 1.55, Jog_Fwd_Loop: 2.7, Sprint_Loop: 4.4 }

export interface AvatarState {
  speed: number
  grounded: boolean
  swimming: boolean
  /** Rising (m/s, + up). */
  vy: number
  /** Not on your feet: what the body is doing instead (each has its clip). */
  mode: 'ground' | 'climb' | 'glide' | 'slide' | 'hang'
  /** Kneeling to take something (0 … 1 of the way through, or −1). */
  take: number
  /** How fast you climb (0 still … 1). */
  climbRate: number
  /** Crouched on foot (C): 0 standing … 1 down. */
  crouch: number
}

const ease = (x: number): number => x * x * (3 - 2 * x)

export class Avatar {
  readonly root = new THREE.Group()
  readonly bones = new Map<string, THREE.Bone>()
  /**
   * Every bone's turn as the clips left it last frame, put back before the clips are applied: the game
   * turns bones after them (the feet on the ground, the climbing pose, a tool in hand), and three writes a
   * bone only when the clips' value for it changes — while the clips held still (kneeling, its clip held;
   * still on a wall) the next frame's turns went on top of the last's, and on a slope the kneeling foot
   * spun through 126° in a fifth of a second (qa: kneel on a 0.27 slope, 2026-12-21). Put back, each
   * frame's turns start from the clips' pose, as when they move.
   */
  private clipPose: Float64Array | null = null
  private poseBones: THREE.Bone[] = []
  private readonly mixer: THREE.AnimationMixer
  private readonly act = new Map<string, THREE.AnimationAction>()
  private phase = 0
  private air = 0
  /** Idle → the stride, eased on its own (see update). */
  private kW = 0
  private wasGrounded = true
  private landT = 1
  private startT = 1
  private swim = 0
  private posedW = 0
  private vS = 0
  private crouchW = 0
  private readonly modeW = { climb: 0, glide: 0, slide: 0, hang: 0 }
  /** The hood's red (the wanderer's cloak material, shared). */
  readonly meshes: THREE.SkinnedMesh[] = []
  /** The hollow in the hood (placed by the wanderer, in its own frame). */
  faceMesh: THREE.Mesh | null = null

  private constructor(scene: THREE.Group, clips: THREE.AnimationClip[], red: THREE.Material) {
    this.root.add(scene)
    scene.scale.setScalar(AVATAR_SCALE)
    scene.traverse((o) => {
      if ((o as THREE.Bone).isBone) this.bones.set(o.name, o as THREE.Bone)
      const m = o as THREE.SkinnedMesh
      if (!m.isSkinnedMesh) return
      m.castShadow = true
      m.receiveShadow = true
      m.frustumCulled = false
      this.meshes.push(m)
      // (No armour: the shoulder plate was the ranger's, not a wanderer's — and the cape caught on it.)
      if (/Pauldron/.test(m.name)) {
        m.visible = false
        return
      }
      m.userData.sourceMaterial = m.material
      if (/Hood/.test(m.name)) m.material = red
      else {
        // The outfit's own colours, pulled toward the wanderer's: a worn, dark, warm brown.
        const mat = (m.material as THREE.MeshStandardMaterial).clone()
        mat.envMapIntensity = 0.6
        m.material = mat
      }
    })
    this.mergeParts()
    // Where a face would be: a dark hollow, deep in the hood.
    const head = this.bones.get('Head')
    if (head) {
      // A hollow, not a ball: the inside of a bowl facing out of the hood, black at its depth and a
      // shade lighter toward its rim (where the hood's lining would catch a little light). A flat
      // black sphere read as a black ball stuck in the hood.
      const g = new THREE.SphereGeometry(0.1, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55)
      g.rotateX(-Math.PI / 2) // (a sphere's top cap, turned so its open side faces +z, out of the hood)
      const pos = g.getAttribute('position')
      const col = new Float32Array(pos.count * 3)
      for (let i = 0; i < pos.count; i++) {
        const depth = THREE.MathUtils.clamp(-pos.getZ(i) / 0.1, 0, 1) // 0 at the rim … 1 deepest
        const c = 0.05 + 0.13 * (1 - depth) ** 2
        col.set([c * 1.1, c * 0.82, c * 0.7], i * 3)
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3))
      const face = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: true }))
      head.add(face)
      this.faceMesh = face
    }
    this.mixer = new THREE.AnimationMixer(scene)
    for (const c of clips) {
      // (Root bone translation would carry the body off its place: the game moves it.)
      c.tracks = c.tracks.filter((t) => !/^root\.position/.test(t.name))
      const a = this.mixer.clipAction(c)
      a.enabled = true
      a.setEffectiveWeight(0)
      a.play()
      this.act.set(c.name, a)
    }
  }

  /**
   * The outfit's parts that share one source material and one skeleton drawn as one skinned mesh:
   * arms, bracers, body, belts, legs and boots were seven draws a pass and seven into the shadow map,
   * each with its own copy of the same material (2026-11-20). Only where the skeletons list the same
   * bones in the same order and bind alike — the skin weights index into that list; anything else
   * is left as it was.
   */
  private mergeParts(): void {
    // (By material and by the set of vertex attributes: the merge needs the same set throughout.)
    const groups = new Map<string, THREE.SkinnedMesh[]>()
    for (const m of this.meshes) {
      if (!m.visible || /Hood/.test(m.name)) continue
      const src = m.userData.sourceMaterial as THREE.Material | undefined
      if (!src) continue
      const key = src.uuid + '|' + Object.keys(m.geometry.attributes).sort().join(',')
      const list = groups.get(key) ?? []
      list.push(m)
      groups.set(key, list)
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue
      const first = list[0]
      const bones = first.skeleton.bones
      const same = list.every((m) => m.parent === first.parent && m.bindMatrix.equals(first.bindMatrix) && m.matrix.equals(first.matrix) && m.skeleton.bones.length === bones.length && m.skeleton.bones.every((b, i) => b === bones[i] && m.skeleton.boneInverses[i].equals(first.skeleton.boneInverses[i])))
      if (!same) continue
      const geo = mergeGeometries(list.map((m) => m.geometry))
      if (!geo) continue
      const merged = new THREE.SkinnedMesh(geo, first.material)
      merged.name = list.map((m) => m.name).join('+')
      merged.position.copy(first.position)
      merged.quaternion.copy(first.quaternion)
      merged.scale.copy(first.scale)
      merged.castShadow = merged.receiveShadow = true
      merged.frustumCulled = false
      merged.bind(first.skeleton, first.bindMatrix)
      first.parent!.add(merged)
      for (const m of list) {
        m.removeFromParent()
        this.meshes.splice(this.meshes.indexOf(m), 1)
      }
      this.meshes.push(merged)
    }
  }

  static async load(red: THREE.Material): Promise<Avatar> {
    const loader = new GLTFLoader()
    const base = `${import.meta.env.BASE_URL}avatar/`
    const [body, anims] = await Promise.all([loader.loadAsync(`${base}ranger.gltf`), loader.loadAsync(`${base}anims.glb`)])
    return new Avatar(body.scene, anims.animations, red)
  }

  bone(name: string): THREE.Bone | undefined {
    return this.bones.get(name)
  }

  private w(name: string, weight: number): void {
    this.act.get(name)?.setEffectiveWeight(weight)
  }

  private at(name: string, t01: number): void {
    const a = this.act.get(name)
    if (a) a.time = t01 * a.getClip().duration
  }

  update(dt: number, s: AvatarState): void {
    if (this.clipPose) for (let i = 0; i < this.poseBones.length; i++) this.poseBones[i].quaternion.fromArray(this.clipPose, i * 4)
    // (The speed changes on the simulation's 60 Hz steps: eased, so at 120 Hz the blend and the
    // stride's rate do not move in a staircase.)
    // (In the air it is held where it was: eased toward 0 there, the run's blend slid from jog to walk
    // in the frames of the take-off while the jump faded in — the whole body popped 11 cm.)
    this.vS += ((s.swimming ? 0 : s.grounded ? s.speed : this.vS) - this.vS) * Math.min(1, dt * 14)
    const v = this.vS
    // The locomotion blend: idle → walk → jog → sprint by ground speed.
    // (Idle to the stride over ~0.2 s however fast you set off: by the speed alone it took 3 frames,
    // and the right hand swung 0.38 m forward from your side in 50 ms.)
    this.kW += (THREE.MathUtils.smoothstep(v, 0.15, 1.2) - this.kW) * Math.min(1, dt * 10)
    const kW = this.kW
    const kJ = THREE.MathUtils.smoothstep(v, 2.4, 4.6)
    const kS = THREE.MathUtils.smoothstep(v, 6.5, 9.5)
    const wIdle = 1 - kW
    const wWalk = kW * (1 - kJ)
    const wJog = kW * kJ * (1 - kS)
    const wSprint = kW * kJ * kS
    // One phase for all three: advanced at the rate this blend's stride needs at this speed.
    const moving = wWalk + wJog + wSprint
    // (Standing, no stride: the walk's, so the phase never divides 0 by 0 — a NaN phase froze the legs.)
    const stride = moving > 1e-3 ? (wWalk * STRIDE.Walk_Loop + wJog * STRIDE.Jog_Fwd_Loop + wSprint * STRIDE.Sprint_Loop) / moving : STRIDE.Walk_Loop
    // (Past a sprint the stride lengthens rather than the legs blurring: capped at 2 cycles a second.)
    this.phase = (this.phase + Math.min(2.0, v / stride) * dt) % 1
    if (!Number.isFinite(this.phase)) this.phase = 0
    // The air: a take-off, the fall held, a landing that settles into the run.
    const inAir = !s.grounded && !s.swimming
    if (inAir && this.wasGrounded && s.vy > 1) this.startT = 0
    if (!inAir && !this.wasGrounded) this.landT = 0
    this.wasGrounded = !inAir
    // (Into the air a little slower than out of it: at 10/s the take-off pose took the hands ~0.4 m in
    // four frames — the jumps' worst pops, playtest 2026-11-08.)
    this.air += ((inAir ? 1 : 0) - this.air) * Math.min(1, dt * (inAir ? 7 : 10))
    this.startT += dt
    this.landT += dt
    this.swim += ((s.swimming ? 1 : 0) - this.swim) * Math.min(1, dt * 5)
    // The other modes, each eased in and out over ~0.12 s.
    const want = { climb: s.mode === 'climb' ? 1 : 0, glide: s.mode === 'glide' ? 1 : 0, slide: s.mode === 'slide' ? 1 : 0, hang: s.mode === 'hang' ? 1 : 0 }
    // (The cloak opening eases in over ~0.25 s, not 0.12: the arms swing all the way out, and at the
    // faster rate the hands snapped there — the biggest pop in the playtest.)
    for (const k of ['climb', 'glide', 'slide', 'hang'] as const) this.modeW[k] += (want[k] - this.modeW[k]) * Math.min(1, dt * (k === 'glide' && want[k] > this.modeW[k] ? 4 : 8))
    this.posedW = Math.min(1, this.modeW.climb + this.modeW.glide + this.modeW.slide + this.modeW.hang)
    const ground = (1 - this.air) * (1 - this.swim)
    // A landing: the clip's crouch, over the first 0.45 s of being down, then the run carries on.
    const land = ground * Math.max(0, 1 - this.landT / 0.45) * ease(Math.min(1, this.landT * 9))
    const startK = Math.max(0, 1 - this.startT / 0.35)
    const start = this.air * startK
    // Crouched: down on the crouch's hold, the walk's stride only half over it as you creep.
    this.crouchW += (s.crouch - this.crouchW) * Math.min(1, dt * 9)
    const cr = this.crouchW * ground * (1 - 0.45 * kW)
    this.w('Idle_Loop', ground * wIdle * (1 - land) * (1 - cr))
    this.w('Walk_Loop', ground * wWalk * (1 - land) * (1 - cr))
    this.w('Jog_Fwd_Loop', ground * wJog * (1 - land) * (1 - cr))
    this.w('Sprint_Loop', ground * wSprint * (1 - land) * (1 - cr))
    this.w('Jump_Land', land)
    this.w('Jump_Start', start)
    // (The take-off's share of the air, not of the whole: air·(1 − start) counted it twice, ~1.2 in all.)
    this.w('Jump_Loop', this.air * (1 - startK))
    const swimGo = THREE.MathUtils.smoothstep(s.speed, 0.3, 1.6)
    this.w('Swim_Fwd_Loop', this.swim * swimGo)
    this.w('Swim_Idle_Loop', this.swim * (1 - swimGo))
    // Taking something from the ground: down on one knee (the kneeling clip, held), over everything
    // else, eased in and out (it was the pick-up-from-a-table clip, standing, mixed half with idle).
    const t = s.take
    const take = t < 0 ? 0 : t < 0.3 ? ease(t / 0.3) : t < 0.62 ? 1 : 1 - ease((t - 0.62) / 0.38)
    for (const a of this.act.values()) a.setEffectiveWeight(a.getEffectiveWeight() * (1 - take))
    this.w('Fixing_Kneeling', take)
    // Everything above scaled down while another mode takes the body, and that mode's clip in.
    for (const a of this.act.values()) a.setEffectiveWeight(a.getEffectiveWeight() * (1 - this.posedW))
    // Climbing: hand over hand (the push, its arms reaching ahead — on a wall, they reach up);
    // flying: the leap's hold, arms out; sliding: crouched; on the line: the leap's hold.
    this.w('Push_Loop', this.modeW.climb)
    this.w('Jump_Loop', this.act.get('Jump_Loop')!.getEffectiveWeight() + this.modeW.glide + this.modeW.hang)
    this.w('Crouch_Idle_Loop', this.modeW.slide + cr * (1 - this.posedW))
    for (const n of ['Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop']) this.at(n, this.phase)
    this.at('Jump_Start', Math.min(0.99, 0.25 + this.startT / 1.33))
    this.at('Jump_Land', Math.min(0.99, this.landT / 0.6 * 0.55 + 0.1))
    this.at('Fixing_Kneeling', 0.3)
    // Idle, the jump's hold and swimming run on their own clocks.
    // (The clips applied once, after: they were applied here as well, before these clocks moved — a whole
    // pass of the mixer a frame whose pose the one below replaced, a bone at a time; three writes a bone
    // only when its pass's value differs from the pass before, so the pose left is the same. Half the
    // mixer's work and its garbage — ~18 MB in 15 s walking; qa/cycle7/allocs.mjs, 2026-12-21.)
    for (const n of ['Idle_Loop', 'Jump_Loop', 'Swim_Fwd_Loop', 'Swim_Idle_Loop', 'Push_Loop', 'Crouch_Idle_Loop']) {
      const a = this.act.get(n)
      // (Climbing moves at the pace you climb: still when you hold still.)
      const rate = n === 'Swim_Fwd_Loop' ? 0.6 + 0.5 * s.speed / 3 : n === 'Push_Loop' ? s.climbRate : 1
      if (a) a.time = (a.time + dt * rate) % a.getClip().duration
    }
    this.mixer.update(0)
    if (!this.clipPose) {
      this.poseBones = [...this.bones.values()]
      this.clipPose = new Float64Array(this.poseBones.length * 4)
    }
    for (let i = 0; i < this.poseBones.length; i++) this.poseBones[i].quaternion.toArray(this.clipPose, i * 4)
  }

  /** Stride phase (0 … 1): a foot comes down at 0 and 0.5 (the game's footsteps listen). */
  get stride(): number {
    return this.phase
  }

  /** How much the clips hold the body now (0: another pose has it). */
  get clipsWeight(): number {
    return 1 - this.posedW
  }
}
