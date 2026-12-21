import { faceColorsOf } from '../geometry/faceColors';
import {
  AmbientLight, Box3, Box3Helper, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DecrementWrapStencilOp,
  DirectionalLight, DoubleSide, FrontSide, BackSide, GridHelper, Group, HemisphereLight, IncrementWrapStencilOp,
  LineBasicMaterial, LineSegments, Matrix3, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, MeshStandardMaterial, NotEqualStencilFunc,
  Object3D, OrthographicCamera, PerspectiveCamera, Plane, PlaneGeometry, Quaternion, Raycaster, ReplaceStencilOp, Scene,
  Sphere, Vector2, Vector3, WebGLRenderer, AlwaysStencilFunc, Material, Line, Line3, Points, PointsMaterial, Sprite, SpriteMaterial,
  CanvasTexture, SRGBColorSpace,
} from 'three';
import { FreeOrbitControls } from './freeOrbit';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { highlightColors } from '../state/contrast';
import { thicknessColor } from '../geometry/thickness';
import { labelFrame } from '../geometry/labelFrame';
import { viewportBackground } from '../state/theme';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';
import type { MeshData, Vec3 } from '../geometry';
import { buildTopology, neighbourAcross, openEdgeOfTriangle, type Topology } from '../geometry';
import { bridgeSideOf } from '../state/bridgeSide';
import { faceNormalSegmentsSplit } from '../geometry/props';
import type { AppState } from '../state/store';
import type { Part, Transform, ViewName } from '../state/types';
import { meshEntry, onMeshEntryChange } from '../state/meshCache';
import { createPartMaterial, orientationUniforms } from './materials';
import { sectionSegments } from './section';
import { ViewCube } from './viewCube';
import { planeFromSettings, planesFromSettings, quaternionOf, eulerDegFromQuaternion, worldBounds } from '../state/math';
import { fmtLength, lengthIn, type LabelStyle, type LengthUnit } from '../state/units';

Mesh.prototype.raycast = acceleratedRaycast;

/** Highlights, dimension lines and hover marks: the brand blue (no part colour is blue). */
const ACCENT_HEX = 0x0b8cd4;
const ACCENT = new Color(ACCENT_HEX);
const D2R = Math.PI / 180;

export interface PickInfo {
  partId: string;
  faceIndex: number;
  point: [number, number, number];
  normal: [number, number, number];
  shift: boolean;
  ctrl: boolean;
  clientX: number;
  clientY: number;
}

interface MeasureLabel {
  /** a measurement's number, or a text key for a dimension / name label of a part */
  id: number | string;
  text: string;
  anchor: Vec3;
  offset?: [number, number];
  /** stays at its point (this fraction of the label on it) until dragged, instead of lining up at the side */
  pin?: [number, number];
  cls?: string;
}

export interface ViewerCallbacks {
  onPick: (info: PickInfo | null, ev: { shift: boolean; ctrl: boolean; clientX: number; clientY: number }) => void;
  onTransformEnd: (partId: string, t: Transform) => void;
  /** several objects moved / turned together with one gizmo (one undo step) */
  onTransformsEnd?: (moves: { id: string; t: Transform }[]) => void;
  /** called after a zoom-window drag finishes (or is cancelled) */
  onZoomDone?: () => void;
  /** called with the lasso outline (client coordinates) when a lasso drag ends */
  onLasso?: (points: [number, number][]) => void;
  /** brush painting: the samples of the stroke since the last frame (closely spaced along the drag) */
  onBrush?: (infos: PickInfo[], erase: boolean) => void;
  /** window marking: rectangle in client coordinates; crossing = dragged right to left */
  onRect?: (x0: number, y0: number, x1: number, y1: number, erase: boolean, crossing: boolean) => void;
  /** polyline drawing finished: points in client coordinates */
  onPolyline?: (points: [number, number][], closed: boolean) => void;
  /** box selection with the left button: ids of the parts inside, and whether to add to the selection */
  onBoxSelect?: (ids: string[], add: boolean) => void;
  /** pick & place finished: new positions of the dragged parts */
  onPlaceEnd?: (moves: { id: string; position: [number, number, number] }[]) => void;
  /** a measurement label was dragged: its offset from the measured point in screen pixels (null = back to the side) */
  onLabelMove?: (id: number | string, offset: [number, number] | null) => void;
}

/** Stencil-based cap (and section outline) of one part on one clip plane. */
interface CapSet {
  stencil: Group;
  cap: Mesh;
  section?: LineSegments;
  sectionKey?: string;
}

/** Anything that can get section caps: a part, or a mesh of a preview. */
interface CapHost {
  mesh: Mesh;
  group: Group;
  part: { color: string };
  caps?: CapSet[];
}

interface PartObject {
  part: Part;
  group: Group;
  mesh: Mesh;
  material: MeshStandardMaterial;
  edges?: LineSegments;
  edgesFor?: Float32Array;
  /** section caps, one per clip plane */
  caps?: CapSet[];
  overlay: Group;
  overlayKey?: string;
  selBox?: Box3Helper;
  /** hidden shells applied as draw groups */
  hiddenKey?: string;
}

interface GeometryRecord {
  geometry: BufferGeometry;
  refs: number;
}

/**
 * Imperative Three.js scene that mirrors the app state. React components
 * call `sync(state)` whenever the store changes; rendering is on demand.
 */
export class Viewer {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  private perspective: PerspectiveCamera;
  private ortho: OrthographicCamera;
  camera: PerspectiveCamera | OrthographicCamera;
  private controls: FreeOrbitControls;
  private gizmo: TransformControls;
  private gizmoHelper: Object3D;
  private headlight = new DirectionalLight(0xffffff, 1.6);
  private gridGroup = new Group();
  private partsGroup = new Group();
  private previewGroup = new Group();
  private overlayGroup = new Group();
  private annotGroup = new Group();
  private dimGroup = new Group();
  private volumeGroup = new Group();
  private volumeKey = '';
  private dimKey: unknown[] = [];
  private hoverGroup = new Group();
  private hoverPending = false;
  private annotKey: unknown[] = [];
  private zoomRect: { x: number; y: number; div: HTMLDivElement; mark?: boolean; erase?: boolean } | null = null;
  private brushing: { erase: boolean; pending: PointerEvent | null; last: { x: number; y: number } } | null = null;
  /** the brush outline on the surface under the cursor */
  private brushRing: LineSegments | null = null;
  private boxStart: { x: number; y: number; add: boolean; div: HTMLDivElement | null } | null = null;
  private boxLast: { clientX: number; clientY: number } | null = null;
  private placing: {
    plane: Plane;
    start: Vector3;
    vertical: boolean;
    items: { obj: PartObject; from: Vector3 }[];
    moved: boolean;
  } | null = null;
  private poly: {
    points: [number, number][];
    svg: SVGSVGElement;
    line: SVGPolylineElement;
    dots: SVGGElement;
    cursor: [number, number] | null;
    /** what the cursor snapped to */
    snap: 'vertex' | 'edge' | 'start' | null;
  } | null = null;
  private lasso: { points: [number, number][]; svg: SVGSVGElement; line: SVGPolylineElement } | null = null;
  private capsGroup = new Group();
  private objects = new Map<string, PartObject>();
  private geometries = new WeakMap<MeshData, GeometryRecord>();
  private viewCube = new ViewCube();
  private raycaster = new Raycaster();
  private state: AppState | null = null;
  private renderPending = false;
  private clipKey = '';
  /** clip planes (world); three.js discards where a plane's distance is negative */
  private clipPlanes: Plane[] = [];
  /** several planes: cut away only the corner where all of them clip (else keep only what all of them keep) */
  private clipCorner = true;
  /** how the section is shown: cut face filled, left open, or only its outline on the whole part */
  private clipShow: 'solid' | 'open' | 'outline' = 'solid';
  /** "clip selected parts": only these parts are clipped (null = all) */
  private clipScope: Set<string> | null = null;
  private inClip(partId: string) {
    return !this.clipScope || this.clipScope.has(partId);
  }
  /** is a point (of a part) left visible by the clip planes? */
  private unclipped(p: Vector3, partId?: string): boolean {
    const ps = this.clipPlanes;
    if (!ps.length || this.clipShow === 'outline' || (partId && !this.inClip(partId))) return true;
    return this.clipCorner && ps.length > 1 ? ps.some((q) => q.distanceToPoint(p) >= 0) : ps.every((q) => q.distanceToPoint(p) >= 0);
  }
  /** apply the clip planes to a material */
  private clipMaterial(m: Material, on = true) {
    m.clippingPlanes = on && this.clipPlanes.length && this.clipShow !== 'outline' ? this.clipPlanes : null;
    m.clipIntersection = this.clipCorner && this.clipPlanes.length > 1;
  }
  private previewKey: unknown = null;
  private overlayKey = '';
  private gridSize = 0;
  private draggingGizmo = false;
  private pointerDown: { x: number; y: number; t: number } | null = null;
  private resizeObserver: ResizeObserver;
  private unsubMesh: () => void;

  constructor(private container: HTMLElement, private cb: ViewerCallbacks) {
    // transparent canvas: the viewport background (colour or gradient) is set with CSS on the container
    this.renderer = new WebGLRenderer({ antialias: true, stencil: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.autoClear = false;
    container.appendChild(this.renderer.domElement);

    this.perspective = new PerspectiveCamera(40, 1, 0.1, 100000);
    this.ortho = new OrthographicCamera(-100, 100, 100, -100, -100000, 100000);
    for (const c of [this.perspective, this.ortho]) c.up.set(0, 0, 1);
    this.perspective.position.set(250, -300, 220);
    this.camera = this.perspective;
    this.scene.add(this.perspective, this.ortho);
    this.headlight.position.set(0.4, 0.6, 1);
    this.perspective.add(this.headlight);

    this.scene.add(new AmbientLight(0xffffff, 0.35));
    this.scene.add(new HemisphereLight(0xdde6ff, 0x30281e, 0.9));

    this.controls = new FreeOrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0, 20);
    this.controls.screenSpacePanning = true;
    this.controls.zoomToCursor = true;
    this.controls.addEventListener('change', () => {
      this.requestRender();
      this.placePivotRing();
    });
    // right-drag that starts inside the dotted circle in the middle of the view turns the view around
    // what is shown at its centre (the point of the part there); outside it, around the whole view
    this.controls.pivotAt = (x, y) => {
      const r = this.renderer.domElement.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      this.orbitInside = Math.hypot(x - cx, y - cy) <= this.orbitZoneRadius();
      if (!this.orbitInside) return null;
      const hit = this.pick(cx, cy);
      return hit ? new Vector3(...hit.point) : this.controls.target.clone();
    };
    this.controls.onPivot = (pivot) => {
      this.pivotPoint = pivot ? pivot.clone() : null;
      if (!pivot) {
        this.pivotRing?.remove();
        this.pivotRing = null;
        this.orbitZone?.remove();
        this.orbitZone = null;
        return;
      }
      const host = this.renderer.domElement.parentElement;
      if (!this.orbitZone) {
        this.orbitZone = document.createElement('div');
        host?.appendChild(this.orbitZone);
      }
      const el = this.renderer.domElement, d = this.orbitZoneRadius() * 2;
      this.orbitZone.className = `orbit-zone ${this.orbitInside ? 'inside' : ''}`;
      Object.assign(this.orbitZone.style, { width: `${d}px`, height: `${d}px`, left: `${el.offsetLeft + el.clientWidth / 2 - d / 2}px`, top: `${el.offsetTop + el.clientHeight / 2 - d / 2}px` });
      if (!this.pivotRing) {
        this.pivotRing = document.createElement('div');
        host?.appendChild(this.pivotRing);
      }
      this.pivotRing.className = `pivot-ring ${this.orbitInside ? 'on-part' : ''}`;
      this.placePivotRing();
    };
    this.controls.update();

    this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
    this.gizmo.setSpace('world');
    this.gizmoHelper = this.gizmo.getHelper();
    this.scene.add(this.gizmoHelper);
    this.gizmo.addEventListener('change', () => this.requestRender());
    this.gizmo.addEventListener('dragging-changed', (e) => {
      const dragging = (e as unknown as { value: boolean }).value;
      this.draggingGizmo = dragging;
      this.controls.enabled = !dragging;
      if (dragging && this.multi) {
        // several objects on one gizmo: remember where everything starts
        this.multi.pivotStart.copy(this.multiPivot.matrixWorld);
        this.multi.starts = this.multi.groups.map((g) => g.matrixWorld.clone());
      }
      if (!dragging) this.commitGizmo();
    });
    // several objects: they follow the pivot the gizmo is on
    this.gizmo.addEventListener('objectChange', () => {
      const m = this.multi;
      if (!m || !this.draggingGizmo) return;
      this.multiPivot.updateMatrixWorld();
      const delta = this.multiPivot.matrixWorld.clone().multiply(m.pivotStart.clone().invert());
      const scl = new Vector3();
      // turning about their own middles: every object turns by the same angle where it is;
      // about the common centre or a picked vertex, and when moving, they all follow the handle as one
      const turn = this.gizmo.getMode() === 'rotate' && m.own ? new Quaternion().setFromRotationMatrix(delta) : null;
      m.groups.forEach((g, i) => {
        let d = delta;
        if (turn) {
          const gb = this.objects.get(m.ids[i])?.mesh.geometry.boundingBox;
          const c = gb ? gb.getCenter(new Vector3()).applyMatrix4(m.starts[i]) : new Vector3().setFromMatrixPosition(m.starts[i]);
          d = new Matrix4().makeTranslation(c.x, c.y, c.z).multiply(new Matrix4().makeRotationFromQuaternion(turn)).multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
        }
        d.clone().multiply(m.starts[i]).decompose(g.position, g.quaternion, scl);
        g.updateMatrixWorld();
      });
      this.requestRender();
    });

    this.scene.add(this.gridGroup, this.partsGroup, this.capsGroup, this.previewGroup, this.overlayGroup, this.annotGroup, this.hoverGroup, this.dimGroup, this.volumeGroup);
    this.buildGrid(200);

    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => {
      this.pointerDown = { x: e.clientX, y: e.clientY, t: performance.now() };
      if (this.state?.zoomWindow && e.button === 0) this.startZoomRect(e);
      else if (this.state?.lassoMode && e.button === 0) this.startLasso(e);
      else if (this.state?.pickMode === 'window' && e.button === 0) this.startZoomRect(e, true);
      else if (this.state?.pickMode === 'brush' && e.button === 0) this.startBrush(e);
      else if (this.placeActive() && e.button === 0 && !this.startTurn(e)) this.startPlace(e);
      // plain left drag on empty space (or on a part outside pick & place): box selection
      this.boxStart?.div?.remove();
      this.boxStart = null;
      this.boxLast = null;
      if (e.button === 0 && !this.placing && !this.turning && this.boxSelectAllowed()) this.boxStart = { x: e.clientX, y: e.clientY, add: e.ctrlKey || e.metaKey || e.shiftKey, div: null };
    });
    el.addEventListener('pointermove', (e) => {
      this.moveZoomRect(e);
      this.moveLasso(e);
      this.moveBrush(e);
      this.movePoly(e);
      this.movePlace(e);
      this.moveTurn(e);
      this.moveBox(e);
      this.scheduleHover(e.clientX, e.clientY, e.buttons !== 0);
      this.hoverCube(e.buttons === 0 ? e : null);
    });
    el.addEventListener('pointerleave', () => {
      this.hideBrushRing();
      this.clearHover();
      this.hoverCube(null);
    });
    el.addEventListener('pointerup', (e) => {
      if (this.zoomRect) return this.endZoomRect(e);
      if (this.lasso) return this.endLasso();
      if (this.brushing) return this.endBrush();
      if (this.placing) {
        const moved = this.endPlace();
        if (moved) return;
      }
      if (this.turning) return this.endTurn();
      if (this.state?.polyMode) return this.clickPoly(e);
      if (this.boxStart) {
        const box = this.boxStart;
        this.boxStart = null;
        if (box.div) return this.endBox(box, e);
      }
      this.onPointerUp(e);
    });
    el.addEventListener('dblclick', () => {
      if (this.state?.polyMode) this.finishPolyline();
    });
    // A selection box always ends: also when the button is let go over another
    // control or outside the view, or the browser cancels the drag.
    el.addEventListener('dragstart', (e) => e.preventDefault());
    window.addEventListener('pointermove', this.boxOutsideMove, true);
    window.addEventListener('pointerup', this.boxOutsideEnd, true);
    window.addEventListener('pointercancel', this.boxOutsideEnd, true);
    window.addEventListener('blur', this.boxOutsideEnd);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.unsubMesh = onMeshEntryChange((mesh) => this.onMeshEntry(mesh));
  }

  private boxOutsideMove = (e: PointerEvent) => {
    if (this.boxStart && e.target !== this.renderer.domElement) this.moveBox(e);
  };

  /** Ends the selection box when the canvas itself does not get the pointer-up. */
  private boxOutsideEnd = (e: Event) => {
    const box = this.boxStart;
    if (!box) return;
    const up = e.type === 'pointerup';
    if (up && e.target === this.renderer.domElement) return; // the canvas handles its own
    this.boxStart = null;
    this.pointerDown = null;
    if (!box.div) return;
    // a cancelled drag has no reliable position: use the last one the box was drawn to
    const at = up ? (e as PointerEvent) : this.boxLast ?? { clientX: box.x, clientY: box.y };
    this.endBox(box, at);
  };

  dispose() {
    window.removeEventListener('pointermove', this.boxOutsideMove, true);
    window.removeEventListener('pointerup', this.boxOutsideEnd, true);
    window.removeEventListener('pointercancel', this.boxOutsideEnd, true);
    window.removeEventListener('blur', this.boxOutsideEnd);
    this.boxStart?.div?.remove();
    this.resizeObserver.disconnect();
    this.unsubMesh();
    this.gizmo.dispose();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labelLayer?.remove();
  }

  // ------------------------------------------------------------------ rendering

  requestRender() {
    if (this.renderPending) return;
    this.renderPending = true;
    requestAnimationFrame(() => {
      this.renderPending = false;
      this.render();
    });
  }

  private render() {
    const r = this.renderer;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    r.setViewport(0, 0, w, h);
    r.clear(true, true, true);
    this.sizeTextSprites();
    r.render(this.scene, this.camera);
    this.viewCube.render(r, this.camera);
    this.layoutLabels(w, h);
  }

  /**
   * Text sprites keep the same size on screen whatever the zoom. That comes for free with the
   * perspective camera; the orthographic one draws a sprite in world units, so there its scale is
   * set to the world size that covers the same share of the view.
   */
  private sizeTextSprites() {
    const k =
      this.camera === this.ortho
        ? (this.ortho.top - this.ortho.bottom) / (2 * this.ortho.zoom) / Math.tan((this.perspective.fov * D2R) / 2)
        : 1;
    this.scene.traverseVisible((o) => {
      const base = o.userData.textSize as [number, number] | undefined;
      if (base && (o.scale.x !== base[0] * k || o.scale.y !== base[1] * k)) o.scale.set(base[0] * k, base[1] * k, 1);
    });
  }

