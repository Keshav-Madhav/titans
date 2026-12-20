// One shadow-depth material per kind of caster.
//
// Three draws every plain shadow caster with one shared depth material. Its program depends on what the
// object is (instanced, with per-instance colour, skinned), so going from an instanced rock to the
// wanderer to an instanced tree, three worked the program out again at each switch — parameters and a
// cache key, several times a frame per shadow pass (profiling the walk, 2026-11-30). Each kind gets its
// own here, so each keeps its program. Casters whose material cuts its shape in the shadow (alpha test,
// alpha map, displacement, clipping) are left to three, which keeps a variant per such material.
import * as THREE from 'three'

const byKind = new Map<string, THREE.MeshDepthMaterial>()
const ours = new Set<THREE.Material>()

function depthFor(kind: string): THREE.MeshDepthMaterial {
  let m = byKind.get(kind)
  if (!m) {
    m = new THREE.MeshDepthMaterial()
    m.name = 'shadow-depth-' + kind
    byKind.set(kind, m)
    ours.add(m)
  }
  return m
}

/** Give the casters under `root` their kind's depth material (again when an object's kind changed). */
export function sortShadowDepth(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh || !mesh.castShadow) return
    const im = o as THREE.InstancedMesh
    const sk = (o as THREE.SkinnedMesh).isSkinnedMesh === true
    if (!im.isInstancedMesh && !sk) return
    // (Someone else's custom depth material: leave it.)
    if (mesh.customDepthMaterial && !ours.has(mesh.customDepthMaterial)) return
    const mat = mesh.material as THREE.MeshStandardMaterial
    if (Array.isArray(mat) || mesh.morphTargetInfluences) return
    if (mat.alphaTest > 0 || mat.alphaMap || mat.displacementMap || mat.alphaToCoverage || (mat.clippingPlanes && mat.clippingPlanes.length > 0)) {
      if (mesh.customDepthMaterial) mesh.customDepthMaterial = undefined
      return
    }
    const kind = sk ? 'skinned' : im.instanceColor ? 'instanced-colour' : 'instanced'
    const want = depthFor(kind)
    if (mesh.customDepthMaterial !== want) mesh.customDepthMaterial = want
  })
}
