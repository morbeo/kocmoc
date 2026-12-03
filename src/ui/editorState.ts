import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { noControls } from '../sim/ship';
import { EditHistory, type Vec3 } from '../gen/edit';
import type { Problem } from '../gen/record';
import type { TrackDoc } from '../gen/trackDoc';
import type { Track } from '../gen/track';
import { createEditScene } from '../world/editScene';
import type { EditorHost } from './editorVars';

/** A gizmo drag in progress: where it started, the points' starting places, and the latest preview. */
export interface Drag {
  start: THREE.Vector3;
  from: Map<number, Vec3>;
  base: TrackDoc;
  doc: TrackDoc | null;
}

/**
 * Everything the editor's parts share: the host, its DOM, three.js helpers, and the edit session.
 * One per editor; the parts are functions over it.
 */
export function createEditorState(host: EditorHost) {
  const { camera, canvas } = host;
  const overlay = createEditScene(host.scene);
  const panel = document.createElement('div');
  panel.id = 'edit-panel';
  panel.hidden = true;
  const help = document.createElement('div');
  help.id = 'edit-help';
  help.hidden = true;
  document.body.append(panel, help);

  const orbit = new OrbitControls(camera, canvas);
  orbit.enabled = false;
  orbit.enableDamping = false;
  orbit.zoomToCursor = true;
  orbit.screenSpacePanning = true;
  const gizmo = new TransformControls(camera, canvas);
  gizmo.enabled = false;
  gizmo.setSpace('world');
  const gizmoHelper = gizmo.getHelper();
  gizmoHelper.visible = false;
  host.scene.add(gizmoHelper);
  const pivot = new THREE.Object3D();
  host.scene.add(pivot);

  return {
    host,
    camera,
    canvas,
    overlay,
    panel,
    help,
    orbit,
    gizmo,
    gizmoHelper,
    pivot,

    active: false,
    doc: null as TrackDoc | null,
    base: null as Track | null,
    problems: [] as Problem[],
    history: new EditHistory(''),
    original: '',
    layer: 'scenario' as 'scenario' | 'user',
    selection: new Set<number>(),
    /** a doc shown while dragging, compiled on the next frame */
    pending: null as TrackDoc | null,
    drag: null as Drag | null,
    gizmoGrabbed: false,
    /** flat views: half the view's height, m */
    flatHalf: 500,
    /** the view was turned by steps: top and side no longer hold their angle */
    turned: false,
    extent: 1000,
    centre: new THREE.Vector3(),
    notice: '',
    saved: { near: camera.near, far: camera.far },
    /** a left or right press on the canvas, to tell clicks from drags */
    down: null as { x: number; y: number; button: number } | null,
    /** the right button is held in the fly cam */
    looking: false,
    controls: noControls(),

    // scratch
    ray: new THREE.Raycaster(),
    ndc: new THREE.Vector2(),
    v: new THREE.Vector3(),
    fwd: new THREE.Vector3(),
    bg: new THREE.Color(),
  };
}

export type EditorState = ReturnType<typeof createEditorState>;