  /**
   * A picture of the view as a PNG: rendered again at `scale` times the screen resolution, with the viewport
   * background (unless transparent) and the measurement labels, without the view cube.
   */
  async capture(opts: { transparent?: boolean; scale?: number } = {}): Promise<Blob> {
    const r = this.renderer;
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    const pr = r.getPixelRatio();
    // up to scale × the screen, at most 8192 px wide or tall
    const k = Math.max(1, Math.min(opts.scale ?? 2, 8192 / (w * pr), 8192 / (h * pr)));
    const out = document.createElement('canvas');
    out.width = Math.round(w * pr * k);
    out.height = Math.round(h * pr * k);
    const ctx = out.getContext('2d')!;
    if (!opts.transparent) {
      // the background is CSS on the container: a colour or a top-to-bottom gradient
      const css = this.container.style.background || getComputedStyle(this.container).backgroundColor;
      const cols = css.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi) ?? [];
      if (/gradient/i.test(css) && cols.length >= 2) {
        const g = ctx.createLinearGradient(0, 0, 0, out.height);
        cols.forEach((c, i) => g.addColorStop(i / (cols.length - 1), c));
        ctx.fillStyle = g;
      } else ctx.fillStyle = cols[0] ?? getComputedStyle(this.container).backgroundColor ?? '#f3efe6';
      ctx.fillRect(0, 0, out.width, out.height);
    }
    try {
      r.setPixelRatio(pr * k);
      r.setSize(w, h, false);
      r.setViewport(0, 0, w, h);
      r.clear(true, true, true);
      this.sizeTextSprites();
      r.render(this.scene, this.camera);
      // read the drawing at once (the buffer is not kept after this task)
      ctx.drawImage(r.domElement, 0, 0, out.width, out.height);
    } finally {
      r.setPixelRatio(pr);
      r.setSize(w, h, false);
      this.render();
    }
    // the measurement labels are HTML over the canvas: draw them too
    if (this.labelLayer && this.labels.length) {
      const box = this.container.getBoundingClientRect();
      const f = out.width / w;
      ctx.save();
      ctx.scale(f, f);
      for (const l of this.labels) {
        if (l.line.style.display !== 'none' && l.line.getAttribute('x1') !== null) {
          ctx.strokeStyle = getComputedStyle(l.line).stroke || '#0b8cd4';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(Number(l.line.getAttribute('x1')), Number(l.line.getAttribute('y1')));
          ctx.lineTo(Number(l.line.getAttribute('x2')), Number(l.line.getAttribute('y2')));
          ctx.stroke();
        }
        const e = l.el;
        if (e.style.display === 'none' || !e.offsetWidth) continue;
        const rb = e.getBoundingClientRect(), cs = getComputedStyle(e);
        const x = rb.left - box.left, y = rb.top - box.top;
        ctx.fillStyle = cs.backgroundColor;
        ctx.beginPath();
        ctx.roundRect(x, y, rb.width, rb.height, parseFloat(cs.borderRadius) || 4);
        ctx.fill();
        if (parseFloat(cs.borderTopWidth) > 0) {
          ctx.strokeStyle = cs.borderTopColor;
          ctx.lineWidth = parseFloat(cs.borderTopWidth);
          ctx.stroke();
        }
        ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        ctx.textBaseline = 'middle';
        const tx = x + (parseFloat(cs.paddingLeft) || 6), ty = y + rb.height / 2;
        if (cs.textShadow && cs.textShadow !== 'none') {
          // text without a box: a dark outline keeps it readable
          ctx.strokeStyle = '#000';
          ctx.lineWidth = 3;
          ctx.lineJoin = 'round';
          ctx.strokeText(e.textContent ?? '', tx, ty);
        }
        ctx.fillStyle = cs.color;
        ctx.fillText(e.textContent ?? '', tx, ty);
      }
      ctx.restore();
    }
    return new Promise((res, rej) => out.toBlob((b) => (b ? res(b) : rej(new Error('Could not make the picture'))), 'image/png'));
  }

  private fatMaterials = new Set<LineMaterial>();
  /** Screen-space thick lines drawn on top (WebGL lines are always 1 px). */
  private fatLines(seg: Float32Array, color: string, widthPx: number): LineSegments2 {
    const g = new LineSegmentsGeometry();
    g.setPositions(seg);
    const m = new LineMaterial({ color: new Color(color).getHex(), linewidth: widthPx, depthTest: false, transparent: true });
    const size = this.renderer.getSize(new Vector2());
    m.resolution.set(size.x, size.y);
    this.fatMaterials.add(m);
    m.addEventListener('dispose', () => this.fatMaterials.delete(m));
    const l = new LineSegments2(g, m);
    l.renderOrder = 1000;
    l.raycast = () => {};
    return l;
  }

  private resize() {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    for (const m of this.fatMaterials) m.resolution.set(w, h);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.perspective.aspect = w / h;
    this.perspective.updateProjectionMatrix();
    this.updateOrthoFrustum();
    this.requestRender();
  }

  private updateOrthoFrustum() {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    const dist = this.perspective.position.distanceTo(this.controls.target);
    const halfH = dist * Math.tan((this.perspective.fov * D2R) / 2);
    this.ortho.top = halfH;
    this.ortho.bottom = -halfH;
    this.ortho.left = (-halfH * w) / h;
    this.ortho.right = (halfH * w) / h;
    this.ortho.updateProjectionMatrix();
  }

  // ------------------------------------------------------------------ grid

  private gridLight = false;
  private lastGridSize = 200;
  private buildGrid(size: number) {
    this.lastGridSize = size;
    if (size === this.gridSize) return;
    this.gridSize = size;
    this.gridGroup.clear();
    const [cMinor, cMajor] = this.gridLight ? [0xcdc8bb, 0xa49e8f] : [0x2c313a, 0x3a414d];
    const minor = new GridHelper(size, size / 10, cMinor, cMinor);
    const major = new GridHelper(size, size / 50, cMajor, cMajor);
    for (const g of [minor, major]) {
      g.rotation.x = Math.PI / 2;
      (g.material as Material).depthWrite = false;
      g.renderOrder = -2;
    }
    const axes = new LineSegments(
      new BufferGeometry().setAttribute(
        'position',
        new BufferAttribute(new Float32Array([0, 0, 0.01, size / 2, 0, 0.01, 0, 0, 0.01, 0, size / 2, 0.01]), 3),
      ),
      new LineBasicMaterial({ vertexColors: false, color: 0x8a5a5a }),
    );
    const yAxis = new LineSegments(
      new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0.01, 0, size / 2, 0.01]), 3)),
      new LineBasicMaterial({ color: 0x5a8a5f }),
    );
    const xAxis = new LineSegments(
      new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0.01, size / 2, 0, 0.01]), 3)),
      new LineBasicMaterial({ color: 0x9a5a5f }),
    );
    void axes;
    this.gridGroup.add(minor, major, xAxis, yAxis);
  }

  // ------------------------------------------------------------------ geometry cache

  private acquireGeometry(mesh: MeshData): BufferGeometry {
    let rec = this.geometries.get(mesh);
    if (!rec) {
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(mesh.positions, 3));
      g.setIndex(new BufferAttribute(mesh.indices, 1));
      g.computeBoundingBox();
      g.computeBoundingSphere();
      rec = { geometry: g, refs: 0 };
      this.geometries.set(mesh, rec);
      this.attachBVH(mesh, g);
    }
    rec.refs++;
    return rec.geometry;
  }

  private releaseGeometry(mesh: MeshData) {
    const rec = this.geometries.get(mesh);
    if (!rec) return;
    rec.refs--;
    if (rec.refs <= 0) {
      rec.geometry.dispose();
      this.geometries.delete(mesh);
    }
  }

  private attachBVH(mesh: MeshData, g: BufferGeometry) {
    const e = meshEntry(mesh);
    if (e.bvh && !g.boundsTree) {
      try {
        g.boundsTree = MeshBVH.deserialize(e.bvh as never, g, { setIndex: false });
      } catch (err) {
        console.warn('BVH deserialise failed', err);
      }
    }
  }

  private onMeshEntry(mesh: MeshData) {
    const rec = this.geometries.get(mesh);
    if (rec) this.attachBVH(mesh, rec.geometry);
    // edges / section might need refresh
    if (this.state) this.sync(this.state);
  }

  // ------------------------------------------------------------------ sync

  sync(s: AppState) {
    const prev = this.state;
    this.state = s;
    if (!s.polyMode && this.poly) this.cancelPolyline();
    if (!prev || prev.appearance !== s.appearance) {
      const bg = viewportBackground(s.appearance);
      this.container.style.background = bg.css;
      if (this.gridLight !== bg.light) {
        this.gridLight = bg.light;
        this.gridSize = 0; // rebuild with matching line colours
        this.buildGrid(this.lastGridSize);
      }
    }
    const ns = s.settings.normals;
    orientationUniforms.uOrient.value = ns.orientation ? 1 : 0;
    orientationUniforms.uFrontColor.value.set(ns.frontColor);
    orientationUniforms.uBackColor.value.set(ns.backColor);
    if (!prev || prev.orthographic !== s.orthographic) this.setOrthographic(s.orthographic);
    this.gridGroup.visible = s.showGrid && !s.buildView;
    this.syncBuildVolume(s);

    // clip plane (world)
    // keep the side below each plane: three clips where n·x + c < 0
    const clipKey = s.clipEnabled ? JSON.stringify(s.clip) : '';
    if (clipKey !== this.clipKey) {
      this.clipKey = clipKey;
      this.clipPlanes = s.clipEnabled ? planesFromSettings(s.clip).map((p) => new Plane(new Vector3(-p.normal[0], -p.normal[1], -p.normal[2]), p.constant)) : [];
      this.clipCorner = s.clip.combine !== 'common';
      this.clipShow = s.clip.show ?? 'solid';
    }
    this.clipScope = s.clipEnabled && s.clip.scope === 'selected' ? new Set(s.selection) : null;

    const seen = new Set<string>();
    const selected = new Set(s.selection);
    const ghosted = new Set(s.preview?.replaces ?? []);
    s.parts.forEach((part, index) => {
      seen.add(part.id);
      let obj = this.objects.get(part.id);
      if (!obj) obj = this.createObject(part);
      else if (obj.part.mesh !== part.mesh) this.swapMesh(obj, part);
      obj.part = part;
      this.updateObject(obj, s, index, selected.has(part.id), ghosted.has(part.id));
    });
    for (const [id, obj] of this.objects) if (!seen.has(id)) this.removeObject(id, obj);

    this.syncGizmo(s);
    this.syncPlaceBox();
    this.syncPreview(s);
    this.syncOverlays(s);
    this.syncAnnotations(s);
    this.syncDimensions(s);
    this.syncMarkers(s);
    this.syncAlignPairs(s);
    // a pick that ended (or changed) leaves no hover highlight behind
    if ((!prev || prev.pickMode !== s.pickMode || prev.triEdit !== s.triEdit) && this.hoverGroup.children.length && !this.pointPicking()) this.clearHover();
    if (s.pickMode !== 'brush') this.hideBrushRing();
    this.syncSupportPoints(s);
    this.syncContourPick(s);
    this.updateGridSize(s);
    this.requestRender();
  }

  private createObject(part: Part): PartObject {
    const group = new Group();
    group.name = part.id;
    const geometry = this.acquireGeometry(part.mesh);
    const material = createPartMaterial(part.color, !!part.sheet);
    const mesh = new Mesh(geometry, material);
    mesh.userData.partId = part.id;
    const overlay = new Group();
    group.add(mesh, overlay);
    this.partsGroup.add(group);
    const obj: PartObject = { part, group, mesh, material, overlay };
    this.objects.set(part.id, obj);
    return obj;
  }

  private swapMesh(obj: PartObject, part: Part) {
    this.releaseGeometry(obj.part.mesh);
    obj.mesh.geometry = this.acquireGeometry(part.mesh);
    if (obj.edges) {
      obj.edges.geometry.dispose();
      obj.group.remove(obj.edges);
      obj.edges = undefined;
      obj.edgesFor = undefined;
    }
    for (const c of obj.caps ?? []) {
      for (const m of c.stencil.children) (m as Mesh).geometry = obj.mesh.geometry;
      c.sectionKey = undefined;
    }
    obj.overlayKey = undefined;
  }

  private removeObject(id: string, obj: PartObject) {
    if (this.gizmo.object === obj.group) this.gizmo.detach();
    this.releaseGeometry(obj.part.mesh);
    obj.material.dispose();
    obj.edges?.geometry.dispose();
    for (const c of obj.caps ?? []) {
      c.section?.geometry.dispose();
      this.capsGroup.remove(c.cap);
    }
    if (obj.selBox) this.overlayGroup.remove(obj.selBox);
    this.partsGroup.remove(obj.group);
    this.objects.delete(id);
  }

  private applyTransform(group: Object3D, t: Transform) {
    group.position.set(...t.position);
    group.quaternion.copy(quaternionOf(t));
    group.scale.set(...t.scale);
    group.updateMatrixWorld(true);
  }

  private updateObject(obj: PartObject, s: AppState, index: number, selected: boolean, ghost: boolean) {
    const { part, group, material } = obj;
    if ((!this.draggingGizmo || this.gizmo.object !== group) && !this.placing?.items.some((i) => i.obj === obj) && !this.turning?.items.some((i) => i.obj === obj)) this.applyTransform(group, part.transform);
    group.visible = part.visible;

    // material per display mode
    const mode = s.display;
    // selected parts all take the one selection colour (with a little glow), the rest their own colour
    const color = new Color(selected ? s.appearance.selection : part.color);
    material.color.copy(color);
    material.emissive.copy(selected ? color.clone().multiplyScalar(0.18) : new Color(0));
    material.wireframe = mode === 'wireframe';
    // the part's own transparency (parts list): half or x-ray
    const own = part.opacity ?? 1;
    const xray = mode === 'xray' || ghost || own < 1;
    material.transparent = xray;
    material.opacity = ghost ? 0.12 : mode === 'xray' ? Math.min(0.28, own) : own;
    material.depthWrite = !xray;
    // clipping plane count / transparency are picked up by the renderer without a program rebuild
    this.clipMaterial(material, this.inClip(part.id));

    // feature edges
    const seeThrough = own <= 0.3;
    const wantEdges = (mode === 'edges' || mode === 'xray' || seeThrough) && !ghost && part.visible;
    if (wantEdges) {
      const e = meshEntry(part.mesh);
      if (e.edges && obj.edgesFor !== e.edges) {
        if (obj.edges) {
          obj.edges.geometry.dispose();
          group.remove(obj.edges);
        }
        const g = new BufferGeometry().setAttribute('position', new BufferAttribute(e.edges, 3));
        obj.edges = new LineSegments(g, new LineBasicMaterial({ color: 0x0b0d10, transparent: true, opacity: 0.85 }));
        obj.edgesFor = e.edges;
        group.add(obj.edges);
      } else if (!e.edges) {
        this.edgeRequest?.(part.mesh);
      }
    }
    if (obj.edges) {
      obj.edges.visible = wantEdges;
      const lm = obj.edges.material as LineBasicMaterial;
      lm.color.set(mode === 'xray' || seeThrough ? color : new Color(0x0b0d10));
      this.clipMaterial(lm, this.inClip(part.id));
    }

    // selection bounding box (the Dimensions tab draws its own exact box)
    if (selected && part.visible && !(this.state && this.state.settings.dimensions.showDims && !this.state.settings.dimensions.hide && !this.state.infoOnly && (this.state.tool === 'dimensions' || this.state.tool === 'measure'))) {
      if (!obj.selBox) {
        obj.selBox = new Box3Helper(new Box3(), ACCENT);
        (obj.selBox.material as LineBasicMaterial).transparent = true;
        (obj.selBox.material as LineBasicMaterial).opacity = 0.55;
        this.overlayGroup.add(obj.selBox);
      }
      const geomBox = obj.mesh.geometry.boundingBox!;
      obj.selBox.box.copy(geomBox).applyMatrix4(group.matrixWorld);
      obj.selBox.visible = true;
    } else if (obj.selBox) obj.selBox.visible = false;

    // sheets (support walls, surfaces) have no inside: no section caps, which would fill the whole area behind them
    this.updateClipCaps(obj, index, part.visible && !ghost && !part.sheet && this.inClip(part.id));
  }

  /** Called by the canvas component to fetch edges lazily. */
  edgeRequest: ((mesh: MeshData) => void) | null = null;

  // ------------------------------------------------------------------ clipping caps

  private updateClipCaps(obj: CapHost, index: number, visible: boolean) {
    const planes = this.clipPlanes;
    const caps = (obj.caps ??= []);
    caps.forEach((c, i) => {
      const on = visible && i < planes.length;
      c.stencil.visible = c.cap.visible = on;
      if (c.section) c.section.visible = on;
    });
    if (!visible) return;
    planes.forEach((plane, i) => {
      const c = caps[i] ?? (caps[i] = this.makeCapSet(obj));
      // the stencil counts the part cut by this plane alone; the cap and outline are then cut by the
      // other planes: kept where they keep the part, or (corner cut-away) where they all cut it away
      const others = planes.filter((_, j) => j !== i);
      const capClip = this.clipCorner && planes.length > 1 ? others.map((q) => q.clone().negate()) : others;
      const filled = this.clipShow === 'solid';
      const outlineOnly = this.clipShow === 'outline';
      c.stencil.visible = filled;
      const base = index * 12 + i * 3;
      for (const m of c.stencil.children) {
        ((m as Mesh).material as Material).clippingPlanes = [plane];
        m.renderOrder = base + 1;
      }
      const cap = c.cap;
      cap.visible = filled;
      cap.renderOrder = base + 2;
      const capMat = cap.material as MeshStandardMaterial;
      capMat.clippingPlanes = capClip.length ? capClip : null;
      capMat.clipIntersection = false;
      capMat.color.set(obj.part.color).multiplyScalar(0.62);
      // size and place the cap plane to cover the part
      const sphere = obj.mesh.geometry.boundingSphere!.clone().applyMatrix4(obj.group.matrixWorld);
      const center = plane.projectPoint(sphere.center, new Vector3());
      cap.position.copy(center);
      cap.lookAt(center.clone().sub(plane.normal));
      cap.scale.setScalar(sphere.radius * 2.2 + 1);
      cap.updateMatrixWorld();

      // BVH-accelerated section outline (local space)
      const g = obj.mesh.geometry;
      const key = `${plane.normal.toArray().join()},${plane.constant},${obj.group.matrixWorld.elements.join()},${!!g.boundsTree}`;
      if (c.sectionKey !== key) {
        c.sectionKey = key;
        if (c.section) {
          c.section.geometry.dispose();
          obj.group.remove(c.section);
          c.section = undefined;
        }
        const bvh = g.boundsTree as MeshBVH | undefined;
        if (bvh) {
          const inv = new Matrix4().copy(obj.group.matrixWorld).invert();
          const local = plane.clone().applyMatrix4(inv);
          const seg = sectionSegments(bvh, local);
          if (seg.length) {
            c.section = new LineSegments(
              new BufferGeometry().setAttribute('position', new BufferAttribute(seg, 3)),
              new LineBasicMaterial({ color: 0x0b0d10, depthTest: true }),
            );
            obj.group.add(c.section);
          }
        }
      }
      if (c.section) {
        c.section.visible = true;
        c.section.renderOrder = base + 2.5;
        // outline only: the whole part stays, and the section line shows through it in the accent colour
        const lm = c.section.material as LineBasicMaterial;
        lm.clippingPlanes = capClip.length && !outlineOnly ? capClip : null;
        lm.depthTest = !outlineOnly;
        lm.color.set(outlineOnly ? ACCENT : 0x0b0d10);
        if (outlineOnly) c.section.renderOrder = 999;
      }
    });
  }

  private makeCapSet(obj: CapHost): CapSet {
    const base = {
      depthWrite: false,
      depthTest: false,
      colorWrite: false,
      stencilWrite: true,
      stencilFunc: AlwaysStencilFunc,
    };
    const back = new MeshBasicMaterial({
      ...base,
      side: BackSide,
      stencilFail: IncrementWrapStencilOp,
      stencilZFail: IncrementWrapStencilOp,
      stencilZPass: IncrementWrapStencilOp,
    });
    const front = new MeshBasicMaterial({
      ...base,
      side: FrontSide,
      stencilFail: DecrementWrapStencilOp,
      stencilZFail: DecrementWrapStencilOp,
      stencilZPass: DecrementWrapStencilOp,
    });
    const stencil = new Group();
    stencil.add(new Mesh(obj.mesh.geometry, back), new Mesh(obj.mesh.geometry, front));
    obj.group.add(stencil);
    const capMat = new MeshStandardMaterial({
      color: 0xffffff,
      metalness: 0,
      roughness: 0.9,
      side: DoubleSide,
      stencilWrite: true,
      stencilRef: 0,
      stencilFunc: NotEqualStencilFunc,
      stencilFail: ReplaceStencilOp,
      stencilZFail: ReplaceStencilOp,
      stencilZPass: ReplaceStencilOp,
    });
    const cap = new Mesh(new PlaneGeometry(1, 1), capMat);
    cap.onAfterRender = (r) => r.clearStencil();
    cap.raycast = () => {};
    this.capsGroup.add(cap);
    return { stencil, cap };
  }

  // ------------------------------------------------------------------ gizmo

  /** pick & place snap step, mm (0 = off) */
  private placeSnap = 0;
  /** pick & place: translation axes locked per part id */
  private placeLocks: Record<string, [boolean, boolean, boolean]> | null = null;

  /** the gizmo on several objects at once: an invisible pivot at their middle, and where each object started */
  private multiPivot = new Object3D();
  private multi: { key: string; groups: Group[]; ids: string[]; pivotStart: Matrix4; starts: Matrix4[]; own: boolean } | null = null;
  /** mark at the vertex the parts turn about */
  private pivotMark: Points | null = null;

  private syncGizmo(s: AppState) {
    const snap = s.snap?.on ? s.snap : null;
    this.gizmo.setTranslationSnap(snap && snap.move > 0 ? snap.move : null);
    this.gizmo.setRotationSnap(snap && snap.rotate > 0 ? (snap.rotate * Math.PI) / 180 : null);
    this.placeSnap = snap && snap.move > 0 ? snap.move : 0;
    this.turnSnap = snap && snap.rotate > 0 ? snap.rotate : 0;
    const sel = s.selection.length === 1 ? this.objects.get(s.selection[0]) : undefined;
    const can =
      sel && !sel.part.locked && sel.part.visible && s.tool === 'transform' && s.gizmo !== 'none' && s.gizmo !== 'place' && !s.preview && !s.pickMode &&
      !(s.gizmo === 'rotate' && sel.part.lockRotation);
    // locked axes (Build generation): hide their handles; rotation rings are then about the world axes
    const locks = s.gizmoLocks ? (s.gizmo === 'rotate' ? s.gizmoLocks.r : s.gizmoLocks.t) : null;
    this.gizmo.showX = !locks?.[0];
    this.gizmo.showY = !locks?.[1];
    this.gizmo.showZ = !locks?.[2];
    this.placeLocks = s.placeLocks ?? null;
    // several objects selected: one gizmo moves / turns them together about their middle.
    // Mesh prep with nothing selected: the gizmo takes every part
    const ids = s.selection.length || s.buildView ? s.selection : s.parts.map((p) => p.id);
    // Rotate about a picked vertex (Mesh prep): the handle sits on that vertex, also for a single part
    const about = s.buildView || s.gizmo !== 'rotate' ? 'own' : s.rotateAbout ?? 'own';
    const point = about === 'point' && s.rotatePoint ? s.rotatePoint : null;
    this.showPivotMark(s.tool === 'transform' && s.gizmo === 'rotate' && !s.buildView && s.rotateAbout === 'point' ? s.rotatePoint ?? null : null);
    const several = (point ? ids.length > 0 : !sel && ids.length > 1) && s.tool === 'transform' && (s.gizmo === 'translate' || s.gizmo === 'rotate') && !s.preview && !s.pickMode;
    const groups = several
      ? ids.map((id) => this.objects.get(id)).filter((o): o is PartObject => !!o && !o.part.locked && o.part.visible && !(s.gizmo === 'rotate' && o.part.lockRotation))
      : [];
    if (several && groups.length > (point ? 0 : 1)) {
      const key = groups.map((o) => o.part.id).join('|') + `|${about}|${point ? point.join() : ''}`;
      if (!this.draggingGizmo && (this.multi?.key !== key || this.gizmo.object !== this.multiPivot)) {
        const box = new Box3();
        for (const o of groups) {
          o.group.updateMatrixWorld();
          const gb = o.mesh.geometry.boundingBox;
          if (gb) box.union(gb.clone().applyMatrix4(o.group.matrixWorld));
        }
        if (!this.multiPivot.parent) this.scene.add(this.multiPivot);
        if (point) this.multiPivot.position.set(...point);
        else box.getCenter(this.multiPivot.position);
        this.multiPivot.quaternion.identity();
        this.multiPivot.updateMatrixWorld();
        this.multi = { key, groups: groups.map((o) => o.group), ids: groups.map((o) => o.part.id), pivotStart: new Matrix4(), starts: [], own: about === 'own' };
        this.gizmo.attach(this.multiPivot);
      }
      this.gizmo.setMode(s.gizmo === 'rotate' ? 'rotate' : 'translate');
      this.gizmo.setSpace('world');
      this.gizmoHelper.visible = true;
      return;
    }
    this.multi = null;
    if (can && !(locks && locks.every(Boolean))) {
      if (this.gizmo.object !== sel.group) this.gizmo.attach(sel.group);
      this.gizmo.setMode(s.gizmo === 'rotate' ? 'rotate' : 'translate');
      this.gizmo.setSpace(s.gizmo === 'rotate' && !s.gizmoLocks ? 'local' : 'world');
      this.gizmoHelper.visible = true;
    } else {
      if (this.gizmo.object) this.gizmo.detach();
      this.gizmoHelper.visible = false;
    }
  }

  private showPivotMark(at: Vec3 | null) {
    if (!at) {
      if (this.pivotMark?.visible) {
        this.pivotMark.visible = false;
        this.requestRender();
      }
      return;
    }
    if (!this.pivotMark) {
      this.pivotMark = new Points(
        new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(3), 3)),
        new PointsMaterial({ color: 0xff3bd4, size: 14, sizeAttenuation: false, depthTest: false, transparent: true, map: discTexture(), alphaTest: 0.3 }),
      );
      this.pivotMark.renderOrder = 1004;
      this.pivotMark.raycast = () => {};
      this.scene.add(this.pivotMark);
    }
    this.pivotMark.visible = true;
    if (!this.pivotMark.position.equals(new Vector3(...at))) {
      this.pivotMark.position.set(...at);
      this.requestRender();
    }
  }

  /**
   * World position of the part vertex nearest to the cursor (within 60 px):
   * on the part under the cursor, or beside the parts the nearest one of any part.
   */
  vertexAt(clientX: number, clientY: number): Vec3 | null {
    const near = this.pick(clientX, clientY);
    const hit = near ? this.objects.get(near.partId) : undefined;
    const pool = hit ? [hit] : [...this.objects.values()].filter((o) => o.part.visible);
    let best: Vec3 | null = null, bd = Infinity;
    for (const o of pool) {
      const v = this.nearestVertexScreen(o.part.id, clientX, clientY, 60);
      if (v < 0) continue;
      const P = o.part.mesh.positions;
      const at = new Vector3(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]).applyMatrix4(o.group.matrixWorld);
      const w: Vec3 = [at.x, at.y, at.z];
      const sc = this.toScreen(w);
      const d = Math.hypot(sc[0] - clientX, sc[1] - clientY);
      if (d < bd) {
        bd = d;
        best = w;
      }
    }
    return best;
  }

  private commitGizmo() {
    const g = this.gizmo.object;
    if (!g) return;
    if (this.multi && g === this.multiPivot) {
      const moves = this.multi.groups.map((o, i) => ({
        id: this.multi!.ids[i],
        t: { position: [round(o.position.x), round(o.position.y), round(o.position.z)] as Vec3, rotation: eulerDegFromQuaternion(o.quaternion as Quaternion), scale: [o.scale.x, o.scale.y, o.scale.z] as Vec3 },
      }));
      // the pivot is placed again at the new middle on the next sync
      this.multi = { ...this.multi, key: '' };
      if (this.cb.onTransformsEnd) this.cb.onTransformsEnd(moves);
      else for (const m of moves) this.cb.onTransformEnd(m.id, m.t);
      return;
    }
    const id = g.name;
    const t: Transform = {
      position: [round(g.position.x), round(g.position.y), round(g.position.z)],
      rotation: eulerDegFromQuaternion(g.quaternion as Quaternion),
      scale: [g.scale.x, g.scale.y, g.scale.z],
    };
    this.cb.onTransformEnd(id, t);
  }

  // ------------------------------------------------------------------ preview & overlays

  /** preview meshes, each in its own group so it can get section caps */
  private previewHosts: CapHost[] = [];

  private syncPreview(s: AppState) {
    const p = s.preview;
    if (this.previewKey !== p) {
      this.previewKey = p;
      for (const h of this.previewHosts) for (const c of h.caps ?? []) {
        c.section?.geometry.dispose();
        this.capsGroup.remove(c.cap);
      }
      this.previewHosts = [];
      this.previewGroup.traverse((c) => {
        if (c instanceof Mesh || c instanceof LineSegments) {
          // stencil meshes share the preview geometry, section outlines are freed with their caps above
          if (c.userData.previewMesh) c.geometry.dispose();
          (c.material as Material).dispose();
        }
      });
      this.previewGroup.clear();
      if (p) {
        for (const pm of p.meshes) {
          const g = new BufferGeometry();
          g.setAttribute('position', new BufferAttribute(pm.mesh.positions, 3));
          g.setIndex(new BufferAttribute(pm.mesh.indices, 1));
          g.computeBoundingSphere();
          const m = createPartMaterial(pm.color);
          m.emissive.set(pm.color).multiplyScalar(0.12);
          if (p.xray) {
            // see-through, so the inside (lattice, inner wall) shows
            m.transparent = true;
            m.opacity = 0.3;
            m.depthWrite = false;
          }
          const mesh = new Mesh(g, m);
          mesh.raycast = () => {};
          mesh.userData.previewMesh = true;
          const group = new Group();
          group.add(mesh);
          this.previewGroup.add(group);
          this.previewHosts.push({ mesh, group, part: { color: pm.color } });
        }
        if (p.lines && p.lines.length) {
          const g = new BufferGeometry().setAttribute('position', new BufferAttribute(p.lines, 3));
          const l = new LineSegments(g, new LineBasicMaterial({ color: ACCENT }));
          l.userData.previewMesh = true;
          this.previewGroup.add(l);
        }
      }
    }
    // the clip planes cut the preview too, with caps, so it can be checked inside before Apply
    this.previewHosts.forEach((h, i) => {
      this.clipMaterial(h.mesh.material as Material);
      this.updateClipCaps(h, 1000 + i, true);
    });
  }


  private syncOverlays(s: AppState) {
    // per-part overlays: analysis highlights, face selection
    for (const obj of this.objects.values()) {
      const a = s.analysis[obj.part.id];
      // problems stay highlighted in every repair tab (fix, shells, combine, edit)
      const analysis = a && a.mesh === obj.part.mesh && s.tool === 'repair' ? a : null;
      const ef = s.tool === 'repair' && s.errorFocus?.partId === obj.part.id && s.errorFocus.mesh === obj.part.mesh ? s.errorFocus : null;
      const thk = (s.tool === 'measure' || s.tool === 'dimensions') && s.settings.thickness.show && s.thickness[obj.part.id]?.mesh === obj.part.mesh ? s.thickness[obj.part.id] : null;
      const thkSet = s.settings.thickness;
      const fs = s.faceSelection?.partId === obj.part.id && (s.tool === 'extrude' || s.tool === 'perforate' || s.tool === 'solidify' || s.tool === 'remesh') ? s.faceSelection : null;
      const hl = s.settings.highlight;
      const inRepair = s.tool === 'repair';
      const ix = inRepair ? s.intersections[obj.part.id] : undefined;
      const inter = ix && ix.mesh === obj.part.mesh ? ix : null;
      const showNormals = inRepair && s.repairTab === 'fix' && s.settings.normals.show;
      const analysisFor = a;
      const picks = (Object.entries(s.facePicks) as [string, NonNullable<AppState['facePicks'][keyof AppState['facePicks']]>][]).filter(
        ([slot, p]) =>
          p.partId === obj.part.id &&
          p.mesh === obj.part.mesh &&
          ((inRepair && s.repairTab === 'fix' && slot === 'flip') ||
            (s.tool === 'align' && slot.startsWith('align')) ||
            (s.tool === 'props' && slot.startsWith('props')) ||
            (s.tool === 'texture' && slot === 'texture') ||
            (s.tool === 'offset' && slot === 'offset')),
      );
      const sv = inRepair && s.repairTab === 'shells' && s.shellView?.partId === obj.part.id && s.shellView.mesh === obj.part.mesh ? s.shellView : null;
      const te = ((inRepair && s.repairTab === 'edit') || s.workspace !== 'build') && s.triEdit?.partId === obj.part.id && s.triEdit.mesh === obj.part.mesh ? s.triEdit : null;
      const blend = s.tool === 'blend' ? s.blendEdges.filter((e) => e.partId === obj.part.id && e.mesh === obj.part.mesh) : [];
      // the colours the file came with (View bar → Original colours); not on see-through or wireframe parts
      const fc = s.fileColors && (s.display === 'shaded' || s.display === 'edges') && (obj.part.opacity ?? 1) >= 1 && !thk ? faceColorsOf(obj.part.mesh) : undefined;
      const fcSel = !!fc && s.selection.includes(obj.part.id);
      const key = `${analysis ? 'a' : ''}${hl.open}${hl.nonManifold}${hl.flipped}${hl.holeIndex}|${fs ? this.refId(fs.tris) + ':' + fs.seed : ''}|${showNormals ? `${s.settings.normals.outColor}${s.settings.normals.inColor}${a?.mesh === obj.part.mesh ? 'a' : ''}` : ''}|${picks.map(([k, p]) => k + p.seed + ':' + this.refId(p.tris)).join()}|${sv ? sv.selected.join(',') + ':' + sv.hover + ':' + sv.isolate : ''}|${te ? this.refId(te.tris) + ':' + te.verts.join(',') + ':' + this.refId(te.bridgeA ?? []) + ':' + this.refId(te.bridgeB ?? []) : ''}|${blend.length ? this.refId(s.blendEdges) : ''}|${ef ? this.refId(ef.group) : ''}|${thk ? `${this.refId(thk.result)}:${thkSet.view}:${thkSet.limit}:${thkSet.scaleMin}:${thkSet.scaleMax}` : ''}|${fc ? (fcSel ? s.appearance.selection : 'c') : ''}`;
      // hidden shells (Shells and Edit tabs): draw only the other triangles (draw groups need a material array;
      // picking skips triangles outside the groups)
      const svh =
        inRepair && (s.repairTab === 'shells' || s.repairTab === 'edit') && s.shellView?.partId === obj.part.id && s.shellView.mesh === obj.part.mesh && s.shellView.hidden?.length
          ? s.shellView
          : null;
      const hiddenKey = svh ? this.refId(svh.hidden!) + ':' + this.refId(svh.shellOfTri) : '';
      if ((obj.hiddenKey ?? '') !== hiddenKey) {
        obj.hiddenKey = hiddenKey;
        const g = obj.mesh.geometry;
        g.clearGroups();
        if (svh) {
          const hide = new Set(svh.hidden);
          const nt = svh.shellOfTri.length;
          let start = -1;
          for (let t = 0; t <= nt; t++) {
            const shown = t < nt && !hide.has(svh.shellOfTri[t]);
            if (shown && start < 0) start = t;
            else if (!shown && start >= 0) {
              g.addGroup(start * 3, (t - start) * 3, 0);
              start = -1;
            }
          }
          if (!g.groups.length) g.addGroup(0, 0, 0);
          obj.mesh.material = [obj.material];
        } else obj.mesh.material = obj.material;
      }
      // isolate: ghost the whole part, the selected shells are drawn as an overlay
      const ghostForShells = !!(sv && sv.isolate && sv.selected.length);
      obj.material.transparent = obj.material.transparent || ghostForShells;
      if (ghostForShells) {
        obj.material.opacity = 0.1;
        obj.material.depthWrite = false;
      }
      if (
        obj.overlayKey === key &&
        obj.overlay.userData.analysis === analysis &&
        obj.overlay.userData.fs === fs &&
        obj.overlay.userData.inter === inter &&
        obj.overlay.userData.mesh === obj.part.mesh &&
        obj.overlay.userData.te === te
      )
        continue;
      obj.overlayKey = key;
      obj.overlay.userData = { analysis, fs, inter, mesh: obj.part.mesh, te };
      disposeChildren(obj.overlay);
      if (sv) {
        const trisOf = (ids: Set<number>) => {
          const out: number[] = [];
          for (let t = 0; t < sv.shellOfTri.length; t++) if (ids.has(sv.shellOfTri[t])) out.push(t);
          return Uint32Array.from(out);
        };
        if (sv.selected.length) {
          const m = triMesh(obj.part.mesh, trisOf(new Set(sv.selected)), sv.isolate ? new Color(obj.part.color).getHex() : 0x22d3ee);
          if (!sv.isolate) {
            (m.material as MeshBasicMaterial).transparent = true;
            (m.material as MeshBasicMaterial).opacity = 0.55;
          }
          obj.overlay.add(m);
        }
        if (sv.hover !== null && !sv.selected.includes(sv.hover)) {
          const m = triMesh(obj.part.mesh, trisOf(new Set([sv.hover])), ACCENT_HEX);
          (m.material as MeshBasicMaterial).transparent = true;
          (m.material as MeshBasicMaterial).opacity = 0.6;
          obj.overlay.add(m);
        }
      }
      if (te) {
        if (te.tris.length) obj.overlay.add(triMesh(obj.part.mesh, Uint32Array.from(te.tris), MARK_COLOR, true));
        const mp = obj.part.mesh.positions;
        const segOf = (edges: [number, number][]) => {
          const out = new Float32Array(edges.length * 6);
          edges.forEach(([a, b], i) => out.set([mp[a * 3], mp[a * 3 + 1], mp[a * 3 + 2], mp[b * 3], mp[b * 3 + 1], mp[b * 3 + 2]], i * 6));
          return out;
        };
        if (te.bridgeA?.length) obj.overlay.add(this.fatLines(segOf(te.bridgeA), '#ffea00', 5));
        if (te.bridgeB?.length) obj.overlay.add(this.fatLines(segOf(te.bridgeB), '#00e5ff', 5));
        if (te.verts.length) {
          const pos = te.verts.flatMap((v) => [obj.part.mesh.positions[v * 3], obj.part.mesh.positions[v * 3 + 1], obj.part.mesh.positions[v * 3 + 2]]);
          const pts = new Points(
            new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(pos), 3)),
            new PointsMaterial({ color: 0xff3bd4, size: 12, sizeAttenuation: false, depthTest: false, transparent: true }),
          );
          pts.renderOrder = 1004;
          obj.overlay.add(pts);
          if (te.verts.length === 2) obj.overlay.add(lines(new Float32Array(pos), 0xff3bd4, true));
        }
      }
      if (inter) {
        if (inter.report.intersecting.length) obj.overlay.add(triMesh(obj.part.mesh, inter.report.intersecting, 0xff7a1a));
        if (inter.report.overlapping.length) obj.overlay.add(triMesh(obj.part.mesh, inter.report.overlapping, 0x22d3ee));
      }
      if (showNormals) {
        const size = obj.mesh.geometry.boundingSphere?.radius ?? 10;
        const nset = s.settings.normals;
        // inward = triangles that analysis found inverted relative to the outside
        const flipped = analysisFor && analysisFor.mesh === obj.part.mesh ? analysisFor.report.highlights.flippedTriangles : null;
        const segs = faceNormalSegmentsSplit(obj.part.mesh, Math.max(0.2, size * 0.04), flipped, 40000);
        if (segs.outward.length) obj.overlay.add(lines(segs.outward, new Color(nset.outColor).getHex(), false));
        if (segs.inward.length) obj.overlay.add(lines(segs.inward, new Color(nset.inColor).getHex(), true));
      }
      if (blend.length) {
        const seg = new Float32Array(blend.length * 6);
        blend.forEach((e, i) => seg.set([...e.a, ...e.b], i * 6));
        obj.overlay.add(this.fatLines(seg, '#ff9100', 5));
      }
      for (const [slot, p] of picks) {
        const color = slot === 'flip' ? 0xd040ff : slot.endsWith('Source') || slot.endsWith('A') ? 0xffd23f : 0x22d3ee;
        const m = triMesh(obj.part.mesh, p.tris, color);
        (m.material as MeshBasicMaterial).transparent = true;
        (m.material as MeshBasicMaterial).opacity = 0.6;
        obj.overlay.add(m);
      }
      if (analysis) {
        const h = analysis.report.highlights;
        // thick lines in colours picked to contrast with the part and with each other
        // contrast with the colour the part is drawn in (the selection colour when selected)
        const hc = highlightColors('#' + obj.material.color.getHexString());
        if (hl.open && h.openEdges.length) obj.overlay.add(this.fatLines(h.openEdges, hc.open, 3.5));
        if (hl.open && h.crackEdges?.length) obj.overlay.add(this.fatLines(h.crackEdges, hc.crack, 3.5));
        if (hl.nonManifold && h.nonManifoldEdges.length) obj.overlay.add(this.fatLines(h.nonManifoldEdges, hc.nonManifold, 3.5));
        if (hl.flipped && h.flippedTriangles.length) obj.overlay.add(triMesh(obj.part.mesh, h.flippedTriangles, 0xd040ff));
        if (h.degenerateTriangles.length) obj.overlay.add(triMesh(obj.part.mesh, h.degenerateTriangles, 0x00e0ff));
        if (h.duplicateTriangles?.length) obj.overlay.add(triMesh(obj.part.mesh, h.duplicateTriangles, 0xffd400));
        if (h.internalWalls?.length) obj.overlay.add(triMesh(obj.part.mesh, h.internalWalls, 0x00e68a));
        if (hl.holeIndex !== null) {
          const loop = analysis.report.loops[hl.holeIndex];
          if (loop) {
            const pos = obj.part.mesh.positions;
            const seg = new Float32Array(loop.vertices.length * 6);
            for (let i = 0; i < loop.vertices.length; i++) {
              const a0 = loop.vertices[i] * 3, b0 = loop.vertices[(i + 1) % loop.vertices.length] * 3;
              seg.set([pos[a0], pos[a0 + 1], pos[a0 + 2], pos[b0], pos[b0 + 1], pos[b0 + 2]], i * 6);
            }
            obj.overlay.add(lines(seg, ACCENT_HEX, true));
          }
        }
      }
      if (thk) {
        // wall thickness heat map (or only the thin areas), drawn over the part
        const r = thk.result;
        const lo = thkSet.scaleMin > 0 ? thkSet.scaleMin : r.min;
        const hi = thkSet.scaleMax > 0 ? thkSet.scaleMax : r.p95;
        const nt = r.values.length;
        const thinOnly = thkSet.view === 'thin';
        const keep: number[] = [];
        for (let t = 0; t < nt; t++) if (!thinOnly || r.values[t] < thkSet.limit) keep.push(t);
        const pos = new Float32Array(keep.length * 9), col = new Float32Array(keep.length * 9);
        const c: [number, number, number] = [0, 0, 0];
        keep.forEach((t, i) => {
          pos.set(r.display.subarray(t * 9, t * 9 + 9), i * 9);
          if (thinOnly) c.splice(0, 3, 1, 0.1, 0.45);
          else thicknessColor(r.values[t], lo, hi, c);
          for (let k = 0; k < 3; k++) col.set(c, i * 9 + k * 3);
        });
        if (keep.length) {
          const g = new BufferGeometry();
          g.setAttribute('position', new BufferAttribute(pos, 3));
          g.setAttribute('color', new BufferAttribute(col, 3));
          g.computeVertexNormals();
          const m = new Mesh(g, new MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }));
          m.raycast = () => {};
          m.renderOrder = 2;
          obj.overlay.add(m);
        }
      }
      if (fc) {
        const mesh = obj.part.mesh;
        const nt = mesh.indices.length / 3;
        const pos = new Float32Array(nt * 9), col = new Float32Array(nt * 9);
        const c = new Color();
        for (let t = 0; t < nt; t++) {
          c.setRGB(fc[t * 3] / 255, fc[t * 3 + 1] / 255, fc[t * 3 + 2] / 255, SRGBColorSpace);
          for (let k = 0; k < 3; k++) {
            const v = mesh.indices[t * 3 + k] * 3;
            pos.set(mesh.positions.subarray(v, v + 3), t * 9 + k * 3);
            col.set([c.r, c.g, c.b], t * 9 + k * 3);
          }
        }
        const g = new BufferGeometry();
        g.setAttribute('position', new BufferAttribute(pos, 3));
        g.setAttribute('color', new BufferAttribute(col, 3));
        // just in front of the part's own surface, behind its edge lines and the marking
        const mat = new MeshLambertMaterial({ vertexColors: true, flatShading: true, polygonOffset: true, polygonOffsetFactor: 0.75, polygonOffsetUnits: 0.75 });
        // a selected part keeps its colours, washed with the selection colour
        if (fcSel) mat.color.set(0xffffff).lerp(new Color(s.appearance.selection), 0.45);
        this.clipMaterial(mat, this.inClip(obj.part.id));
        const m = new Mesh(g, mat);
        m.raycast = () => {};
        obj.overlay.add(m);
      }
      if (ef) {
        // the problem the navigator zoomed to: thick white edges / bright triangles on top of everything
        const g = ef.group;
        if (g.segs) {
          obj.overlay.add(this.fatLines(g.segs, '#ffffff', 8));
          obj.overlay.add(this.fatLines(g.segs, '#ff1744', 4));
        }
        if (g.tris) {
          const m = triMesh(obj.part.mesh, g.tris, 0xffea00);
          (m.material as MeshBasicMaterial).depthTest = false;
          m.renderOrder = 1001;
          obj.overlay.add(m);
        }
        // a marker around tiny problems that would otherwise be hard to spot
        if (Math.hypot(g.max[0] - g.min[0], g.max[1] - g.min[1], g.max[2] - g.min[2]) < 2) {
          const c = [(g.min[0] + g.max[0]) / 2, (g.min[1] + g.max[1]) / 2, (g.min[2] + g.max[2]) / 2];
          const pts = new Points(
            new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(c), 3)),
            new PointsMaterial({ color: 0xff1744, size: 26, sizeAttenuation: false, depthTest: false, transparent: true, opacity: 0.35 }),
          );
          pts.renderOrder = 1005;
          obj.overlay.add(pts);
        }
      }
      if (fs) {
        const m = triMesh(obj.part.mesh, fs.tris, ACCENT_HEX);
        ((m.material as MeshBasicMaterial).opacity = 0.55), ((m.material as MeshBasicMaterial).transparent = true);
        obj.overlay.add(m);
      }
    }

    // world overlays: cut plane, drain holes
    const key = JSON.stringify([
      s.tool,
      s.tool === 'cut' ? [s.cutPlane, s.settings.cutMode] : null,
      s.tool === 'hollow' ? s.settings.hollow.drainHoles : null,
      s.tool === 'hollow' ? s.settings.hollow.drainDiameter : null,
      s.tool === 'hollow' ? s.settings.hollow.thickness : null,
      s.selection,
      !!s.preview,
    ]);
    if (key === this.overlayKey) return;
    this.overlayKey = key;
    for (const c of [...this.overlayGroup.children]) {
      if (c.userData.toolOverlay) {
        disposeChildren(c);
        this.overlayGroup.remove(c);
      }
    }
    const g = new Group();
    g.userData.toolOverlay = true;
    if (s.tool === 'cut' && !s.preview && (s.settings.cutMode === 'plane' || s.settings.cutMode === 'joint')) {
      const target = s.selection.map((id) => this.objects.get(id)).find(Boolean);
      const sphere = target
        ? target.mesh.geometry.boundingSphere!.clone().applyMatrix4(target.group.matrixWorld)
        : new Sphere(new Vector3(), 50);
      const shown = s.settings.cutMode === 'joint' ? [planeFromSettings(s.cutPlane)] : planesFromSettings(s.cutPlane);
      for (const p of shown) {
      const plane = new Plane(new Vector3(...p.normal), -p.constant);
      const center = plane.projectPoint(sphere.center, new Vector3());
      const quad = new Mesh(
        new PlaneGeometry(1, 1),
        new MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.18, side: DoubleSide, depthWrite: false }),
      );
      quad.position.copy(center);
      quad.lookAt(center.clone().add(plane.normal));
      quad.scale.setScalar(sphere.radius * 2.4 + 2);
      quad.raycast = () => {};
      const frame = new LineSegments(
        new BufferGeometry().setAttribute(
          'position',
          new BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, -0.5, -0.5, 0]), 3),
        ),
        new LineBasicMaterial({ color: ACCENT }),
      );
      quad.add(frame);
      g.add(quad);
      }
    }
    if (s.tool === 'hollow') {
      const h = s.settings.hollow;
      for (const d of h.drainHoles) {
        const len = h.thickness * 2 + 2;
        const cyl = new Mesh(
          new CylinderGeometry(h.drainDiameter / 2, h.drainDiameter / 2, len, 24),
          new MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.7, depthTest: false }),
        );
        const n = new Vector3(...d.normal).normalize();
        cyl.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), n);
        cyl.position.set(...d.point).addScaledVector(n, 1 - len / 2);
        cyl.renderOrder = 1000;
        cyl.raycast = () => {};
        g.add(cyl);
      }
    }
    this.overlayGroup.add(g);
  }

  private updateGridSize(s: AppState) {
    const b = new Box3();
    for (const o of this.objects.values()) {
      if (!o.part.visible) continue;
      const gb = o.mesh.geometry.boundingBox;
      if (gb) b.union(gb.clone().applyMatrix4(o.group.matrixWorld));
    }
    void s;
    const extent = b.isEmpty() ? 0 : Math.max(Math.abs(b.min.x), Math.abs(b.max.x), Math.abs(b.min.y), Math.abs(b.max.y));
    const size = Math.max(200, Math.ceil((extent * 2.4) / 100) * 100);
    this.buildGrid(size);
  }

  // ------------------------------------------------------------------ camera

  setOrthographic(on: boolean) {
    const target = this.controls.target.clone();
    if (on && this.camera !== this.ortho) {
      this.updateOrthoFrustum();
      this.ortho.position.copy(this.perspective.position);
      this.ortho.quaternion.copy(this.perspective.quaternion);
      this.ortho.up.copy(this.perspective.up);
      this.ortho.zoom = 1;
      this.ortho.updateProjectionMatrix();
      this.camera = this.ortho;
      this.ortho.add(this.headlight);
    } else if (!on && this.camera !== this.perspective) {
      // convert ortho zoom into a perspective distance
      const dir = new Vector3().subVectors(this.ortho.position, target).normalize();
      const halfH = (this.ortho.top - this.ortho.bottom) / 2 / this.ortho.zoom;
      const dist = halfH / Math.tan((this.perspective.fov * D2R) / 2);
      this.perspective.position.copy(target).addScaledVector(dir, dist);
      this.perspective.up.copy(this.ortho.up);
      this.camera = this.perspective;
      this.perspective.add(this.headlight);
    }
    this.controls.object = this.camera;
    this.gizmo.camera = this.camera;
    this.controls.update();
    this.requestRender();
  }

  private visibleBounds(selectionOnly: boolean): Box3 {
    const b = new Box3();
    const sel = new Set(this.state?.selection ?? []);
    for (const o of this.objects.values()) {
      if (!o.part.visible) continue;
      if (selectionOnly && sel.size && !sel.has(o.part.id)) continue;
      const gb = o.mesh.geometry.boundingBox;
      if (gb) b.union(gb.clone().applyMatrix4(o.group.matrixWorld));
    }
    const bv = this.state?.buildView;
    if (bv) b.union(new Box3(new Vector3(-bv.volume[0] / 2, -bv.volume[1] / 2, 0), new Vector3(bv.volume[0] / 2, bv.volume[1] / 2, bv.volume[2])));
    if (b.isEmpty()) b.set(new Vector3(-50, -50, 0), new Vector3(50, 50, 50));
    return b;
  }

  private pivotRing: HTMLDivElement | null = null;
  /** dotted circle in the middle of the view, shown while the view is rotated */
  private orbitZone: HTMLDivElement | null = null;
  /** the rotation in progress started inside the circle */
  private orbitInside = false;
  private orbitZoneRadius(): number {
    const el = this.renderer.domElement;
    return Math.min(el.clientWidth, el.clientHeight) * 0.3;
  }
  private pivotPoint: Vector3 | null = null;

  /** keep the rotation-centre ring on its point while the view turns */
  private placePivotRing() {
    if (!this.pivotRing || !this.pivotPoint) return;
    const el = this.renderer.domElement;
    // the camera has just moved: its matrices are only refreshed at the next render
    this.camera.updateMatrixWorld();
    const v = this.pivotPoint.clone().project(this.camera);
    this.pivotRing.style.left = `${el.offsetLeft + ((v.x + 1) / 2) * el.clientWidth}px`;
    this.pivotRing.style.top = `${el.offsetTop + ((1 - v.y) / 2) * el.clientHeight}px`;
  }

  fitView(selectionOnly = false) {
    const sphere = this.visibleBounds(selectionOnly).getBoundingSphere(new Sphere());
    const dir = new Vector3().subVectors(this.camera.position, this.controls.target).normalize();
    if (dir.lengthSq() === 0) dir.set(1, -1, 1).normalize();
    this.frame(sphere, dir, true);
  }

  /** Zoom to a world-space box (keeps the viewing direction), with some room around it. */
  frameBox(min: Vector3, max: Vector3) {
    const sphere = new Box3(min, max).getBoundingSphere(new Sphere());
    // small problems still get a few mm of context around them
    const whole = this.visibleBounds(false).getBoundingSphere(new Sphere());
    sphere.radius = Math.max(sphere.radius * 2.2, Math.min(whole.radius * 0.5, 4), 0.5);
    const dir = new Vector3().subVectors(this.camera.position, this.controls.target).normalize();
    if (dir.lengthSq() === 0) dir.set(1, -1, 1).normalize();
    this.frame(sphere, dir, true);
  }

  setView(v: ViewName) {
    const dirs: Record<ViewName, Vector3> = {
      top: new Vector3(0, -0.0001, 1),
      bottom: new Vector3(0, 0.0001, -1),
      front: new Vector3(0, -1, 0),
      back: new Vector3(0, 1, 0),
      side: new Vector3(1, 0, 0),
      iso: new Vector3(1, -1, 0.85),
    };
    const sphere = this.visibleBounds(false).getBoundingSphere(new Sphere());
    this.frame(sphere, dirs[v].normalize());
  }

  private cubeCursor = false;
  /** The view cube lights up the face, edge or corner under the cursor: the view a click goes to. */
  private hoverCube(e: PointerEvent | null) {
    const h = this.viewCube.hover(e?.clientX ?? 0, e?.clientY ?? 0, e ? this.renderer.domElement.getBoundingClientRect() : null);
    if (h.on !== this.cubeCursor) {
      this.cubeCursor = h.on;
      this.renderer.domElement.style.cursor = h.on ? 'pointer' : '';
    }
    if (h.changed) {
      // which view a click goes to, in words
      this.renderer.domElement.title = h.name ? `${h.name} view` : '';
      this.requestRender();
    }
  }

  /**
   * Turn the view a quarter to the side on the left / right / above / below
   * (the arrows around the view cube), or to the opposite side (`back`).
   */
  turnView(to: 'left' | 'right' | 'up' | 'down' | 'back') {
    const m = this.camera.matrixWorld.elements;
    const right = new Vector3(m[0], m[1], m[2]), up = new Vector3(m[4], m[5], m[6]), from = new Vector3(m[8], m[9], m[10]);
    const d = to === 'left' ? right.negate() : to === 'right' ? right : to === 'up' ? up : to === 'down' ? up.negate() : from.negate();
    // exact on the axes when the view was a standard one
    d.set(Math.abs(d.x) < 1e-3 ? 0 : d.x, Math.abs(d.y) < 1e-3 ? 0 : d.y, Math.abs(d.z) < 1e-3 ? 0 : d.z);
    this.viewFrom(d);
  }

  /** Look at the visible parts from a direction (from the view cube). */
  viewFrom(dir: Vector3) {
    const d = dir.clone().normalize();
    // straight down / up: a hair off the axis so "up" stays defined
    if (Math.abs(d.z) > 0.999) d.set(0, d.z > 0 ? -0.0001 : 0.0001, Math.sign(d.z)).normalize();
    const sphere = this.visibleBounds(false).getBoundingSphere(new Sphere());
    this.frame(sphere, d);
  }

  private frame(sphere: Sphere, dir: Vector3, keepUp = false) {
    const r = Math.max(sphere.radius, 1);
    const dist = (r / Math.sin((this.perspective.fov * D2R) / 2)) * 1.08;
    this.controls.target.copy(sphere.center);
    this.perspective.position.copy(sphere.center).addScaledVector(dir, dist);
    // standard views are upright (Z up; top / bottom look along Z with Y up); fitting keeps the current roll
    if (keepUp) this.perspective.up.copy(this.camera.up);
    else if (Math.abs(dir.z) > 0.999) this.perspective.up.set(0, dir.z > 0 ? 1 : -1, 0);
    else this.perspective.up.set(0, 0, 1);
    this.perspective.lookAt(sphere.center);
    this.perspective.near = Math.max(0.01, dist / 1000);
    this.perspective.far = dist * 100;
    this.perspective.updateProjectionMatrix();
    if (this.camera === this.ortho) {
      this.ortho.position.copy(this.perspective.position);
      this.ortho.up.copy(this.perspective.up);
      this.ortho.quaternion.copy(this.perspective.quaternion);
      this.ortho.zoom = 1;
      this.updateOrthoFrustum();
    }
    this.controls.update();
    this.requestRender();
  }

  // ------------------------------------------------------------------ picking

  private onPointerUp(e: PointerEvent) {
    const d = this.pointerDown;
    this.pointerDown = null;
    if (!d || e.button !== 0) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
    if (this.draggingGizmo || (this.gizmo as unknown as { axis: string | null }).axis) return;
    // a click on the view cube looks from that face, edge or corner; a click on the face
    // already looked at turns to its back
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (this.viewCube.contains(e.clientX, e.clientY, rect)) {
      const dir = this.viewCube.directionAt(e.clientX, e.clientY, rect);
      if (dir) {
        const now = this.camera.getWorldDirection(new Vector3()).negate();
        this.viewFrom(now.dot(dir) > 0.9995 ? dir.negate() : dir);
        this.hoverCube(null);
      }
      return;
    }
    const info = this.pick(e.clientX, e.clientY);
    const mods = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, clientX: e.clientX, clientY: e.clientY };
    this.cb.onPick(info ? { ...info, ...mods } : null, mods);
  }

  /** The part surface under a screen point. `throughClip`: also where the section clip hides the part (for moving the clip there). */
  pick(clientX: number, clientY: number, onlyPart?: string, throughClip = false): Omit<PickInfo, 'shift' | 'ctrl' | 'clientX' | 'clientY'> | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const ghosted = new Set(this.state?.preview?.replaces ?? []);
    // adding supports by hand: clicks go through the supports to the part
    const skip = this.state?.pickSkipSuffix;
    const meshes = [...this.objects.values()]
      .filter((o) => o.part.visible && !ghosted.has(o.part.id) && (!onlyPart || o.part.id === onlyPart) && !(skip && o.part.id.endsWith(skip)))
      .map((o) => o.mesh);
    // parts drawn in groups (hidden shells): hits on hidden triangles do not count
    const grouped = meshes.some((m) => m.geometry.groups.length > 0);
    (this.raycaster as unknown as { firstHitOnly: boolean }).firstHitOnly = !this.clipPlanes.length && !grouped;
    const hits = this.raycaster.intersectObjects(meshes, false);
    const drawn = (h: (typeof hits)[number]) => {
      const groups = (h.object as Mesh).geometry.groups;
      if (!groups.length || h.faceIndex == null) return true;
      const i = h.faceIndex * 3;
      return groups.some((g) => i >= g.start && i < g.start + g.count);
    };
    const hit = hits.find((h) => (throughClip || this.unclipped(h.point, h.object.userData.partId)) && drawn(h));
    if (!hit || hit.faceIndex === undefined || hit.faceIndex === null || !hit.face) return null;
    const nm = new Matrix3().getNormalMatrix(hit.object.matrixWorld);
    const n = hit.face.normal.clone().applyMatrix3(nm).normalize();
    return {
      partId: hit.object.userData.partId,
      faceIndex: hit.faceIndex,
      point: [hit.point.x, hit.point.y, hit.point.z],
      normal: [n.x, n.y, n.z],
    };
  }

  // ------------------------------------------------------------------ queries used by tools

  /** First surface hit along a ray (world space). Restrict to one part with `onlyPart`, skip one with `skipPart`. */
  castRay(origin: Vec3, dir: Vec3, opts: { onlyPart?: string; skipPart?: string; minDistance?: number } = {}) {
    const rc = new Raycaster(new Vector3(...origin), new Vector3(...dir).normalize());
    (rc as unknown as { firstHitOnly: boolean }).firstHitOnly = false;
    const meshes = [...this.objects.values()]
      .filter((o) => o.part.visible && (!opts.onlyPart || o.part.id === opts.onlyPart) && o.part.id !== opts.skipPart)
      .map((o) => o.mesh);
    const hits = rc.intersectObjects(meshes, false).filter((h) => h.distance > (opts.minDistance ?? 1e-4));
    const h = hits[0];
    if (!h || !h.face) return null;
    const n = h.face.normal.clone().applyMatrix3(new Matrix3().getNormalMatrix(h.object.matrixWorld)).normalize();
    return { point: [h.point.x, h.point.y, h.point.z] as Vec3, normal: [n.x, n.y, n.z] as Vec3, partId: h.object.userData.partId as string, distance: h.distance };
  }

  toScreen(p: Vec3): [number, number] {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const v = new Vector3(...p).project(this.camera);
    return [rect.left + ((v.x + 1) / 2) * rect.width, rect.top + ((1 - v.y) / 2) * rect.height];
  }

  /** World-space vertices of a part triangle. */
  triangleWorld(partId: string, tri: number): [Vec3, Vec3, Vec3] | null {
    const o = this.objects.get(partId);
    if (!o) return null;
    const { positions, indices } = o.part.mesh;
    const out = [0, 1, 2].map((k) => {
      const v = indices[tri * 3 + k] * 3;
      const w = new Vector3(positions[v], positions[v + 1], positions[v + 2]).applyMatrix4(o.group.matrixWorld);
      return [w.x, w.y, w.z] as Vec3;
    });
    return out as [Vec3, Vec3, Vec3];
  }

  /** Nearest triangle vertex within `px` screen pixels of the click. */
  snapVertex(partId: string, tri: number, clientX: number, clientY: number, px = 12): Vec3 | null {
    const t = this.triangleWorld(partId, tri);
    if (!t) return null;
    let best: Vec3 | null = null, bd = px;
    for (const v of t) {
      const [x, y] = this.toScreen(v);
      const d = Math.hypot(x - clientX, y - clientY);
      if (d < bd) {
        bd = d;
        best = v;
      }
    }
    return best;
  }

  /**
   * Nearest feature edge (from the edges computed for display) within `px`
   * pixels of the click; falls back to the nearest edge of the clicked triangle.
   */
  snapEdge(partId: string, tri: number, point: Vec3, clientX: number, clientY: number, px = 14): [Vec3, Vec3] | null {
    const o = this.objects.get(partId);
    if (!o) return null;
    const edges = meshEntry(o.part.mesh).edges;
    if (edges && edges.length) {
      const m = o.group.matrixWorld;
      const a = new Vector3(), b = new Vector3();
      let best: [Vec3, Vec3] | null = null, bd = px;
      const rect = this.renderer.domElement.getBoundingClientRect();
      for (let i = 0; i < edges.length; i += 6) {
        a.set(edges[i], edges[i + 1], edges[i + 2]).applyMatrix4(m);
        b.set(edges[i + 3], edges[i + 4], edges[i + 5]).applyMatrix4(m);
        const pa = a.clone().project(this.camera), pb = b.clone().project(this.camera);
        if (pa.z > 1 || pb.z > 1) continue;
        const ax = rect.left + ((pa.x + 1) / 2) * rect.width, ay = rect.top + ((1 - pa.y) / 2) * rect.height;
        const bx = rect.left + ((pb.x + 1) / 2) * rect.width, by = rect.top + ((1 - pb.y) / 2) * rect.height;
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((clientX - ax) * dx + (clientY - ay) * dy) / l2)) : 0;
        const d = Math.hypot(ax + dx * t - clientX, ay + dy * t - clientY);
        if (d < bd) {
          bd = d;
          best = [[a.x, a.y, a.z], [b.x, b.y, b.z]];
        }
      }
      if (best) return best;
    }
    const t = this.triangleWorld(partId, tri);
    if (!t) return null;
    let best: [Vec3, Vec3] = [t[0], t[1]], bd = Infinity;
    for (let k = 0; k < 3; k++) {
      const a = new Vector3(...t[k]), b = new Vector3(...t[(k + 1) % 3]);
      const d = new Line3(a, b).closestPointToPoint(new Vector3(...point), true, new Vector3()).distanceTo(new Vector3(...point));
      if (d < bd) {
        bd = d;
        best = [t[k], t[(k + 1) % 3]];
      }
    }
    return best;
  }

  /** Feature-edge adjacency per edges array: end point key -> segment indices. */
  private chainCache = new WeakMap<Float32Array, Map<string, number[]>>();

  /**
   * The whole run of feature edges through the edge under the cursor: from
   * the snapped segment it follows the edges on, through every point where
   * exactly two edges meet and the run turns by less than 40° (a circle,
   * an arc or a straight run made of several facets), stopping at corners.
   * World-space points in order; `closed` when it comes back to its start.
   */
  edgeChain(partId: string, tri: number, point: Vec3, clientX: number, clientY: number, px = 14): { pts: Vec3[]; closed: boolean } | null {
    const o = this.objects.get(partId);
    if (!o) return null;
    const seg = this.snapEdge(partId, tri, point, clientX, clientY, px);
    if (!seg) return null;
    const edges = meshEntry(o.part.mesh).edges;
    if (!edges || !edges.length) return { pts: [seg[0], seg[1]], closed: false };
    const key = (x: number, y: number, z: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let adj = this.chainCache.get(edges);
    if (!adj) {
      adj = new Map();
      for (let i = 0; i < edges.length; i += 6)
        for (const k of [key(edges[i], edges[i + 1], edges[i + 2]), key(edges[i + 3], edges[i + 4], edges[i + 5])]) {
          const l = adj.get(k);
          if (l) l.push(i);
          else adj.set(k, [i]);
        }
      this.chainCache.set(edges, adj);
    }
    // the snapped segment, in local space
    const inv = new Matrix4().copy(o.group.matrixWorld).invert();
    const la = new Vector3(...seg[0]).applyMatrix4(inv), lb = new Vector3(...seg[1]).applyMatrix4(inv);
    let start = -1, bd = Infinity;
    for (const i of [...(adj.get(key(la.x, la.y, la.z)) ?? []), ...(adj.get(key(lb.x, lb.y, lb.z)) ?? [])]) {
      const d =
        Math.min(Math.hypot(edges[i] - la.x, edges[i + 1] - la.y, edges[i + 2] - la.z), Math.hypot(edges[i + 3] - la.x, edges[i + 4] - la.y, edges[i + 5] - la.z)) +
        Math.min(Math.hypot(edges[i] - lb.x, edges[i + 1] - lb.y, edges[i + 2] - lb.z), Math.hypot(edges[i + 3] - lb.x, edges[i + 4] - lb.y, edges[i + 5] - lb.z));
      if (d < bd) (bd = d), (start = i);
    }
    if (start < 0) return { pts: [seg[0], seg[1]], closed: false };
    const P = (i: number, end: 0 | 1): Vector3 => new Vector3(edges[i + end * 3], edges[i + end * 3 + 1], edges[i + end * 3 + 2]);
    const used = new Set<number>([start]);
    const cosLimit = Math.cos((40 * Math.PI) / 180);
    // walk on from one end of a segment, away from it
    const walk = (seg0: number, end: 0 | 1): Vector3[] => {
      const out: Vector3[] = [];
      let cur = seg0, at = P(cur, end), prev = P(cur, end === 0 ? 1 : 0);
      for (let guard = 0; guard < 200000; guard++) {
        const next = (adj!.get(key(at.x, at.y, at.z)) ?? []).filter((i) => i !== cur);
        if (next.length !== 1 || used.has(next[0])) break;
        const n = next[0];
        const nEnd: 0 | 1 = key(edges[n], edges[n + 1], edges[n + 2]) === key(at.x, at.y, at.z) ? 1 : 0;
        const far = P(n, nEnd);
        const d0 = at.clone().sub(prev).normalize(), d1 = far.clone().sub(at).normalize();
        if (d0.dot(d1) < cosLimit) break;
        used.add(n);
        out.push(far);
        prev = at;
        at = far;
        cur = n;
      }
      return out;
    };
    const fwd = walk(start, 1);
    const back = walk(start, 0);
    const local = [...back.reverse(), P(start, 0), P(start, 1), ...fwd];
    // closed when the two ends meet
    const first = local[0], last = local[local.length - 1];
    const closed = local.length > 3 && first.distanceTo(last) < 1e-4;
    if (closed) local.pop();
    const m = o.group.matrixWorld;
    return { pts: local.map((q) => { const w = q.clone().applyMatrix4(m); return [w.x, w.y, w.z] as Vec3; }), closed };
  }

  /** Local index of the part vertex closest to the cursor on screen, within `px` pixels (or -1). */
  nearestVertexScreen(partId: string, clientX: number, clientY: number, px = 16): number {
    const o = this.objects.get(partId);
    if (!o) return -1;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const m = new Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).multiply(o.group.matrixWorld);
    const e = m.elements;
    const p = o.part.mesh.positions;
    const tx = ((clientX - rect.left) / rect.width) * 2 - 1, ty = -((clientY - rect.top) / rect.height) * 2 + 1;
    const sx = rect.width / 2, sy = rect.height / 2;
    let best = -1, bd = px * px, bz = Infinity;
    for (let v = 0; v < p.length / 3; v++) {
      const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
      const w = e[3] * x + e[7] * y + e[11] * z + e[15];
      if (w <= 0) continue;
      const nx = (e[0] * x + e[4] * y + e[8] * z + e[12]) / w;
      const ny = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w;
      const nz = (e[2] * x + e[6] * y + e[10] * z + e[14]) / w;
      const d = ((nx - tx) * sx) ** 2 + ((ny - ty) * sy) ** 2;
      // prefer the nearer vertex when several are under the cursor
      if (d < bd - 1 || (d <= bd + 1 && nz < bz)) {
        bd = Math.min(bd, d);
        bz = nz;
        best = v;
      }
    }
    return best;
  }

  /** Local point/normal of a part -> world. */
  localToWorld(partId: string, p: Vec3, n?: Vec3): { point: Vec3; normal: Vec3 } | null {
    const o = this.objects.get(partId);
    if (!o) return null;
    const w = new Vector3(...p).applyMatrix4(o.group.matrixWorld);
    const nn = n ? new Vector3(...n).applyMatrix3(new Matrix3().getNormalMatrix(o.group.matrixWorld)).normalize() : new Vector3(0, 0, 1);
    return { point: [w.x, w.y, w.z], normal: [nn.x, nn.y, nn.z] };
  }

  // ------------------------------------------------------------------ snapping (vertex + ortho)

  /** Whether clicks currently pick points (measure / point picks), which enables the hover snap marker. */
  private pointPicking(): boolean {
    const s = this.state;
    if (!s || s.zoomWindow) return false;
    if (s.pickMode === 'point' || s.pickMode === 'vertex' || s.pickMode === 'pivot') return true;
    return s.tool === 'measure' && !s.pickMode && s.settings.measure.mode !== 'thickness';
  }

  /** The previous point that ortho snapping measures from, if any. */
  private snapAnchor(): Vec3 | null {
    const s = this.state;
    if (!s || !s.settings.measure.ortho) return null;
    if (s.tool === 'measure' && !s.pickMode) {
      if (s.measurePending.points.length) return s.measurePending.points[s.measurePending.points.length - 1];
      const last = s.measurePending.entities[s.measurePending.entities.length - 1]?.entity;
      if (last?.kind === 'point') return last.p;
      if (last?.kind === 'circle' || last?.kind === 'sphere') return last.c;
      return null;
    }
    if (s.pickMode === 'point' && s.pointSlot === 'propEnd' && s.pointPicks.propStart) {
      const p = s.pointPicks.propStart;
      return this.localToWorld(p.partId, p.point, p.normal)?.point ?? null;
    }
    return null;
  }

  /**
   * Snap a picked surface point: to a nearby vertex, else (with a previous
   * point) onto the X/Y/Z line through that point when the cursor is close
   * to it on screen, else the raw surface point.
   */
  snapPoint(partId: string, tri: number, point: Vec3, clientX: number, clientY: number): { point: Vec3; kind: 'vertex' | 'ortho' | 'surface'; axis?: number; anchor?: Vec3 } {
    const v = this.snapVertex(partId, tri, clientX, clientY, 10);
    if (v) return { point: v, kind: 'vertex' };
    const anchor = this.snapAnchor();
    if (anchor) {
      let best = -1, bd = 12;
      const [ax, ay] = this.toScreen(anchor);
      for (let a = 0; a < 3; a++) {
        const q: Vec3 = [...anchor];
        q[a] += 1;
        const [bx, by] = this.toScreen(q);
        const dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy);
        if (l < 1e-6) continue;
        const d = Math.abs((clientX - ax) * dy - (clientY - ay) * dx) / l;
        if (d < bd) {
          bd = d;
          best = a;
        }
      }
      if (best >= 0) {
        const out: Vec3 = [...anchor];
        out[best] = point[best];
        return { point: out, kind: 'ortho', axis: best, anchor };
      }
    }
    return { point, kind: 'surface' };
  }

  /** Whether clicks currently pick open edges (bridge), faces, triangles or sharp edges: the hover shows what a click would pick. */
  private shapePicking(): 'edge' | 'face' | 'triangle' | 'sharpEdge' | null {
    const s = this.state;
    if (!s || s.zoomWindow || s.workspace === 'build') return null;
    const m = s.pickMode;
    return m === 'edge' || m === 'face' || m === 'triangle' || m === 'sharpEdge' ? m : null;
  }

  /** The part that edge / vertex picks go to when the cursor is beside it, not on it: the one being edited, else the selected one. */
  private pickPartBeside(): PartObject | undefined {
    const s = this.state;
    const id = s?.triEdit?.partId ?? s?.selection[0] ?? (s?.parts.length === 1 ? s.parts[0].id : undefined);
    return id ? this.objects.get(id) : undefined;
  }

  private openEdgeCache = new WeakMap<MeshData, Uint32Array>();
  /**
   * The open edge of a part nearest to the cursor on screen (within `px`
   * pixels), as the directed edge of its triangle: what a bridge click picks
   * when the cursor is near a border but not right on it.
   */
  nearestOpenEdgeScreen(partId: string, clientX: number, clientY: number, px = 90): [number, number] | null {
    const o = this.objects.get(partId);
    if (!o) return null;
    const mesh = o.part.mesh;
    let open = this.openEdgeCache.get(mesh);
    if (!open) {
      const topo = this.topoFor(mesh), idx = mesh.indices, list: number[] = [];
      for (let e = 0; e < topo.edgeCount; e++) {
        if (topo.edgeFaceCount[e] !== 1) continue;
        const h = topo.edgeHE0[e], t = Math.floor(h / 3);
        list.push(idx[h], idx[t * 3 + ((h % 3) + 1) % 3]);
      }
      this.openEdgeCache.set(mesh, (open = Uint32Array.from(list)));
    }
    if (!open.length) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.camera.updateMatrixWorld();
    const e = new Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).multiply(o.group.matrixWorld).elements;
    const p = mesh.positions;
    const scr = (v: number): [number, number, number] => {
      const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
      const w = e[3] * x + e[7] * y + e[11] * z + e[15];
      return [rect.left + (((e[0] * x + e[4] * y + e[8] * z + e[12]) / w + 1) / 2) * rect.width, rect.top + ((1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / w) / 2) * rect.height, w];
    };
    let best: [number, number] | null = null, bd = px;
    for (let i = 0; i < open.length; i += 2) {
      const [ax, ay, aw] = scr(open[i]), [bx, by, bw] = scr(open[i + 1]);
      if (aw <= 0 || bw <= 0) continue;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((clientX - ax) * dx + (clientY - ay) * dy) / l2)) : 0;
      const d = Math.hypot(ax + dx * t - clientX, ay + dy * t - clientY);
      if (d < bd) {
        bd = d;
        best = [open[i], open[i + 1]];
      }
    }
    return best;
  }

  private topoCache = new WeakMap<MeshData, Topology>();
  private topoFor(mesh: MeshData): Topology {
    let t = this.topoCache.get(mesh);
    if (!t) this.topoCache.set(mesh, (t = buildTopology(mesh)));
    return t;
  }

  /** The flat face around a triangle (neighbours within a couple of degrees), at most `max` triangles. */
  private flatRegion(mesh: MeshData, seed: number, max = 60000): number[] {
    const P = mesh.positions, I = mesh.indices;
    const normal = (t: number) => {
      const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx], l = Math.hypot(n[0], n[1], n[2]) || 1;
      return [n[0] / l, n[1] / l, n[2] / l];
    };
    const n0 = normal(seed), cos = Math.cos((2 * Math.PI) / 180);
    const topo = this.topoFor(mesh);
    const seen = new Set<number>([seed]), out = [seed], stack = [seed];
    while (stack.length && out.length < max) {
      const t = stack.pop()!;
      for (let k = 0; k < 3; k++) {
        const o = neighbourAcross(topo, t * 3 + k);
        if (o < 0 || seen.has(o)) continue;
        seen.add(o);
        const n = normal(o);
        if (n[0] * n0[0] + n[1] * n0[1] + n[2] * n0[2] < cos) continue;
        out.push(o);
        stack.push(o);
      }
    }
    return out;
  }

  /** Hover while picking edges or faces: the open edge (in the colour of the bridge side it would join) or the face a click would pick. */
  private updateShapeHover(clientX: number, clientY: number, kind: 'edge' | 'face' | 'triangle' | 'sharpEdge') {
    disposeChildren(this.hoverGroup);
    const hit = this.pick(clientX, clientY);
    // beside the part: edges are still found by how near they are to the cursor on screen
    const obj = hit ? this.objects.get(hit.partId) : kind === 'edge' ? this.pickPartBeside() : undefined;
    if (!obj) return this.requestRender();
    const mesh = obj.part.mesh;
    const m = obj.group.matrixWorld;
    const P = mesh.positions;
    const w = (v: number) => new Vector3(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]).applyMatrix4(m);
    if (kind === 'edge') {
      let edge: [number, number] | null = null;
      if (hit) {
        const local = new Vector3(...hit.point).applyMatrix4(m.clone().invert());
        edge = openEdgeOfTriangle(mesh, hit.faceIndex, [local.x, local.y, local.z], this.topoFor(mesh));
      }
      // not right at a border: the open edge nearest to the cursor
      edge ??= this.nearestOpenEdgeScreen(obj.part.id, clientX, clientY);
      if (!edge) return this.requestRender();
      const te = this.state?.triEdit;
      const live = te && te.partId === obj.part.id && te.mesh === mesh ? te : null;
      const side = bridgeSideOf(mesh, live?.bridgeA ?? [], live?.bridgeB ?? [], edge);
      const a = w(edge[0]), b = w(edge[1]);
      const line = this.fatLines(new Float32Array([a.x, a.y, a.z, b.x, b.y, b.z]), side === 'A' ? '#ffea00' : side === 'B' ? '#00e5ff' : '#ff4d5e', 7);
      line.renderOrder = 1006;
      this.hoverGroup.add(line);
    } else if (kind === 'triangle' && hit) {
      // the triangle a click would mark: its three edges
      const I = mesh.indices, t = hit.faceIndex * 3;
      const a = w(I[t]), b = w(I[t + 1]), c = w(I[t + 2]);
      const line = this.fatLines(new Float32Array([a.x, a.y, a.z, b.x, b.y, b.z, b.x, b.y, b.z, c.x, c.y, c.z, c.x, c.y, c.z, a.x, a.y, a.z]), '#00e5ff', 4);
      line.renderOrder = 1006;
      this.hoverGroup.add(line);
    } else if (kind === 'sharpEdge' && hit) {
      // the sharp edge nearest to the cursor (the one a click would take)
      const e = this.snapEdge(hit.partId, hit.faceIndex, hit.point, clientX, clientY, 40);
      if (e) {
        const line = this.fatLines(new Float32Array([...e[0], ...e[1]]), '#00e5ff', 7);
        line.renderOrder = 1006;
        this.hoverGroup.add(line);
      }
    } else if (kind === 'face' && hit) {
      const tris = this.flatRegion(mesh, hit.faceIndex);
      const hl = triMesh(mesh, Uint32Array.from(tris), ACCENT_HEX);
      const mat = hl.material as MeshBasicMaterial;
      mat.transparent = true;
      mat.opacity = 0.45;
      mat.depthTest = false;
      hl.renderOrder = 1005;
      hl.applyMatrix4(m);
      this.hoverGroup.add(hl);
    }
    this.requestRender();
  }

  private scheduleHover(clientX: number, clientY: number, dragging: boolean) {
    const shape = dragging ? null : this.shapePicking();
    if (shape) {
      if (this.hoverPending) return;
      this.hoverPending = true;
      requestAnimationFrame(() => {
        this.hoverPending = false;
        this.updateShapeHover(clientX, clientY, shape);
      });
      return;
    }
    if (dragging || !this.pointPicking()) {
      if (this.hoverGroup.children.length) this.clearHover();
      return;
    }
    if (this.hoverPending) return;
    this.hoverPending = true;
    requestAnimationFrame(() => {
      this.hoverPending = false;
      this.updateHover(clientX, clientY);
    });
  }

  private clearHover() {
    if (!this.hoverGroup.children.length) return;
    disposeChildren(this.hoverGroup);
    this.requestRender();
  }

  private updateHover(clientX: number, clientY: number) {
    disposeChildren(this.hoverGroup);
    if (this.state?.pickMode === 'pivot') {
      // the vertex to turn about: the corner a click would take
      const at = this.vertexAt(clientX, clientY);
      if (at) {
        const mk = new Points(
          new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(at), 3)),
          new PointsMaterial({ color: 0xff3bd4, size: 14, sizeAttenuation: false, depthTest: false, transparent: true }),
        );
        mk.renderOrder = 1004;
        this.hoverGroup.add(mk);
      }
      return this.requestRender();
    }
    if (this.state?.pickMode === 'vertex') {
      // creating a triangle: the corner nearest to the cursor (the one a click takes), also from beside the part
      const near = this.pick(clientX, clientY);
      const o = near ? this.objects.get(near.partId) : this.pickPartBeside();
      const v = o ? this.nearestVertexScreen(o.part.id, clientX, clientY, 60) : -1;
      if (o && v >= 0) {
        const P = o.part.mesh.positions;
        const at = new Vector3(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]).applyMatrix4(o.group.matrixWorld);
        const mk = new Points(
          new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([at.x, at.y, at.z]), 3)),
          new PointsMaterial({ color: 0x22d3ee, size: 13, sizeAttenuation: false, depthTest: false, transparent: true }),
        );
        mk.renderOrder = 1004;
        this.hoverGroup.add(mk);
      }
      return this.requestRender();
    }
    const hit = this.pick(clientX, clientY);
    if (!hit) return this.requestRender();
    const snap = this.snapPoint(hit.partId, hit.faceIndex, hit.point, clientX, clientY);
    const AXIS = [0xff4d5e, 0x57d16a, 0x4d8dff];
    const color = snap.kind === 'vertex' ? 0x22d3ee : snap.kind === 'ortho' ? AXIS[snap.axis!] : 0xffffff;
    const marker = new Points(
      new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(snap.point), 3)),
      new PointsMaterial({ color, size: snap.kind === 'surface' ? 7 : 11, sizeAttenuation: false, depthTest: false, transparent: true }),
    );
    marker.renderOrder = 1004;
    this.hoverGroup.add(marker);
    const st = this.state;
    if (st?.pickMode === 'point' && st.pointSlot === 'label' && st.labelGhost?.length) {
      // the label's outline, laid on the surface where it would go
      const m = labelFrame(snap.point, hit.normal, st.settings.label.rotation);
      const g = st.labelGhost, lift = 0.05;
      const pos = new Float32Array((g.length / 2) * 3);
      for (let i = 0, o = 0; i < g.length; i += 2, o += 3) {
        const x = g[i], y = g[i + 1];
        pos[o] = m[0] * x + m[4] * y + m[8] * lift + m[12];
        pos[o + 1] = m[1] * x + m[5] * y + m[9] * lift + m[13];
        pos[o + 2] = m[2] * x + m[6] * y + m[10] * lift + m[14];
      }
      const ghost = new LineSegments(new BufferGeometry().setAttribute('position', new BufferAttribute(pos, 3)), new LineBasicMaterial({ color: ACCENT_HEX, depthTest: false, transparent: true }));
      ghost.renderOrder = 1003;
      this.hoverGroup.add(ghost);
    }
    if (snap.kind === 'ortho' && snap.anchor) {
      // guide: long faint axis line through the anchor plus the snapped segment
      const a = snap.anchor, b = snap.point, ax = snap.axis!;
      const far = (this.camera.position.distanceTo(new Vector3(...a)) || 100) * 2;
      const p0: Vec3 = [...a], p1: Vec3 = [...a];
      p0[ax] -= far;
      p1[ax] += far;
      const guide = new LineSegments(
        new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([...p0, ...p1]), 3)),
        new LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.35 }),
      );
      const seg = new LineSegments(
        new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([...a, ...b]), 3)),
        new LineBasicMaterial({ color, depthTest: false, transparent: true }),
      );
      guide.renderOrder = seg.renderOrder = 1003;
      this.hoverGroup.add(guide, seg);
      const len = Math.abs(b[ax] - a[ax]);
      this.hoverGroup.add(textSprite(`${'XYZ'[ax]} ${len.toFixed(2)} mm`, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]));
    } else {
      const anchor = this.snapAnchor();
      if (anchor) {
        const seg = new LineSegments(
          new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([...anchor, ...snap.point]), 3)),
          new LineBasicMaterial({ color: ACCENT_HEX, depthTest: false, transparent: true, opacity: 0.6 }),
        );
        seg.renderOrder = 1003;
        this.hoverGroup.add(seg);
      }
    }
    this.requestRender();
  }

  // ------------------------------------------------------------------ lasso

  private startLasso(e: PointerEvent) {
    const r = this.container.getBoundingClientRect();
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'lasso-svg');
    svg.setAttribute('width', String(r.width));
    svg.setAttribute('height', String(r.height));
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    svg.appendChild(line);
    this.container.appendChild(svg);
    this.lasso = { points: [[e.clientX, e.clientY]], svg, line };
    this.controls.enabled = false;
  }

  private moveLasso(e: PointerEvent) {
    const l = this.lasso;
    if (!l) return;
    const [px, py] = l.points[l.points.length - 1];
    if (Math.hypot(e.clientX - px, e.clientY - py) < 3) return;
    l.points.push([e.clientX, e.clientY]);
    const r = this.container.getBoundingClientRect();
    l.line.setAttribute('points', [...l.points, l.points[0]].map(([x, y]) => `${x - r.left},${y - r.top}`).join(' '));
  }

  private endLasso() {
    const l = this.lasso!;
    l.svg.remove();
    this.lasso = null;
    this.controls.enabled = true;
    this.cb.onLasso?.(l.points);
  }

  /**
   * Camera-space outline and depth range for a lasso around a part (see
   * geometry/lasso). Perspective outlines are in tangent space (depth 1).
   */
  lassoCamera(points: [number, number][], partId: string) {
    const o = this.objects.get(partId);
    if (!o) return null;
    const cam = this.camera;
    cam.updateMatrixWorld();
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ortho = cam === this.ortho;
    const outline = points.map(([cx, cy]) => {
      const nx = ((cx - rect.left) / rect.width) * 2 - 1;
      const ny = -((cy - rect.top) / rect.height) * 2 + 1;
      if (ortho) {
        const oc = this.ortho;
        return [((oc.left + ((nx + 1) / 2) * (oc.right - oc.left)) / oc.zoom), ((oc.bottom + ((ny + 1) / 2) * (oc.top - oc.bottom)) / oc.zoom)] as [number, number];
      }
      const t = Math.tan((this.perspective.fov * D2R) / 2);
      return [nx * t * this.perspective.aspect, ny * t] as [number, number];
    });
    const sphere = o.mesh.geometry.boundingSphere!.clone().applyMatrix4(o.group.matrixWorld);
    const dir = new Vector3(0, 0, -1).applyQuaternion(cam.getWorldQuaternion(new Quaternion()));
    const d = sphere.center.clone().sub(cam.getWorldPosition(new Vector3())).dot(dir);
    const r = sphere.radius * 1.5 + 1;
    const near = ortho ? d - r : Math.max(d * 0.02, d - r, 0.01);
    const far = d + r;
    // camera-space units per mm at the part's centre (perspective outlines are tangents at depth 1)
    return { outline, camera: { matrixWorld: cam.matrixWorld.elements.slice(), orthographic: ortho, near, far }, unit: ortho ? 1 : 1 / Math.max(d, 1e-6) };
  }

  // ------------------------------------------------------------------ zoom window

  private startZoomRect(e: PointerEvent, mark = false) {
    const div = document.createElement('div');
    div.className = mark ? 'zoom-rect mark-rect' : 'zoom-rect';
    this.container.appendChild(div);
    this.zoomRect = { x: e.clientX, y: e.clientY, div, mark, erase: e.ctrlKey || e.metaKey };
    this.controls.enabled = false;
    this.moveZoomRect(e);
  }

  private moveZoomRect(e: PointerEvent) {
    const z = this.zoomRect;
    if (!z) return;
    const r = this.container.getBoundingClientRect();
    const x0 = Math.min(z.x, e.clientX) - r.left, y0 = Math.min(z.y, e.clientY) - r.top;
    // marking: left to right takes what is completely inside (solid outline), right to left also what it touches (dashed)
    if (z.mark) z.div.classList.toggle('crossing', e.clientX < z.x);
    Object.assign(z.div.style, { left: `${x0}px`, top: `${y0}px`, width: `${Math.abs(e.clientX - z.x)}px`, height: `${Math.abs(e.clientY - z.y)}px` });
  }

  private endZoomRect(e: PointerEvent) {
    const z = this.zoomRect!;
    z.div.remove();
    this.zoomRect = null;
    this.controls.enabled = true;
    const w = Math.abs(e.clientX - z.x), h = Math.abs(e.clientY - z.y);
    if (z.mark) {
      if (w > 3 && h > 3) this.cb.onRect?.(Math.min(z.x, e.clientX), Math.min(z.y, e.clientY), Math.max(z.x, e.clientX), Math.max(z.y, e.clientY), !!z.erase || e.ctrlKey || e.metaKey, e.clientX < z.x);
      return;
    }
    if (w > 6 && h > 6) this.zoomToRect((z.x + e.clientX) / 2, (z.y + e.clientY) / 2, w, h);
    this.cb.onZoomDone?.();
  }

  // ------------------------------------------------------------------ box selection

  private boxSelectAllowed(): boolean {
    const s = this.state;
    if (!s || s.pickMode || s.zoomWindow || s.lassoMode || s.polyMode || s.preview) return false;
    if (s.tool === 'measure') return false;
    // a press on the move / rotate gizmo drags the gizmo
    if ((this.gizmo as unknown as { axis: string | null }).axis) return false;
    return true;
  }

  private moveBox(e: PointerEvent) {
    const b = this.boxStart;
    if (!b || this.draggingGizmo) return;
    if (!b.div) {
      if (Math.hypot(e.clientX - b.x, e.clientY - b.y) < 5) return;
      b.div = document.createElement('div');
      b.div.className = 'zoom-rect select-rect';
      this.container.appendChild(b.div);
    }
    this.boxLast = { clientX: e.clientX, clientY: e.clientY };
    const r = this.container.getBoundingClientRect();
    const crossing = e.clientX < b.x; // right-to-left drag also takes parts it only touches
    b.div.classList.toggle('crossing', crossing);
    Object.assign(b.div.style, {
      left: `${Math.min(b.x, e.clientX) - r.left}px`,
      top: `${Math.min(b.y, e.clientY) - r.top}px`,
      width: `${Math.abs(e.clientX - b.x)}px`,
      height: `${Math.abs(e.clientY - b.y)}px`,
    });
  }

  /**
   * Parts inside the dragged rectangle: dragging left to right takes parts
   * that are completely inside, right to left also parts it only touches.
   */
  private endBox(b: { x: number; y: number; add: boolean; div: HTMLDivElement | null }, e: { clientX: number; clientY: number }) {
    b.div?.remove();
    this.pointerDown = null;
    const x0 = Math.min(b.x, e.clientX), x1 = Math.max(b.x, e.clientX), y0 = Math.min(b.y, e.clientY), y1 = Math.max(b.y, e.clientY);
    const crossing = e.clientX < b.x;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.camera.updateMatrixWorld();
    const ids: string[] = [];
    const v = new Vector3();
    for (const o of this.objects.values()) {
      if (!o.part.visible) continue;
      const gb = o.mesh.geometry.boundingBox;
      if (!gb) continue;
      let sx0 = Infinity, sy0 = Infinity, sx1 = -Infinity, sy1 = -Infinity;
      let behind = false;
      for (let i = 0; i < 8; i++) {
        v.set(i & 1 ? gb.max.x : gb.min.x, i & 2 ? gb.max.y : gb.min.y, i & 4 ? gb.max.z : gb.min.z).applyMatrix4(o.mesh.matrixWorld).project(this.camera);
        if (v.z > 1) behind = true;
        const sx = rect.left + ((v.x + 1) / 2) * rect.width, sy = rect.top + ((1 - v.y) / 2) * rect.height;
        sx0 = Math.min(sx0, sx); sx1 = Math.max(sx1, sx); sy0 = Math.min(sy0, sy); sy1 = Math.max(sy1, sy);
      }
      if (behind) continue;
      const inside = sx0 >= x0 && sx1 <= x1 && sy0 >= y0 && sy1 <= y1;
      const touches = sx1 >= x0 && sx0 <= x1 && sy1 >= y0 && sy0 <= y1;
      if (inside || (crossing && touches)) ids.push(o.part.id);
    }
    this.cb.onBoxSelect?.(ids, b.add);
  }

  // ------------------------------------------------------------------ pick & place

  private placeActive() {
    const s = this.state;
    return !!s && s.tool === 'transform' && s.gizmo === 'place' && !s.pickMode && !s.preview && !s.zoomWindow;
  }

  private rayFor(clientX: number, clientY: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.ray;
  }

  /** Grab a part under the cursor: drag on a horizontal plane (Shift: vertical, up/down only). */
  private startPlace(e: PointerEvent) {
    const info = this.pick(e.clientX, e.clientY);
    if (!info) return; // empty space: orbit
    const s = this.state!;
    const grabbed = this.objects.get(info.partId);
    if (!grabbed || grabbed.part.locked) return;
    const ids = s.selection.includes(info.partId) ? s.selection : [info.partId];
    const items = ids
      .map((id) => this.objects.get(id))
      .filter((o): o is PartObject => !!o && !o.part.locked && o.part.visible)
      .map((obj) => ({ obj, from: obj.group.position.clone() }));
    const start = new Vector3(...info.point);
    const vertical = e.shiftKey;
    let plane: Plane;
    if (vertical) {
      // plane through the grab point facing the camera, containing the Z axis
      const toCam = this.camera.getWorldPosition(new Vector3()).sub(start);
      toCam.z = 0;
      if (toCam.lengthSq() < 1e-9) toCam.set(0, -1, 0);
      plane = new Plane().setFromNormalAndCoplanarPoint(toCam.normalize(), start);
    } else plane = new Plane().setFromNormalAndCoplanarPoint(new Vector3(0, 0, 1), start);
    this.placing = { plane, start, vertical, items, moved: false };
    this.controls.enabled = false;
    if (!s.selection.includes(info.partId)) this.cb.onPick({ ...info, shift: false, ctrl: false, clientX: e.clientX, clientY: e.clientY }, { shift: false, ctrl: false, clientX: e.clientX, clientY: e.clientY });
  }

  private movePlace(e: PointerEvent) {
    const pl = this.placing;
    if (!pl) return;
    const hit = this.rayFor(e.clientX, e.clientY).intersectPlane(pl.plane, new Vector3());
    if (!hit) return;
    const d = hit.sub(pl.start);
    if (pl.vertical) d.set(0, 0, d.z);
    else d.z = 0;
    // snapping (setting), or Ctrl / Cmd for whole millimetres: snap where the part ends up, not the distance
    const step = this.placeSnap || (e.ctrlKey || e.metaKey ? 1 : 0);
    if (step && pl.items.length) {
      const f = pl.items[0].from;
      const snapTo = (v: number, from: number) => Math.round((from + v) / step) * step - from;
      d.set(snapTo(d.x, f.x), snapTo(d.y, f.y), snapTo(d.z, f.z));
      if (pl.vertical) d.x = d.y = 0;
      else d.z = 0;
    }
    if (d.lengthSq() > 1e-12) pl.moved = true;
    for (const it of pl.items) {
      const lk = this.placeLocks?.[it.obj.part.id];
      it.obj.group.position.copy(it.from).add(lk ? new Vector3(lk[0] ? 0 : d.x, lk[1] ? 0 : d.y, lk[2] ? 0 : d.z) : d);
      it.obj.group.updateMatrixWorld(true);
    }
    this.syncPlaceBox();
    this.requestRender();
  }

  /** Returns true when the parts were actually moved (so the click is not a pick). */
  private endPlace(): boolean {
    const pl = this.placing!;
    this.placing = null;
    this.controls.enabled = true;
    if (!pl.moved) return false;
    this.pointerDown = null;
    this.cb.onPlaceEnd?.(pl.items.map((it) => ({ id: it.obj.part.id, position: [round(it.obj.group.position.x), round(it.obj.group.position.y), round(it.obj.group.position.z)] })));
    return true;
  }

  // ------------------------------------------------------------------ pick & place: turning by the corners of the bounding box

  /** rotation snap step for turning by a corner, degrees (0 = off) */
  private turnSnap = 0;
  private placeBoxGroup = new Group();
  /** corners of the bounding box drawn in pick & place (world), and its middle */
  private placeCorners: Vector3[] = [];
  private placeCenter = new Vector3();
  private turning: {
    /** each part with where it started and its own middle, which it turns about */
    items: { obj: PartObject; pos: Vector3; quat: Quaternion; mid: Vector3 }[];
    center: Vector3;
    axis: Vector3;
    /** screen position of the centre, and the angle of the cursor around it at the start */
    cx: number;
    cy: number;
    a0: number;
    sign: number;
    moved: boolean;
  } | null = null;

  /** The parts pick & place turns: the selected ones that may rotate. */
  private turnItems(): PartObject[] {
    const s = this.state;
    if (!s) return [];
    return s.selection.map((id) => this.objects.get(id)).filter((o): o is PartObject => !!o && !o.part.locked && o.part.visible && !o.part.lockRotation);
  }

  /**
   * Pick & place: the edges of the bounding box of the selected parts, with a
   * handle on each corner. Dragging a corner turns each part about its own
   * middle (about Z; Shift: tilts them).
   */
  private syncPlaceBox() {
    if (!this.placeBoxGroup.parent) this.scene.add(this.placeBoxGroup);
    disposeChildren(this.placeBoxGroup);
    this.placeCorners = [];
    const items = this.placeActive() ? this.turnItems() : [];
    if (!items.length) return;
    const corners: Vector3[] = [];
    const cornersOf = (b: Box3) => {
      for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) corners.push(new Vector3(x, y, z));
    };
    if (items.length === 1) {
      // one part: its own box, which turns with it
      const o = items[0];
      o.group.updateMatrixWorld();
      cornersOf(o.mesh.geometry.boundingBox!);
      for (const c of corners) c.applyMatrix4(o.group.matrixWorld);
    } else {
      const box = new Box3();
      for (const o of items) {
        o.group.updateMatrixWorld();
        box.union(o.mesh.geometry.boundingBox!.clone().applyMatrix4(o.group.matrixWorld));
      }
      cornersOf(box);
    }
    this.placeCorners = corners;
    this.placeCenter.set(0, 0, 0);
    for (const c of corners) this.placeCenter.addScaledVector(c, 1 / 8);
    // corner index = x*4 + y*2 + z: the 12 edges join corners that differ in one of them
    const seg: number[] = [];
    for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) if (!(i & bit)) seg.push(...corners[i].toArray(), ...corners[i | bit].toArray());
    const lines = this.fatLines(new Float32Array(seg), '#1d7fd1', 2);
    lines.renderOrder = 1002;
    const pos = new Float32Array(corners.flatMap((c) => c.toArray()));
    const dot = (color: number, size: number, order: number) => {
      const p = new Points(
        new BufferGeometry().setAttribute('position', new BufferAttribute(pos, 3)),
        new PointsMaterial({ color, size, sizeAttenuation: false, depthTest: false, transparent: true }),
      );
      p.renderOrder = order;
      p.raycast = () => {};
      return p;
    };
    this.placeBoxGroup.add(lines, dot(0xffffff, 15, 1003), dot(0x1d7fd1, 10, 1004));
  }

  /** The box corner under the cursor (within a few pixels), or -1. */
  private cornerAt(clientX: number, clientY: number, px = 14): number {
    let best = -1, bd = px;
    this.placeCorners.forEach((c, i) => {
      const [x, y] = this.toScreen([c.x, c.y, c.z]);
      const d = Math.hypot(x - clientX, y - clientY);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  }

  /** Grab a corner of the box: the parts turn about the middle of the box as the cursor goes round it. */
  private startTurn(e: PointerEvent): boolean {
    if (this.cornerAt(e.clientX, e.clientY) < 0) return false;
    const items = this.turnItems().map((obj) => ({ obj, pos: obj.group.position.clone(), quat: obj.group.quaternion.clone(), mid: obj.mesh.geometry.boundingBox!.getCenter(new Vector3()).applyMatrix4(obj.group.matrixWorld) }));
    if (!items.length) return false;
    const center = this.placeCenter.clone();
    // about the vertical (the parts stay standing); Shift: about the horizontal axis that lies across the screen (tilt)
    const axis = new Vector3(0, 0, 1);
    if (e.shiftKey) {
      const toCam = this.camera.getWorldDirection(new Vector3()).negate();
      toCam.z = 0;
      if (toCam.lengthSq() < 1e-9) toCam.set(0, -1, 0);
      axis.copy(toCam.normalize());
    }
    const [cx, cy] = this.toScreen([center.x, center.y, center.z]);
    const toEye = this.camera.getWorldDirection(new Vector3()).negate();
    this.turning = { items, center, axis, cx, cy, a0: Math.atan2(e.clientY - cy, e.clientX - cx), sign: axis.dot(toEye) >= 0 ? -1 : 1, moved: false };
    this.controls.enabled = false;
    return true;
  }

  private moveTurn(e: PointerEvent) {
    const t = this.turning;
    if (!t) {
      // show that a corner can be grabbed
      if (!e.buttons && this.placeCorners.length) {
        const near = this.cornerAt(e.clientX, e.clientY) >= 0;
        if (near !== this.cornerCursor) {
          this.cornerCursor = near;
          this.renderer.domElement.style.cursor = near ? 'grab' : '';
        }
      }
      return;
    }
    let angle = (Math.atan2(e.clientY - t.cy, e.clientX - t.cx) - t.a0) * t.sign;
    // snapping (setting), or Ctrl / Cmd for steps of 15°
    const step = this.turnSnap || (e.ctrlKey || e.metaKey ? 15 : 0);
    if (step) angle = (Math.round((angle * 180) / Math.PI / step) * step * Math.PI) / 180;
    if (Math.abs(angle) > 1e-6) t.moved = true;
    const r = new Quaternion().setFromAxisAngle(t.axis, angle);
    for (const it of t.items) {
      it.obj.group.quaternion.copy(r).multiply(it.quat);
      it.obj.group.position.copy(it.pos).sub(it.mid).applyQuaternion(r).add(it.mid);
      it.obj.group.updateMatrixWorld(true);
    }
    this.syncPlaceBox();
    this.requestRender();
  }
  private cornerCursor = false;

  private endTurn() {
    const t = this.turning!;
    this.turning = null;
    this.controls.enabled = true;
    this.pointerDown = null;
    if (!t.moved) return;
    const moves = t.items.map(({ obj }) => {
      const g = obj.group;
      return { id: obj.part.id, t: { position: [round(g.position.x), round(g.position.y), round(g.position.z)] as Vec3, rotation: eulerDegFromQuaternion(g.quaternion as Quaternion), scale: [g.scale.x, g.scale.y, g.scale.z] as Vec3 } };
    });
    if (this.cb.onTransformsEnd) this.cb.onTransformsEnd(moves);
    else for (const m of moves) this.cb.onTransformEnd(m.id, m.t);
  }

  // ------------------------------------------------------------------ brush marking

  private startBrush(e: PointerEvent) {
    const info = this.pick(e.clientX, e.clientY);
    if (!info) return; // empty space: orbit as usual
    this.brushing = { erase: e.ctrlKey || e.metaKey, pending: null, last: { x: e.clientX, y: e.clientY } };
    this.controls.enabled = false;
    this.cb.onBrush?.([{ ...info, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, clientX: e.clientX, clientY: e.clientY }], this.brushing.erase);
  }

  private moveBrush(e: PointerEvent) {
    this.showBrushRing(e.clientX, e.clientY);
    const b = this.brushing;
    if (!b) return;
    const first = !b.pending;
    b.pending = e;
    if (!first) return;
    requestAnimationFrame(() => {
      const br = this.brushing;
      const ev = br?.pending;
      if (!br || !ev) return;
      br.pending = null;
      // the mouse reports only a few positions on a fast drag: sample the line
      // from the last one to this one every few pixels, so the stroke has no gaps
      const dx = ev.clientX - br.last.x, dy = ev.clientY - br.last.y;
      const steps = Math.min(48, Math.max(1, Math.ceil(Math.hypot(dx, dy) / 4)));
      const infos: PickInfo[] = [];
      for (let i = 1; i <= steps; i++) {
        const x = br.last.x + (dx * i) / steps, y = br.last.y + (dy * i) / steps;
        const info = this.pick(x, y);
        if (info) infos.push({ ...info, shift: ev.shiftKey, ctrl: ev.ctrlKey || ev.metaKey, clientX: x, clientY: y });
      }
      br.last = { x: ev.clientX, y: ev.clientY };
      if (infos.length) this.cb.onBrush?.(infos, br.erase);
    });
  }

  /** Draw the brush as a circle lying on the surface under the cursor, at its real size. */
  private showBrushRing(clientX: number, clientY: number) {
    const s = this.state;
    const info = s?.pickMode === 'brush' ? this.pick(clientX, clientY) : null;
    if (!info || !s) return this.hideBrushRing();
    const N = 48;
    if (!this.brushRing) {
      const g = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(N * 6), 3));
      this.brushRing = new LineSegments(g, new LineBasicMaterial({ color: 0x0b8cd4, depthTest: false, transparent: true }));
      this.brushRing.renderOrder = 1005;
      this.brushRing.raycast = () => {};
      this.brushRing.frustumCulled = false;
      this.scene.add(this.brushRing);
    }
    const r = s.settings.triEdit.brushRadius;
    const n = new Vector3(...info.normal).normalize();
    const u = new Vector3().crossVectors(n, Math.abs(n.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0)).normalize();
    const v = new Vector3().crossVectors(n, u);
    const c = new Vector3(...info.point);
    const pos = this.brushRing.geometry.getAttribute('position') as BufferAttribute;
    const at = (k: number) => {
      const a = (k / N) * Math.PI * 2;
      return c.clone().addScaledVector(u, Math.cos(a) * r).addScaledVector(v, Math.sin(a) * r);
    };
    for (let k = 0; k < N; k++) {
      const p0 = at(k), p1 = at(k + 1);
      pos.setXYZ(k * 2, p0.x, p0.y, p0.z);
      pos.setXYZ(k * 2 + 1, p1.x, p1.y, p1.z);
    }
    pos.needsUpdate = true;
    this.brushRing.visible = true;
    this.requestRender();
  }

  private hideBrushRing() {
    if (!this.brushRing?.visible) return;
    this.brushRing.visible = false;
    this.requestRender();
  }

  private endBrush() {
    this.brushing = null;
    this.controls.enabled = true;
    this.pointerDown = null;
  }

  /**
   * Triangles (local ids) of a part whose centres fall inside a screen
   * rectangle. Without `through`, only triangles facing the camera and not
   * hidden behind other surfaces count.
   */
  trianglesInRect(partId: string, x0: number, y0: number, x1: number, y1: number, through: boolean, crossing = false): number[] {
    const o = this.objects.get(partId);
    if (!o) return [];
    const cam = this.camera;
    cam.updateMatrixWorld();
    o.mesh.updateMatrixWorld();
    const rect = this.renderer.domElement.getBoundingClientRect();
    const nx0 = ((x0 - rect.left) / rect.width) * 2 - 1, nx1 = ((x1 - rect.left) / rect.width) * 2 - 1;
    const ny0 = -((y1 - rect.top) / rect.height) * 2 + 1, ny1 = -((y0 - rect.top) / rect.height) * 2 + 1;
    const mw = o.mesh.matrixWorld;
    const mvp = new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).multiply(mw);
    const e = mvp.elements, w = mw.elements;
    const mesh = o.part.mesh;
    const p = mesh.positions, idx = mesh.indices;
    const nt = idx.length / 3;
    const camPos = cam.getWorldPosition(new Vector3());
    const viewDir = new Vector3(0, 0, -1).applyQuaternion(cam.getWorldQuaternion(new Quaternion()));
    const ortho = cam === this.ortho;
    const det = new Matrix3().setFromMatrix4(mw).determinant();
    const out: number[] = [];
    const shown = through ? [] : [...this.objects.values()].filter((x) => x.part.visible);
    const meshes = shown.map((x) => x.mesh);
    // how far the rays start in front of the parts (orthographic), and how close a
    // hit must be to count as the triangle itself: both from the size of what is shown
    const sphere = shown.reduce((b, x) => b.expandByObject(x.mesh), new Box3()).getBoundingSphere(new Sphere());
    const reach = sphere.radius * 2 + 10;
    const eps = Math.max(1e-5, sphere.radius * 2e-5);
    const rc = new Raycaster();
    (rc as unknown as { firstHitOnly: boolean }).firstHitOnly = true;
    const n = new Vector3(), d = new Vector3(), q = new Vector3(), origin = new Vector3();
    // screen position of every vertex, worked out once (z = 2: behind the camera)
    const nv = p.length / 3;
    const sx = new Float32Array(nv), sy = new Float32Array(nv), behind = new Uint8Array(nv);
    for (let i = 0; i < nv; i++) {
      const lx = p[i * 3], ly = p[i * 3 + 1], lz = p[i * 3 + 2];
      const cw = e[3] * lx + e[7] * ly + e[11] * lz + e[15];
      if (cw <= 0) {
        behind[i] = 1;
        continue;
      }
      sx[i] = (e[0] * lx + e[4] * ly + e[8] * lz + e[12]) / cw;
      sy[i] = (e[1] * lx + e[5] * ly + e[9] * lz + e[13]) / cw;
    }
    const inRect = (x: number, y: number) => x >= nx0 && x <= nx1 && y >= ny0 && y <= ny1;
    /** Is the world point seen from the camera (nothing in front of it but triangle t itself)? */
    const seen = (t: number) => {
      if (ortho) {
        d.copy(viewDir);
        origin.copy(q).addScaledVector(viewDir, -(q.clone().sub(sphere.center).dot(viewDir) + reach));
      } else {
        origin.copy(camPos);
        d.copy(q).sub(camPos).normalize();
      }
      const dist = origin.distanceTo(q);
      rc.set(origin, d);
      rc.far = dist + eps;
      const hit = rc.intersectObjects(meshes, false)[0];
      return !hit || (hit.object === o.mesh && hit.faceIndex === t) || hit.distance >= dist - eps;
    };
    const world = (lx: number, ly: number, lz: number) => q.set(w[0] * lx + w[4] * ly + w[8] * lz + w[12], w[1] * lx + w[5] * ly + w[9] * lz + w[13], w[2] * lx + w[6] * ly + w[10] * lz + w[14]);
    for (let t = 0; t < nt; t++) {
      const ia = idx[t * 3], ib = idx[t * 3 + 1], ic = idx[t * 3 + 2];
      if (behind[ia] || behind[ib] || behind[ic]) continue;
      const ax = sx[ia], ay = sy[ia], bx = sx[ib], by = sy[ib], cx = sx[ic], cy = sy[ic];
      const ina = inRect(ax, ay), inb = inRect(bx, by), inc = inRect(cx, cy);
      if (crossing) {
        // touched by the window: a corner inside it, or the two overlap (separating axes)
        if (!ina && !inb && !inc && !triTouchesRect(ax, ay, bx, by, cx, cy, nx0, ny0, nx1, ny1)) continue;
      } else if (!ina || !inb || !inc) continue; // completely inside
      if (through) {
        out.push(t);
        continue;
      }
      const a = ia * 3, b = ib * 3, cc = ic * 3;
      const lx = (p[a] + p[b] + p[cc]) / 3, ly = (p[a + 1] + p[b + 1] + p[cc + 1]) / 3, lz = (p[a + 2] + p[b + 2] + p[cc + 2]) / 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[cc] - p[a], vy = p[cc + 1] - p[a + 1], vz = p[cc + 2] - p[a + 2];
      n.set(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx).transformDirection(mw);
      if (det < 0) n.negate();
      world(lx, ly, lz);
      if (n.dot(ortho ? viewDir : d.copy(q).sub(camPos)) >= 0) continue; // facing away
      // visible when its middle is seen, or failing that a point near one of its
      // corners (a triangle half behind something else still counts)
      let vis = seen(t);
      for (let k = 0; k < 3 && !vis; k++) {
        const o3 = idx[t * 3 + k] * 3;
        world(lx + (p[o3] - lx) * 0.8, ly + (p[o3 + 1] - ly) * 0.8, lz + (p[o3 + 2] - lz) * 0.8);
        vis = seen(t);
      }
      if (vis) out.push(t);
    }
    return out;
  }

  // ------------------------------------------------------------------ polyline drawing (cut)

  private ensurePoly() {
    if (this.poly) return this.poly;
    const r = this.container.getBoundingClientRect();
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'lasso-svg poly-svg');
    svg.setAttribute('width', String(r.width));
    svg.setAttribute('height', String(r.height));
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    const dots = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    svg.append(line, dots);
    this.container.appendChild(svg);
    this.poly = { points: [], svg, line, dots, cursor: null, snap: null };
    return this.poly;
  }

  /**
   * Where a click / the cursor puts the next point: back on the start point
   * (closes the shape), on a part corner or sharp edge (snapping on), or in
   * 15° steps from the previous point (Shift).
   */
  private polyPoint(e: PointerEvent | MouseEvent): { p: [number, number]; snap: 'vertex' | 'edge' | 'start' | null } {
    const pts = this.poly?.points ?? [];
    const last = pts[pts.length - 1];
    if (pts.length >= 3 && Math.hypot(e.clientX - pts[0][0], e.clientY - pts[0][1]) < 10) return { p: [pts[0][0], pts[0][1]], snap: 'start' };
    if (e.shiftKey && last) {
      const dx = e.clientX - last[0], dy = e.clientY - last[1];
      const len = Math.hypot(dx, dy);
      const step = Math.PI / 12;
      const a = Math.round(Math.atan2(dy, dx) / step) * step;
      return { p: [last[0] + Math.cos(a) * len, last[1] + Math.sin(a) * len], snap: null };
    }
    if (this.state?.settings.cutSnap && !e.altKey) {
      const hit = this.pick(e.clientX, e.clientY);
      if (hit) {
        const v = this.snapVertex(hit.partId, hit.faceIndex, e.clientX, e.clientY, 10);
        if (v) return { p: this.toScreen(v), snap: 'vertex' };
        const seg = this.snapEdge(hit.partId, hit.faceIndex, hit.point, e.clientX, e.clientY, 10);
        if (seg) {
          // closest point on the edge, in screen space
          const [ax, ay] = this.toScreen(seg[0]), [bx, by] = this.toScreen(seg[1]);
          const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
          const t = l2 > 0 ? Math.max(0, Math.min(1, ((e.clientX - ax) * dx + (e.clientY - ay) * dy) / l2)) : 0;
          return { p: [ax + dx * t, ay + dy * t], snap: 'edge' };
        }
      }
    }
    return { p: [e.clientX, e.clientY], snap: null };
  }

  private drawPoly() {
    const pl = this.poly;
    if (!pl) return;
    const r = this.container.getBoundingClientRect();
    const pts = pl.cursor ? [...pl.points, pl.cursor] : pl.points;
    pl.line.setAttribute('points', pts.map(([x, y]) => `${x - r.left},${y - r.top}`).join(' '));
    pl.svg.classList.toggle('closing', pl.snap === 'start');
    pl.dots.innerHTML =
      pl.points.map(([x, y], i) => `<circle class="${i === 0 && pl.snap === 'start' ? 'start' : ''}" cx="${x - r.left}" cy="${y - r.top}" r="${i === 0 && pl.snap === 'start' ? 7 : 4}"></circle>`).join('') +
      (pl.cursor && (pl.snap === 'vertex' || pl.snap === 'edge')
        ? `<rect class="snap ${pl.snap}" x="${pl.cursor[0] - r.left - 5}" y="${pl.cursor[1] - r.top - 5}" width="10" height="10"></rect>`
        : '');
  }

  private clickPoly(e: PointerEvent) {
    const d = this.pointerDown;
    this.pointerDown = null;
    if (!d || e.button !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
    const pl = this.ensurePoly();
    const { p: q, snap } = this.polyPoint(e);
    if (snap === 'start') {
      // back at the start point: the shape is closed, cut it out
      const pts = pl.points.slice();
      this.cancelPolyline();
      this.cb.onPolyline?.(pts, true);
      return;
    }
    const last = pl.points[pl.points.length - 1];
    if (last && Math.hypot(q[0] - last[0], q[1] - last[1]) < 3) return; // second click of a double-click
    pl.points.push(q);
    this.drawPoly();
  }

  private movePoly(e: PointerEvent) {
    if (!this.state?.polyMode) return;
    const pl = this.poly ?? (this.state.settings.cutSnap ? this.ensurePoly() : null);
    if (!pl) return;
    const r = this.polyPoint(e);
    pl.cursor = r.p;
    pl.snap = r.snap;
    this.drawPoly();
  }

  /** Remove the last polyline point. */
  undoPolyPoint() {
    if (!this.poly) return;
    this.poly.points.pop();
    this.drawPoly();
  }

  polyPointCount() {
    return this.poly?.points.length ?? 0;
  }

  finishPolyline() {
    const pl = this.poly;
    const pts = pl ? pl.points.slice() : [];
    this.cancelPolyline();
    if (pts.length >= 2) this.cb.onPolyline?.(pts, false);
  }

  cancelPolyline() {
    this.poly?.svg.remove();
    this.poly = null;
  }

  /** Zoom so the given screen rectangle (centre + size in px) fills the view. */
  zoomToRect(cx: number, cy: number, w: number, h: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const frac = Math.max(w / rect.width, h / rect.height);
    const ndc = new Vector2(((cx - rect.left) / rect.width) * 2 - 1, -((cy - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const meshes = [...this.objects.values()].filter((o) => o.part.visible).map((o) => o.mesh);
    (this.raycaster as unknown as { firstHitOnly: boolean }).firstHitOnly = true;
    const hit = this.raycaster.intersectObjects(meshes, false)[0];
    const viewDir = new Vector3().subVectors(this.controls.target, this.camera.position).normalize();
    // without a hit, use the point at the current target depth
    const newTarget = hit
      ? hit.point.clone()
      : this.raycaster.ray.at(this.raycaster.ray.origin.distanceTo(this.controls.target), new Vector3());
    if (this.camera === this.ortho) {
      const shift = newTarget.clone().sub(this.controls.target);
      this.ortho.position.add(shift);
      this.controls.target.copy(newTarget);
      this.ortho.zoom = Math.min(this.ortho.zoom / frac, 1e5);
      this.ortho.updateProjectionMatrix();
    } else {
      const dist = this.camera.position.distanceTo(newTarget) * frac;
      this.controls.target.copy(newTarget);
      this.camera.position.copy(newTarget).addScaledVector(viewDir, -Math.max(dist, 0.5));
      this.perspective.near = Math.max(0.01, dist / 1000);
      this.perspective.updateProjectionMatrix();
    }
    this.controls.update();
    this.requestRender();
  }

  // ------------------------------------------------------------------ measurement labels (HTML, beside the parts)

  private labelLayer: HTMLDivElement | null = null;
  private labelSvg: SVGSVGElement | null = null;
  private labels: (MeasureLabel & { el: HTMLDivElement; line: SVGLineElement; dot: SVGCircleElement })[] = [];
  /** label being dragged: its live offset overrides the stored one */
  private labelDrag: { id: number | string; offset: [number, number] } | null = null;

  /**
   * Measurement values are shown as labels at the side of the parts, joined to
   * the measured spot by a leader line, so they never cover the part. Drag a
   * label to put it anywhere (it then follows its point); double-click it to
   * send it back to the side.
   */
  private buildLabels(list: MeasureLabel[]) {
    if (!this.labelLayer) {
      const layer = document.createElement('div');
      layer.className = 'measure-labels';
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      layer.appendChild(svg);
      this.container.appendChild(layer);
      this.labelLayer = layer;
      this.labelSvg = svg;
    }
    for (const l of this.labels) l.el.remove(), l.line.remove(), l.dot.remove();
    this.labels = list.map((m) => {
      const el = document.createElement('div');
      el.className = m.cls ? `measure-label ${m.cls}` : 'measure-label';
      el.textContent = m.text;
      el.title = m.pin ? 'Drag to move · double-click to put it back' : 'Drag to move · double-click to put it back at the side';
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('r', '3');
      this.labelSvg!.append(line, dot);
      this.labelLayer!.appendChild(el);
      el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        el.setPointerCapture(e.pointerId);
        const r = el.getBoundingClientRect();
        const grab = [e.clientX - r.left, e.clientY - r.top];
        const move = (ev: PointerEvent) => {
          const a = this.labelAnchor(m.anchor);
          if (!a) return;
          const c = this.container.getBoundingClientRect();
          this.labelDrag = { id: m.id, offset: [ev.clientX - c.left - grab[0] - a[0], ev.clientY - c.top - grab[1] - a[1]] };
          this.requestRender();
        };
        const up = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', up);
          const d = this.labelDrag;
          if (d && d.id === m.id) this.cb.onLabelMove?.(m.id, d.offset);
          else this.labelDrag = null;
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
      });
      el.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.cb.onLabelMove?.(m.id, null);
      });
      return { ...m, el, line, dot };
    });
    // the stored offset now matches the drag
    if (this.labelDrag && list.some((l) => l.id === this.labelDrag!.id && l.offset)) this.labelDrag = null;
    this.requestRender();
  }

  /** Screen position (container pixels) of a world point, or null behind the camera. */
  private labelAnchor(p: Vec3): [number, number] | null {
    const v = new Vector3(...p).project(this.camera);
    if (v.z > 1 || v.z < -1) return null;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
  }

  private layoutLabels(w: number, h: number) {
    if (!this.labels.length) return;
    this.labelSvg!.setAttribute('width', String(w));
    this.labelSvg!.setAttribute('height', String(h));
    // screen box of the visible parts: free labels line up in a column beside it
    let x0 = Infinity, x1 = -Infinity;
    const box = new Box3(), v = new Vector3();
    for (const o of this.objects.values()) {
      if (!o.group.visible) continue;
      box.setFromObject(o.mesh);
      for (let i = 0; i < 8; i++) {
        v.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).project(this.camera);
        const x = ((v.x + 1) / 2) * w;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
      }
    }
    const gapPx = 28, edge = 8;
    const sizes = this.labels.map((l) => [l.el.offsetWidth, l.el.offsetHeight]);
    const widest = Math.max(...sizes.map((s) => s[0]));
    const right = Number.isFinite(x1) && x1 + gapPx + widest <= w - edge;
    const left = !right && Number.isFinite(x0) && x0 - gapPx - widest >= edge;
    const colX = right ? x1 + gapPx : left ? x0 - gapPx - widest : w - edge - widest;
    const anchors = this.labels.map((l) => this.labelAnchor(l.anchor));
    // labels in the column keep the order of their points from top to bottom, without overlapping
    const free = this.labels.map((_, i) => i).filter((i) => anchors[i] && !(this.labelDrag?.id === this.labels[i].id) && !this.labels[i].offset && !this.labels[i].pin);
    free.sort((a, b) => anchors[a]![1] - anchors[b]![1]);
    const pos = new Map<number, [number, number]>();
    let yNext = edge;
    for (const i of free) {
      const hgt = sizes[i][1];
      const y = Math.min(Math.max(anchors[i]![1] - hgt / 2, yNext), h - edge - hgt);
      pos.set(i, [colX + (left ? widest - sizes[i][0] : 0), y]);
      yNext = y + hgt + 6;
    }
    this.labels.forEach((l, i) => {
      const a = anchors[i];
      const show = !!a;
      const off = this.labelDrag?.id === l.id ? this.labelDrag.offset : l.offset;
      l.el.style.display = show ? '' : 'none';
      // a label still sitting on its point needs no leader
      l.line.style.display = l.dot.style.display = show && !(l.pin && !off) ? '' : 'none';
      if (!a) return;
      const [lw, lh] = sizes[i];
      const q = off ? [a[0] + off[0], a[1] + off[1]] : l.pin ? [a[0] - l.pin[0] * lw, a[1] - l.pin[1] * lh] : pos.get(i)!;
      // never lose a label off the edge of the view
      const p = [Math.min(Math.max(q[0], edge), w - edge - lw), Math.min(Math.max(q[1], edge), h - edge - lh)];
      l.el.style.transform = `translate(${p[0].toFixed(1)}px, ${p[1].toFixed(1)}px)`;
      // leader from the measured point to the nearest point of the label
      const tx = Math.min(Math.max(a[0], p[0]), p[0] + lw), ty = Math.min(Math.max(a[1], p[1]), p[1] + lh);
      l.line.setAttribute('x1', a[0].toFixed(1));
      l.line.setAttribute('y1', a[1].toFixed(1));
      l.line.setAttribute('x2', tx.toFixed(1));
      l.line.setAttribute('y2', ty.toFixed(1));
      l.dot.setAttribute('cx', a[0].toFixed(1));
      l.dot.setAttribute('cy', a[1].toFixed(1));
    });
  }

  // ------------------------------------------------------------------ annotations (measurements, picked points)

  private syncAnnotations(s: AppState) {
    const key = [s.tool, s.measurements, s.measurePending, s.pointPicks, s.perfPoints, s.parts, s.settings.perforate.mode, s.settings.props.mode, s.settings.dimensions, s.selection, s.infoPart, s.infoOnly];
    if (key.length === this.annotKey.length && key.every((k, i) => k === this.annotKey[i])) return;
    this.annotKey = key;
    disposeChildren(this.annotGroup);
    const pts: Vec3[] = [];
    const segs: number[] = [];
    const accent = ACCENT_HEX;
    const ring = (c: Vec3, n: Vec3, r: number, color = accent) => {
      const nn = new Vector3(...n).normalize();
      const u = new Vector3().crossVectors(nn, Math.abs(nn.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)).normalize();
      const v = new Vector3().crossVectors(nn, u);
      const arr: number[] = [];
      for (let i = 0; i <= 64; i++) {
        const a = (i / 64) * Math.PI * 2;
        const p = new Vector3(...c).addScaledVector(u, Math.cos(a) * r).addScaledVector(v, Math.sin(a) * r);
        arr.push(p.x, p.y, p.z);
      }
      const line = new Line(new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(arr), 3)), new LineBasicMaterial({ color, depthTest: false, transparent: true }));
      line.renderOrder = 1001;
      this.annotGroup.add(line);
    };
    const labels: MeasureLabel[] = [];
    if (s.tool === 'measure' || s.tool === 'dimensions') {
      labels.push(...this.dimensionLabels(s));
      for (const m of s.measurements) {
        pts.push(...m.draw.points);
        for (const [a, b] of m.draw.segments) segs.push(...a, ...b);
        for (const c of m.draw.circles) ring(c.c, c.n, c.r);
        labels.push({ id: m.id, text: measureText(m, s.settings.dimensions.unit, s.settings.dimensions.showUnits !== false), anchor: m.draw.label.pos, offset: m.draw.label.offset });
      }
      for (const e of s.measurePending.entities) {
        const en = e.entity;
        if (en.kind === 'point') pts.push(en.p);
        else if (en.kind === 'line') segs.push(...en.a, ...en.b);
        else if (en.kind === 'plane') {
          pts.push(en.p);
          const size = 5;
          segs.push(...en.p, en.p[0] + en.n[0] * size, en.p[1] + en.n[1] * size, en.p[2] + en.n[2] * size);
        } else if (en.kind === 'circle') ring(en.c, en.n, en.r, 0x22d3ee);
        else if (en.kind === 'sphere') ring(en.c, [0, 0, 1], en.r, 0x22d3ee);
      }
      pts.push(...s.measurePending.points);
    }
    this.buildLabels(labels);
    const markers: { pick: { partId: string; point: Vec3; normal: Vec3 }; color: number }[] = [];
    if (s.tool === 'label' && s.pointPicks.label) markers.push({ pick: s.pointPicks.label, color: accent });
    if (s.tool === 'props' && s.settings.props.mode === 'single') {
      if (s.pointPicks.propStart) markers.push({ pick: s.pointPicks.propStart, color: accent });
      if (s.pointPicks.propEnd) markers.push({ pick: s.pointPicks.propEnd, color: 0x22d3ee });
    }
    if (s.tool === 'perforate' && s.settings.perforate.mode === 'points') for (const p of s.perfPoints) markers.push({ pick: p, color: accent });
    for (const mk of markers) {
      const w = this.localToWorld(mk.pick.partId, mk.pick.point, mk.pick.normal);
      if (!w) continue;
      pts.push(w.point);
      const o = this.objects.get(mk.pick.partId);
      const len = Math.max(2, (o?.mesh.geometry.boundingSphere?.radius ?? 20) * 0.15);
      segs.push(...w.point, w.point[0] + w.normal[0] * len, w.point[1] + w.normal[1] * len, w.point[2] + w.normal[2] * len);
    }
    if (pts.length) {
      const g = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(pts.flat()), 3));
      const p = new Points(g, new PointsMaterial({ color: accent, size: 9, sizeAttenuation: false, depthTest: false, transparent: true }));
      p.renderOrder = 1002;
      this.annotGroup.add(p);
    }
    if (segs.length) {
      const l = new LineSegments(
        new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(segs), 3)),
        new LineBasicMaterial({ color: accent, depthTest: false, transparent: true }),
      );
      l.renderOrder = 1001;
      this.annotGroup.add(l);
    }
  }

  /**
   * Dimensions tab: exact world bounding box of each selected part with
   * X / Y / Z dimension lines and labels.
   */
  private markerKey: unknown = null;
  private markerGroup = new Group();

  /** Red markers (e.g. where parts collide), always on top. */
  private contourGroup = new Group();
  private contourKey: unknown[] = [];

  /** While indicating joint contours: the section's contours, and the points picked so far. */
  private syncContourPick(s: AppState) {
    const on = s.pickMode === 'contour' && s.tool === 'cut';
    const key = [on, s.contourLines, s.settings.joint.picks];
    if (key.every((k, i) => k === this.contourKey[i])) return;
    this.contourKey = key;
    if (!this.contourGroup.parent) this.scene.add(this.contourGroup);
    disposeChildren(this.contourGroup);
    this.contourGroup.clear();
    if (on && s.contourLines?.length) {
      const l = this.fatLines(s.contourLines, '#3fa7ff', 3);
      (l.material as Material).depthTest = false;
      l.renderOrder = 1005;
      l.raycast = () => {};
      this.contourGroup.add(l);
    }
    const picks = s.settings.joint.picks;
    if (on && picks.length) {
      // each point where it lands on the contour (the clicks are on the surface, off the plane)
      const L = s.contourLines;
      const snapped = picks.map((q) => {
        if (!L?.length) return q;
        let best = q, bd = Infinity;
        for (let i = 0; i < L.length; i += 6) {
          const ax = L[i], ay = L[i + 1], az = L[i + 2], dx = L[i + 3] - ax, dy = L[i + 4] - ay, dz = L[i + 5] - az;
          const l2 = dx * dx + dy * dy + dz * dz;
          const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - ax) * dx + (q[1] - ay) * dy + (q[2] - az) * dz) / l2)) : 0;
          const p: Vec3 = [ax + dx * t, ay + dy * t, az + dz * t];
          const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
          if (d < bd) (bd = d), (best = p);
        }
        return best;
      });
      const g = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(snapped.flat()), 3));
      const dots = new Points(g, new PointsMaterial({ color: 0x4ade80, size: 12, sizeAttenuation: false, depthTest: false }));
      dots.renderOrder = 1006;
      dots.raycast = () => {};
      this.contourGroup.add(dots);
    }
    this.requestRender();
  }

  private supportKey: unknown = null;
  private supportGroup = new Group();

  /** Support touch points while editing supports: dots always on top (dark rim, colour inside), and the place a dragged one would go. */
  private syncSupportPoints(s: AppState) {
    const sp = s.supportPoints ?? null;
    if (sp === this.supportKey) return;
    this.supportKey = sp;
    if (!this.supportGroup.parent) this.scene.add(this.supportGroup);
    disposeChildren(this.supportGroup);
    this.supportGroup.clear();
    if (sp && sp.pos.length) {
      const g = new BufferGeometry().setAttribute('position', new BufferAttribute(sp.pos, 3));
      // round dots (a disc texture; plain points are drawn as squares)
      const disc = discTexture();
      const rim = new Points(g, new PointsMaterial({ color: 0x0b0e13, size: 13, sizeAttenuation: false, depthTest: false, map: disc, alphaTest: 0.5, transparent: true }));
      const g2 = g.clone().setAttribute('color', new BufferAttribute(sp.col, 3));
      const dot = new Points(g2, new PointsMaterial({ vertexColors: true, size: 9, sizeAttenuation: false, depthTest: false, map: disc, alphaTest: 0.5, transparent: true }));
      rim.renderOrder = 1007;
      dot.renderOrder = 1008;
      rim.raycast = dot.raycast = () => {};
      this.supportGroup.add(rim, dot);
    }
    if (sp?.ghost) {
      const g = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(sp.ghost), 3));
      const ring = new Points(g, new PointsMaterial({ color: ACCENT_HEX, size: 20, sizeAttenuation: false, depthTest: false, transparent: true, opacity: 0.55, map: discTexture(), alphaTest: 0.1 }));
      ring.renderOrder = 1009;
      ring.raycast = () => {};
      this.supportGroup.add(ring);
    }
    if (sp?.hover) {
      // adding supports: where the support would touch the part, and its line down to where it stands
      const { at, foot } = sp.hover;
      const line = new LineSegments(
        new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([...at, ...foot]), 3)),
        new LineBasicMaterial({ color: 0x4deb73, depthTest: false, transparent: true, opacity: 0.85 }),
      );
      const g = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([...at, ...foot]), 3));
      const pts = new Points(g, new PointsMaterial({ color: 0x4deb73, size: 12, sizeAttenuation: false, depthTest: false, map: discTexture(), alphaTest: 0.5, transparent: true }));
      line.renderOrder = pts.renderOrder = 1010;
      line.raycast = pts.raycast = () => {};
      this.supportGroup.add(line, pts);
    }
    this.requestRender();
  }

  private alignKey: unknown[] = [];
  private alignGroup = new Group();

  /** Align: the picked faces, to move (orange) and targets (cyan), numbered by pair. */
  private syncAlignPairs(s: AppState) {
    const on = s.tool === 'align' && s.workspace !== 'build';
    const key = [on, s.alignPairs, s.parts];
    if (key.every((k, i) => k === this.alignKey[i])) return;
    this.alignKey = key;
    if (!this.alignGroup.parent) this.scene.add(this.alignGroup);
    disposeChildren(this.alignGroup);
    this.alignGroup.clear();
    if (on)
      s.alignPairs.forEach((pair, i) => {
        for (const [f, color] of [[pair.src, 0xff9f1a], [pair.tgt, 0x22d3ee]] as const) {
          const part = f && s.parts.find((p) => p.id === f.partId);
          if (!f || !part || part.mesh !== f.mesh) continue;
          const g = new Group();
          this.applyTransform(g, part.transform);
          const m = triMesh(part.mesh, f.tris, color);
          (m.material as MeshBasicMaterial).transparent = true;
          (m.material as MeshBasicMaterial).opacity = 0.8;
          g.add(m);
          g.updateMatrixWorld(true);
          const c = new Vector3(...f.centroid).applyMatrix4(g.matrixWorld);
          this.alignGroup.add(g, textSprite(String(i + 1), [c.x, c.y, c.z], 0.032, [0.5, 0.5], { style: color === 0xff9f1a ? 'classic' : 'boxed', scale: 1 }));
        }
      });
    this.requestRender();
  }

  private syncMarkers(s: AppState) {
    const m = s.markers ?? null;
    if (m === this.markerKey) return;
    this.markerKey = m;
    if (!this.markerGroup.parent) this.scene.add(this.markerGroup);
    disposeChildren(this.markerGroup);
    this.markerGroup.clear();
    if (m && m.length) {
      const pos = new Float32Array(m.flat());
      const g = new BufferGeometry().setAttribute('position', new BufferAttribute(pos, 3));
      const ring = new Points(g, new PointsMaterial({ color: 0xff1744, size: 22, sizeAttenuation: false, depthTest: false, transparent: true, opacity: 0.45 }));
      const dot = new Points(g.clone(), new PointsMaterial({ color: 0xffffff, size: 6, sizeAttenuation: false, depthTest: false }));
      ring.renderOrder = dot.renderOrder = 1006;
      ring.raycast = dot.raycast = () => {};
      this.markerGroup.add(ring, dot);
    }
    this.requestRender();
  }

  /** Parts whose size is drawn while measuring: the selected ones, or the one whose information is shown. */
  private dimensionParts(s: AppState): Part[] {
    // switched off as a whole (Measure & Dimensions → Show on the part): measure without the sizes in the way
    if ((s.tool !== 'dimensions' && s.tool !== 'measure') || s.infoOnly || s.settings.dimensions.hide) return [];
    const sel = s.parts.filter((p) => p.visible && s.selection.includes(p.id));
    if (sel.length) return sel;
    // nothing selected: the part whose information is open, or the first one
    const shown = s.parts.find((p) => p.id === s.infoPart) ?? s.parts[0];
    return shown?.visible ? [shown] : [];
  }

  /** Where the dimension lines of a part's box run (shared by the lines and their labels). */
  private dimensionLayout(p: Part) {
    const b = worldBounds(p);
    const size = b.getSize(new Vector3());
    const mx = Math.max(size.x, size.y, size.z, 1);
    const off = mx * 0.08, tick = mx * 0.025;
    const { min: lo, max: hi } = b;
    return { lo, hi, size, off, tick, yF: lo.y - off, xR: hi.x + off, xz: hi.x + off * 0.7, yz: lo.y - off * 0.7 };
  }

  /** Name, path and X / Y / Z size of the parts as labels that can be dragged anywhere. */
  private dimensionLabels(s: AppState): MeasureLabel[] {
    const opt = s.settings.dimensions;
    const cls = `dim ${opt.style ?? 'classic'} sz-${opt.size ?? 'medium'}`;
    const out: MeasureLabel[] = [];
    for (const p of this.dimensionParts(s)) {
      const { lo, hi, size, off, tick, yF, xR, xz, yz } = this.dimensionLayout(p);
      const add = (k: string, text: string, anchor: Vec3, pin: [number, number], extra = '') =>
        out.push({ id: `${p.id}:${k}`, text, anchor, pin, cls: cls + extra, offset: opt.offsets?.[`${p.id}:${k}`] });
      const top: Vec3 = [(lo.x + hi.x) / 2, (lo.y + hi.y) / 2, hi.z + off * 0.6];
      const path = opt.showPath ? p.sourcePath ?? p.source ?? '' : '';
      if (opt.showName) add('name', p.name, top, [0.5, path ? 2.5 : 1.25], ' name');
      if (path) add('path', path, top, [0.5, 1.25], ' path');
      if (!opt.showDims) continue;
      const fmt = (v: number) => (opt.showUnits === false ? lengthIn(v, opt.unit) : fmtLength(v, opt.unit));
      add('x', `X ${fmt(size.x)}`, [(lo.x + hi.x) / 2, yF - tick, lo.z], [0.5, -0.15]);
      add('y', `Y ${fmt(size.y)}`, [xR + tick, (lo.y + hi.y) / 2, lo.z], [-0.08, 0.5]);
      add('z', `Z ${fmt(size.z)}`, [xz, yz, (lo.z + hi.z) / 2], [-0.08, 0.5]);
    }
    return out;
  }

  private syncDimensions(s: AppState) {
    const parts = this.dimensionParts(s);
    const opt = s.settings.dimensions;
    const key: unknown[] = [parts.length, opt.showDims, ...parts.flatMap((p) => [p.id, p.mesh, p.transform])];
    if (key.length === this.dimKey.length && key.every((k, i) => k === this.dimKey[i])) return;
    this.dimKey = key;
    disposeChildren(this.dimGroup);
    for (const sp of [...this.dimGroup.children]) this.dimGroup.remove(sp);
    for (const p of opt.showDims ? parts : []) {
      const { lo, hi, tick, yF, xR, xz, yz } = this.dimensionLayout(p);
      const box: number[] = [];
      const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? hi.x : lo.x, i & 2 ? hi.y : lo.y, i & 4 ? hi.z : lo.z]);
      for (const [i, j] of [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]) box.push(...corners[i], ...corners[j]);
      this.dimGroup.add(lines(new Float32Array(box), 0x3fa7ff, false));
      const dim: number[] = [];
      // X along the front-bottom edge, Y along the right-bottom edge, Z up the front-right edge
      dim.push(lo.x, yF, lo.z, hi.x, yF, lo.z);
      dim.push(lo.x, lo.y, lo.z, lo.x, yF - tick, lo.z, hi.x, lo.y, lo.z, hi.x, yF - tick, lo.z);
      dim.push(xR, lo.y, lo.z, xR, hi.y, lo.z);
      dim.push(hi.x, lo.y, lo.z, xR + tick, lo.y, lo.z, hi.x, hi.y, lo.z, xR + tick, hi.y, lo.z);
      dim.push(xz, yz, lo.z, xz, yz, hi.z);
      dim.push(hi.x, lo.y, hi.z, xz + tick * 0.7, yz - tick * 0.7, hi.z);
      this.dimGroup.add(lines(new Float32Array(dim), ACCENT_HEX, true));
    }
    this.requestRender();
  }

  /** Build Generation: printer build volume, platform and edge margin. */
  private syncBuildVolume(s: AppState) {
    const bv = s.buildView;
    const key = bv ? JSON.stringify(bv) + (this.gridLight ? 'l' : 'd') : '';
    if (key === this.volumeKey) return;
    this.volumeKey = key;
    disposeChildren(this.volumeGroup);
    if (!bv) return;
    const [X, Y, Z] = bv.volume;
    const hx = X / 2, hy = Y / 2;
    const box: number[] = [];
    const c = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? hx : -hx, i & 2 ? hy : -hy, i & 4 ? Z : 0]);
    for (const [i, j] of [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]) box.push(...c[i], ...c[j]);
    const lineCol = this.gridLight ? 0x5a6475 : 0x6b7a90;
    this.volumeGroup.add(lines(new Float32Array(box), lineCol, false));
    // editing supports by hand: no platform or grid in the way when looking at the part from below
    if (bv.hidePlatform) {
      this.requestRender();
      return;
    }
    // platform plate
    const plate = new Mesh(
      new PlaneGeometry(X, Y),
      new MeshBasicMaterial({ color: this.gridLight ? 0x9aa6b8 : 0x3a4352, transparent: true, opacity: 0.45, side: DoubleSide, depthWrite: false }),
    );
    plate.position.z = -0.05;
    plate.renderOrder = -1;
    plate.raycast = () => {};
    this.volumeGroup.add(plate);
    // usable area inside the margins
    const m = bv.margin;
    if (m > 0 && m * 2 < Math.min(X, Y)) {
      const r = [-hx + m, -hy + m, hx - m, hy - m];
      const seg = [r[0], r[1], 0, r[2], r[1], 0, r[2], r[1], 0, r[2], r[3], 0, r[2], r[3], 0, r[0], r[3], 0, r[0], r[3], 0, r[0], r[1], 0];
      this.volumeGroup.add(lines(new Float32Array(seg), ACCENT_HEX, false));
    }
    // platform grid every 10 mm (50 mm lines brighter)
    const grid: number[] = [], major: number[] = [];
    for (let x = Math.ceil(-hx / 10) * 10; x <= hx; x += 10) (x % 50 === 0 ? major : grid).push(x, -hy, 0.01, x, hy, 0.01);
    for (let y = Math.ceil(-hy / 10) * 10; y <= hy; y += 10) (y % 50 === 0 ? major : grid).push(-hx, y, 0.01, hx, y, 0.01);
    this.volumeGroup.add(lines(new Float32Array(grid), this.gridLight ? 0xb4bac4 : 0x2c313a, false));
    this.volumeGroup.add(lines(new Float32Array(major), this.gridLight ? 0x8c94a1 : 0x46505f, false));
    this.requestRender();
  }

  private refIds = new WeakMap<object, number>();
  private refCounter = 0;
  /** stable id per array identity (overlay cache keys) */
  private refId(o: object): number {
    let id = this.refIds.get(o);
    if (id === undefined) this.refIds.set(o, (id = ++this.refCounter));
    return id;
  }

  setCursor(c: string) {
    this.renderer.domElement.style.cursor = c;
  }
}

