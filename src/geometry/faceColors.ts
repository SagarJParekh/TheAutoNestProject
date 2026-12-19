import type { MeshData } from './mesh';

/**
 * Colours that came with a file (one RGB triple per triangle, 0-255), kept beside the mesh they
 * belong to. They follow the mesh object: undo / redo and moving, turning or scaling a part keep
 * them, an edit that builds a new mesh (repair, cut, hollow …) leaves them behind.
 */
const colors = new WeakMap<MeshData, Uint8Array>();

export function setFaceColors(mesh: MeshData, rgb: Uint8Array | undefined) {
  if (rgb && rgb.length === mesh.indices.length) colors.set(mesh, rgb);
}

export function faceColorsOf(mesh: MeshData): Uint8Array | undefined {
  return colors.get(mesh);
}
