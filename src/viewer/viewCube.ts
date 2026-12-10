import {
  BufferAttribute, BufferGeometry, CanvasTexture, Camera, DoubleSide, FrontSide, Group, LineBasicMaterial, LineSegments, Mesh,
  MeshBasicMaterial, OrthographicCamera, Raycaster, Scene, Vector2, Vector3, WebGLRenderer,
} from 'three';

/** How far the faces stop short of the cube's edges: the width of the edge and corner pieces. */
const BEVEL = 0.2;
const FILL = { color: 0xdfe5ee, opacity: 0.3 };
const SIDE = { color: 0xb8c2d0, opacity: 0.42 };
const HOVER = { color: 0x1e9bd7, opacity: 0.95 };
/** a piece on the far side, picked through the cube */
const HOVER_BACK = { color: 0xf08a24, opacity: 0.8 };

/**
 * Navigation cube in the bottom-left corner: it turns with the view and is
 * see-through. It is made of 26 pieces: six labelled faces (TOP, FRONT,
 * RIGHT…), twelve bevelled edges and eight cut-off corners. The piece under
 * the cursor lights up, and a click looks at the parts from its direction.
 * The sides out of sight are reached with the arrows around the cube (the view
 * turns a quarter that way) and the flip button beside it.
 * Short X / Y / Z axes run from its corner.
 */
export class ViewCube {
  private scene = new Scene();
  private camera = new OrthographicCamera(-0.95, 0.95, 0.95, -0.95, 0.1, 10);
  private pieces: Mesh[] = [];
  private hovered: Mesh | null = null;
  private hoveredBack = false;
  private raycaster = new Raycaster();
  size = 124;
  /** room around the cube for the turn arrows */
  margin = 26;