/** A measurement's label in the chosen length unit (angles stay in degrees). */
function measureText(m: AppState['measurements'][number], unit: LengthUnit | undefined, units = true): string {
  const t = m.draw.label.text;
  if (m.unit !== 'mm') return t;
  // the label shows the measured value (in mm): the same number in the unit, keeping a leading Ø
  const prefix = t.startsWith('Ø') ? 'Ø ' : '';
  if (!t.includes(m.value.toFixed(2))) return t;
  if (!units) return prefix + lengthIn(m.value, unit);
  return !unit || unit === 'mm' ? t : prefix + fmtLength(m.value, unit);
}

export interface LabelLook {
  style: LabelStyle;
  /** size factor */
  scale: number;
}

/**
 * A text label that always faces the camera and keeps its size on screen.
 * `look` picks one of the subtitle-like styles (default: ink text in a
 * white box with a blue frame).
 */
function textSprite(text: string, pos: Vec3, h = 0.045, anchor: [number, number] = [0.5, 0.5], look: LabelLook = { style: 'classic', scale: 1 }): Sprite {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  const st = look.style;
  const font = `${st === 'classic' ? 600 : 700} 28px Inter, system-ui, sans-serif`;
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + 24;
  c.width = w;
  c.height = 44;
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  if (st === 'classic' || st === 'boxed') {
    ctx.fillStyle = st === 'classic' ? 'rgba(255,255,255,0.94)' : 'rgba(0,0,0,0.62)';
    ctx.beginPath();
    ctx.roundRect(1, 1, w - 2, 42, st === 'classic' ? 0 : 4);
    ctx.fill();
    if (st === 'classic') {
      ctx.strokeStyle = '#0b8cd4';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    ctx.fillStyle = st === 'classic' ? '#0b0b0c' : '#ffffff';
  } else if (st === 'shadow') {
    ctx.shadowColor = 'rgba(0,0,0,0.95)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetX = 2;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = '#ffffff';
  } else {
    // outline / yellow: a black outline round the letters, no box
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 6;
    ctx.strokeText(text, 12, 23);
    ctx.fillStyle = st === 'yellow' ? '#ffe14d' : '#ffffff';
  }
  ctx.fillText(text, 12, 23);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  const sp = new Sprite(new SpriteMaterial({ map: tex, depthTest: false, sizeAttenuation: false, transparent: true }));
  const hh = h * look.scale;
  sp.scale.set((hh * w) / 44, hh, 1);
  sp.userData.textSize = [(hh * w) / 44, hh];
  sp.position.set(...pos);
  sp.center.set(anchor[0], anchor[1]);
  sp.renderOrder = 1003;
  sp.raycast = () => {};
  return sp;
}

function round(v: number) {
  return Math.round(v * 1e4) / 1e4;
}

function lines(seg: Float32Array, color: number, onTop: boolean): LineSegments {
  const l = new LineSegments(
    new BufferGeometry().setAttribute('position', new BufferAttribute(seg, 3)),
    new LineBasicMaterial({ color, depthTest: !onTop, transparent: onTop }),
  );
  l.renderOrder = 999;
  l.raycast = () => {};
  return l;
}

/** Does the screen triangle abc overlap the rectangle? (separating axis test) */
function triTouchesRect(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, x0: number, y0: number, x1: number, y1: number): boolean {
  if (Math.max(ax, bx, cx) < x0 || Math.min(ax, bx, cx) > x1 || Math.max(ay, by, cy) < y0 || Math.min(ay, by, cy) > y1) return false;
  const T = [ax, ay, bx, by, cx, cy];
  for (let i = 0; i < 3; i++) {
    const px = T[i * 2], py = T[i * 2 + 1], qx = T[((i + 1) % 3) * 2], qy = T[((i + 1) % 3) * 2 + 1];
    const nx = qy - py, ny = px - qx; // normal of this edge
    const tr = [0, 1, 2].map((k) => T[k * 2] * nx + T[k * 2 + 1] * ny);
    const rc = [x0 * nx + y0 * ny, x1 * nx + y0 * ny, x0 * nx + y1 * ny, x1 * nx + y1 * ny];
    if (Math.max(...tr) < Math.min(...rc) || Math.min(...tr) > Math.max(...rc)) return false;
  }
  return true;
}

/** Marked triangles: a light, matte sand colour, shaded by the lights so the shape under the marking stays readable. */
const MARK_COLOR = 0xffe2b5;

/** `lit`: drawn matte and shaded like the part (flat per triangle), instead of one flat bright colour. */
function triMesh(mesh: MeshData, tris: Uint32Array, color: number, lit = false): Mesh {
  const idx = new Uint32Array(tris.length * 3);
  for (let i = 0; i < tris.length; i++) {
    idx[i * 3] = mesh.indices[tris[i] * 3];
    idx[i * 3 + 1] = mesh.indices[tris[i] * 3 + 1];
    idx[i * 3 + 2] = mesh.indices[tris[i] * 3 + 2];
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(mesh.positions, 3));
  g.setIndex(new BufferAttribute(idx, 1));
  const m = new Mesh(
    g,
    lit
      ? // in front of the part's own surface (offset 1) but behind its edge lines (offset 0), so the edges stay visible on the marking
        new MeshLambertMaterial({ color, side: DoubleSide, flatShading: true, polygonOffset: true, polygonOffsetFactor: 0.5, polygonOffsetUnits: 0.5 })
      : new MeshBasicMaterial({ color, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
  );
  m.raycast = () => {};
  m.renderOrder = 998;
  return m;
}

function disposeChildren(o: Object3D) {
  for (const c of [...o.children]) {
    if (c instanceof Mesh || c instanceof LineSegments) {
      c.geometry.dispose();
      const mats = Array.isArray(c.material) ? c.material : [c.material];
      mats.forEach((m) => m.dispose());
    }
    disposeChildren(c);
    o.remove(c);
  }
}

let discTex: CanvasTexture | null = null;
/** A white disc on transparent: makes points round. */
function discTexture(): CanvasTexture {
  if (discTex) return discTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.arc(32, 32, 30, 0, Math.PI * 2);
  ctx.fill();
  discTex = new CanvasTexture(c);
  return discTex;
}
