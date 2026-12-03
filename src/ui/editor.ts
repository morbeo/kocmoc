import * as THREE from 'three';
import type { TrackDoc } from '../gen/trackDoc';
import { act, type Action } from './editorActions';
import { frameCamera } from './editorCams';
import { draw, placeGizmo, show } from './editorDoc';
import { attachEditorInput } from './editorInput';
import { close, open } from './editorSession';
import { createEditorState, type EditorState } from './editorState';
import { ev, type EditorHost } from './editorVars';
import './editor.css';

export type { EditorHost, EditorKeys } from './editorVars';

/**
 * The track editor (M8d, desktop only). Opens on the track flown now (a generated venue is baked
 * into a track file first), with the sim stopped and the ship hidden. Orbit, fly, top and side
 * cameras; click points to select them, drag the arrows to move them; insert, delete, roll, radius
 * and smooth; its own undo; the generator's checks shown live, red in 3D and listed. Every edit is
 * written to `gen.race.track`, so closing the editor races the edited track.
 *
 * The parts: editorVars (settings, host), editorState (what they share), editorDoc (the doc,
 * selection, panel), editorCams, editorSession (open, close), editorActions, editorInput (events).
 */
export function createEditor(host: EditorHost) {
  const s = createEditorState(host);
  attachEditorInput(s);
  if (import.meta.env.DEV) devHook(s);

  // keys (registered by the game with onKey, routed here while open)
  const on = (a: Action) => () => act(s, a);

  return {
    open: (start?: TrackDoc) => open(s, start),
    close: () => close(s),
    toggle(): void {
      if (s.active) close(s);
      else open(s);
    },
    get active(): boolean {
      return s.active;
    },
    /** The ghost tube is up: hide the solid track. */
    get ghost(): boolean {
      return s.active && ev.view.value === 'ghost';
    },
    act: (a: Action) => act(s, a),
    keys: {
      focus: on('focus'),
      frame: on('frame'),
      insert: on('insert'),
      remove: on('delete'),
      rollLeft: on('rollLeft'),
      rollRight: on('rollRight'),
      smooth: on('smooth'),
      camera: on('camera'),
      center: on('center'),
      step: on('step'),
      yawLeft: on('yawLeft'),
      yawRight: on('yawRight'),
      pitchUp: on('pitchUp'),
      pitchDown: on('pitchDown'),
      viewRollLeft: on('viewRollLeft'),
      viewRollRight: on('viewRollRight'),
    },
    /** A recording from the fly cam ended (or was discarded): show the editor again. */
    resume(): void {
      if (!s.active) return;
      s.panel.hidden = s.help.hidden = false;
      s.overlay.show(true);
      placeGizmo(s);
      draw(s);
    },
    /** The fly cam's pose, to record from. */
    pose(): { pos: THREE.Vector3; quat: THREE.Quaternion } {
      return { pos: s.camera.position, quat: s.camera.quaternion };
    },
    /** Once per frame instead of the game camera. `dt` is real frame time. */
    frame(dt: number): void {
      if (!s.active) return;
      if (s.pending) {
        show(s, s.pending, false);
        s.pending = null;
      }
      const view = host.view();
      frameCamera(s, dt);
      s.overlay.ghost(ev.view.value === 'ghost');
      s.overlay.frame(s.camera, view.h);
    },
  };
}

export type Editor = ReturnType<typeof createEditor>;

/** Dev server only: where things are on screen, for the e2e test. */
function devHook(s: EditorState): void {
  const { canvas, camera, orbit, pivot, v } = s;
  const screen = (p: THREE.Vector3) => {
    const r = canvas.getBoundingClientRect();
    v.copy(p).project(camera);
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  };
  (window as unknown as { __editor: unknown }).__editor = {
    point: (i: number) => s.doc?.points[i]?.p ?? null,
    screen: (i: number) => (s.doc?.points[i] ? screen(new THREE.Vector3(...s.doc.points[i].p)) : null),
    line: (i: number) => (s.base?.pos[i] ? screen(s.base.pos[i]) : null),
    samples: () => s.base?.pos.length ?? 0,
    /** the camera's line of sight and up, and the point it orbits */
    view: () => ({ fwd: camera.getWorldDirection(new THREE.Vector3()).toArray(), up: new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).toArray(), target: orbit.target.toArray() }),
    /** a spot `px` along the gizmo's arrow for `axis`, and the pivot */
    arrow: (axis: 'x' | 'y' | 'z', px: number) => {
      const c = screen(pivot.position);
      const d = camera.position.distanceTo(pivot.position) * 0.05;
      const e = screen(pivot.position.clone().add(new THREE.Vector3(axis === 'x' ? d : 0, axis === 'y' ? d : 0, axis === 'z' ? d : 0)));
      const len = Math.hypot(e.x - c.x, e.y - c.y) || 1;
      return { from: { x: c.x + ((e.x - c.x) / len) * px, y: c.y + ((e.y - c.y) / len) * px }, dir: { x: (e.x - c.x) / len, y: (e.y - c.y) / len } };
    },
  };
}