  constructor() {
    const labels: Record<string, string> = { '1,0,0': 'RIGHT', '-1,0,0': 'LEFT', '0,0,1': 'TOP', '0,0,-1': 'BOTTOM', '0,-1,0': 'FRONT', '0,1,0': 'BACK' };
    const h = 0.5 - BEVEL;
    const outline: number[] = [];
    for (let x = -1; x <= 1; x++)
      for (let y = -1; y <= 1; y++)
        for (let z = -1; z <= 1; z++) {
          const d = [x, y, z];
          const n = d.filter(Boolean).length;
          if (!n) continue;
          let pts: Vector3[];
          let uv: number[] | null = null;
          if (n === 1) {
            // a face: a square that stops short of the edges, its label upright
            const nrm = new Vector3(x, y, z);
            const up = z ? new Vector3(0, z, 0) : new Vector3(0, 0, 1);
            const right = up.clone().cross(nrm);
            const c = nrm.clone().multiplyScalar(0.5);
            pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => c.clone().addScaledVector(right, a * h).addScaledVector(up, b * h));
            uv = [0, 0, 1, 0, 1, 1, 0, 1];
          } else if (n === 2) {
            // an edge: the bevel between the two faces it joins
            const free = d.indexOf(0);
            const [a, b] = [0, 1, 2].filter((i) => i !== free);
            const at = (onA: boolean, t: number) => {
              const v = [0, 0, 0];
              v[a] = d[a] * (onA ? 0.5 : h);
              v[b] = d[b] * (onA ? h : 0.5);
              v[free] = t * h;
              return new Vector3(...v);
            };
            pts = [at(true, -1), at(true, 1), at(false, 1), at(false, -1)];
          } else {
            // a corner: the triangle between its three faces
            pts = [new Vector3(x * 0.5, y * h, z * h), new Vector3(x * h, y * 0.5, z * h), new Vector3(x * h, y * h, z * 0.5)];
          }
          const dir = new Vector3(x, y, z).normalize();
          if (pts[1].clone().sub(pts[0]).cross(pts[2].clone().sub(pts[0])).dot(dir) < 0) pts.reverse();
          const geo = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(pts.flatMap((v) => [v.x, v.y, v.z])), 3));
          geo.setIndex(pts.length === 4 ? [0, 1, 2, 0, 2, 3] : [0, 1, 2]);
          if (uv) geo.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
          const look = n === 1 ? FILL : SIDE;
          // the fill writes depth (pushed back a little) so the outline of the far side stays hidden
          const piece = new Mesh(geo, new MeshBasicMaterial({ color: look.color, opacity: look.opacity, transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
          piece.userData = { dir, look };
          piece.renderOrder = -1;
          this.pieces.push(piece);
          this.scene.add(piece);
          if (uv) {
            const text = new Mesh(geo, new MeshBasicMaterial({ map: faceTexture(labels[d.join()]), transparent: true, depthWrite: false }));
            text.renderOrder = 1;
            this.scene.add(text);
          }
          pts.forEach((v, i) => {
            const w = pts[(i + 1) % pts.length];
            outline.push(v.x, v.y, v.z, w.x, w.y, w.z);
          });
        }
    const edges = new LineSegments(
      new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(outline), 3)),
      new LineBasicMaterial({ color: 0x7d8897, transparent: true, opacity: 0.9 }),
    );
    const axes = new Group();
    const o = -0.5, l = 1.15;
    const axis = (to: number[], color: number) =>
      new LineSegments(
        new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([o, o, o, ...to]), 3)),
        new LineBasicMaterial({ color, depthTest: false }),
      );
    axes.add(axis([o + l, o, o], 0xff4d5e), axis([o, o + l, o], 0x57d16a), axis([o, o, o + l], 0x4d8dff));
    axes.renderOrder = 2;
    this.scene.add(edges, axes);
    this.camera.up.set(0, 0, 1);
  }

  render(renderer: WebGLRenderer, main: Camera) {
    const dir = new Vector3(0, 0, 1).applyQuaternion(main.quaternion);
    this.camera.position.copy(dir).multiplyScalar(4);
    this.camera.quaternion.copy(main.quaternion);
    const s = this.size, m = this.margin;
    renderer.clearDepth();
    renderer.setViewport(m, m, s, s);
    renderer.setScissor(m, m, s, s);
    renderer.setScissorTest(true);
    renderer.render(this.scene, this.camera);
    renderer.setScissorTest(false);
  }

  /**
   * The face, edge or corner piece at (clientX, clientY), if any. `back`: the
   * piece on the far side of the cube there, the one seen through it.
   */
  private pieceAt(clientX: number, clientY: number, rect: DOMRect, back = false): Mesh | null {
    const s = this.size, m = this.margin;
    const x = clientX - rect.left - m, y = rect.bottom - clientY - m;
    if (x < 0 || y < 0 || x > s || y > s) return null;
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(new Vector2((x / s) * 2 - 1, (y / s) * 2 - 1), this.camera);
    if (back) {
      // the same line shot from behind the cube: the first piece it meets is the far one
      const r = this.raycaster.ray;
      r.origin.addScaledVector(r.direction, 8);
      r.direction.negate();
      this.raycaster.near = 0;
      this.raycaster.far = 8;
    }
    const hit = this.raycaster.intersectObjects(this.pieces, false)[0];
    return (hit?.object as Mesh | undefined) ?? null;
  }

  /**
   * The direction to look from when (clientX, clientY) is on the cube: a face
   * gives its axis, an edge or corner the diagonal between its faces. `back`
   * takes the piece on the far side instead. Null when the point is not on
   * the cube.
   */
  directionAt(clientX: number, clientY: number, rect: DOMRect, back = false): Vector3 | null {
    const piece = this.pieceAt(clientX, clientY, rect, back);
    return piece ? (piece.userData.dir as Vector3).clone() : null;
  }

  /**
   * Light up the piece under the cursor (none when the cursor is elsewhere);
   * with `back` the piece on the far side, shown through the cube. Returns
   * whether the picture changed, and whether the cursor is on a piece.
   */
  hover(clientX: number, clientY: number, rect: DOMRect | null, back = false): { changed: boolean; on: boolean; name: string } {
    const piece = rect ? this.pieceAt(clientX, clientY, rect, back) : null;
    const name = piece ? viewName(piece.userData.dir as Vector3) : '';
    if (piece === this.hovered && back === this.hoveredBack) return { changed: false, on: !!piece, name };
    const paint = (m: Mesh, look: { color: number; opacity: number }, through: boolean) => {
      const mat = m.material as MeshBasicMaterial;
      mat.color.setHex(look.color);
      mat.opacity = look.opacity;
      // a far piece is drawn from behind and over the near ones
      mat.side = through ? DoubleSide : FrontSide;
      mat.depthTest = !through;
      mat.needsUpdate = true;
      m.renderOrder = through ? 0 : -1;
    };
    if (this.hovered) paint(this.hovered, this.hovered.userData.look, false);
    if (piece) paint(piece, back ? HOVER_BACK : HOVER, back);
    this.hovered = piece;
    this.hoveredBack = back;
    return { changed: true, on: !!piece, name };
  }

  /** Whether (clientX, clientY) is inside the cube's corner square. */
  contains(clientX: number, clientY: number, rect: DOMRect): boolean {
    const x = clientX - rect.left - this.margin, y = rect.bottom - clientY - this.margin;
    return x >= 0 && y >= 0 && x <= this.size && y <= this.size;
  }
}

/** The sides a direction looks from, in words: "Top", "Front · Right", "Back · Left · Bottom". */
function viewName(d: Vector3): string {
  const out: string[] = [];
  if (Math.abs(d.y) > 0.1) out.push(d.y < 0 ? 'Front' : 'Back');
  if (Math.abs(d.x) > 0.1) out.push(d.x > 0 ? 'Right' : 'Left');
  if (Math.abs(d.z) > 0.1) out.push(d.z > 0 ? 'Top' : 'Bottom');
  return out.join(' · ');
}

/** A face label: only the text (white with a dark rim, readable on light and dark backgrounds). */
function faceTexture(text: string): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.font = `bold ${text.length > 5 ? 27 : 32}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 7;
  ctx.strokeStyle = 'rgba(18, 22, 28, 0.92)';
  ctx.strokeText(text, 64, 66);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, 64, 66);
  const t = new CanvasTexture(c);
  t.anisotropy = 4;
  return t;
}
