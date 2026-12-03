import * as THREE from 'three';
import { vars } from '../core/vars';
import { sampleInput } from '../input/input';
import { flyStep, turnView, type TurnAxis } from '../gen/edit';
import type { Problem } from '../gen/record';
import { radiusAt } from '../gen/track';
import { orbitLimits, type EditCam } from './editorPanel';
import { draw, selected } from './editorDoc';
import type { EditorState } from './editorState';
import { deg, ev, normalFov, rad, setUserVar } from './editorVars';

/** Distance a flat view sits back: far enough that the track has no perspective to speak of. */
export const flatDistance = (s: EditorState) => Math.max(4000, s.extent * 24);

export function setCam(s: EditorState, next: EditCam): void {
  const { camera, orbit, v, fwd } = s;
  const was = ev.cam.value;
  camera.getWorldDirection(fwd);
  let dist = camera.position.distanceTo(orbit.target);
  if (was === 'fly') {
    dist = Math.max(80, Math.min(s.extent, 300));
    orbit.target.copy(camera.position).addScaledVector(fwd, dist);
  } else if (was === 'top' || was === 'side') dist = s.flatHalf / Math.tan(rad(normalFov()) / 2);
  if (next !== was) setCamVar(next);
  if (next === 'top' || next === 'side') {
    if (was !== 'top' && was !== 'side') s.flatHalf = Math.max(20, dist * Math.tan(rad(camera.fov) / 2));
    const D = flatDistance(s);
    if (next === 'top') camera.position.copy(orbit.target).add(v.set(0, D, D * 1e-4));
    else {
      // side on, from where the camera was looking (level)
      fwd.y = 0;
      if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
      camera.position.copy(orbit.target).addScaledVector(fwd.normalize(), -D);
    }
  } else if (next !== was && (was === 'top' || was === 'side')) {
    // back from far away to the same view up close
    camera.position.copy(orbit.target).addScaledVector(fwd, -dist);
  }
  camera.up.set(0, 1, 0);
  s.turned = false;
  syncOrbitUp(s);
  if (next !== 'fly') camera.lookAt(orbit.target);
  configure(s);
  draw(s);
}

export function setCamVar(c: EditCam): void {
  setUserVar(ev.cam.path, c === 'orbit' ? undefined : c);
}

/** OrbitControls orbits about `camera.up` as it was when made: tell it the up changed. */
function syncOrbitUp(s: EditorState): void {
  const o = s.orbit as unknown as { _quat: THREE.Quaternion; _quatInverse: THREE.Quaternion };
  o._quat.setFromUnitVectors(s.camera.up, s.v.set(0, 1, 0));
  o._quatInverse.copy(o._quat).invert();
}

/**
 * Turn the view a step about one of its own axes, round the point it orbits (the fly cam turns in
 * place). Orbiting then goes round the view's new up, and top and side stop holding their angle.
 */
export function turn(s: EditorState, axis: TurnAxis, sign: number): void {
  const { camera, orbit } = s;
  const cam = ev.cam.value;
  const pivot = cam === 'fly' ? camera.position.clone() : orbit.target;
  turnView(camera.position, camera.quaternion, pivot, axis, sign * rad(Number(ev.viewStep.value)));
  if (cam !== 'fly') {
    camera.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    syncOrbitUp(s);
    s.turned = true;
    configure(s);
  }
}

/** Put the selection's middle (or the whole track's) in the middle of the view, without zooming. */
export function center(s: EditorState): void {
  const { doc, base, camera, orbit, v } = s;
  if (!doc || !base) return;
  const p = new THREE.Vector3();
  if (s.selection.size) {
    for (const i of s.selection) p.add(v.fromArray(doc.points[i].p));
    p.divideScalar(s.selection.size);
  } else p.copy(new THREE.Box3().setFromPoints(base.pos).getCenter(v));
  if (ev.cam.value === 'fly') {
    // face it, keeping the roll
    camera.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    camera.lookAt(p);
    camera.up.set(0, 1, 0);
    return;
  }
  camera.position.add(v.subVectors(p, orbit.target));
  orbit.target.copy(p);
  orbit.update();
}

/** Orbit controls for the camera in use: on or off, limits, and what the mouse buttons do. */
export function configure(s: EditorState): void {
  const { orbit } = s;
  const cam = ev.cam.value;
  orbit.enabled = s.active && cam !== 'fly' && !s.gizmo.dragging;
  const l = orbitLimits(cam, s.turned, s.extent);
  orbit.enableZoom = l.zoom;
  orbit.enableRotate = true;
  orbit.minPolarAngle = l.minPolar;
  orbit.maxPolarAngle = l.maxPolar;
  orbit.minDistance = l.minDistance;
  orbit.maxDistance = l.maxDistance;
  const [left, right] = l.leftDrag === 'rotate' ? [THREE.MOUSE.ROTATE, THREE.MOUSE.PAN] : [THREE.MOUSE.PAN, THREE.MOUSE.ROTATE];
  orbit.mouseButtons = { LEFT: left, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: right };
}

/** Look at a point, `size` m across, from where the camera is looking now. */
function lookAt(s: EditorState, p: THREE.Vector3, size: number): void {
  const { camera, orbit, fwd } = s;
  const cam = ev.cam.value;
  camera.getWorldDirection(fwd);
  const dist = Math.max(20, size / Math.tan(rad(normalFov()) / 2));
  if (cam === 'fly') {
    camera.position.copy(p).addScaledVector(fwd, -dist);
    return;
  }
  orbit.target.copy(p);
  if (cam === 'orbit') camera.position.copy(p).addScaledVector(fwd, -dist);
  else {
    s.flatHalf = Math.max(20, size * 1.2);
    camera.position.copy(p).addScaledVector(fwd, -flatDistance(s));
  }
  orbit.update();
}

/** Look at the selection, or the whole track with none. */
export function focus(s: EditorState): void {
  const { doc, base, v } = s;
  if (!doc || !base) return;
  if (!s.selection.size) return frameAll(s);
  const box = new THREE.Box3();
  for (const i of s.selection) box.expandByPoint(v.fromArray(doc.points[i].p));
  const r = Math.max(...selected(s).map((i) => doc.points[i].r ?? doc.radius));
  lookAt(s, box.getCenter(new THREE.Vector3()), Math.max(r * 4, box.getSize(v).length() * 0.6));
}

export function frameAll(s: EditorState): void {
  if (!s.base) return;
  const sphere = new THREE.Box3().setFromPoints(s.base.pos).getBoundingSphere(new THREE.Sphere());
  s.centre.copy(sphere.center);
  lookAt(s, sphere.center, sphere.radius * 1.1);
}

/** Look at the stretch of track from `s0` to `s1`. */
export function focusStretch(s: EditorState, s0: number, s1: number): void {
  const { base } = s;
  if (!base) return;
  const i = Math.min(base.pos.length - 1, Math.round(((s0 + s1) / 2 / base.length) * base.pos.length));
  lookAt(s, base.pos[i], Math.max(radiusAt(base, i) * 5, (s1 - s0) * 0.7));
}

export function focusProblem(s: EditorState, p: Problem): void {
  const { base } = s;
  if (!base) return;
  const i = Math.round((p.i0 + p.i1) / 2);
  lookAt(s, base.pos[i], Math.max(radiusAt(base, i) * 5, (p.s1 - p.s0) * 0.7));
}

/** Once per frame: move the fly cam, and set the lens (and backdrop) for the camera in use. */
export function frameCamera(s: EditorState, dt: number): void {
  const { camera, orbit, host, fwd } = s;
  const cam = ev.cam.value;
  if (cam === 'fly') {
    if (!isTypingNow()) {
      sampleInput(s.controls, dt);
      const t = ev.flyTurn.value;
      flyStep(camera.position, camera.quaternion, s.controls, { speed: ev.flySpeed.value, boost: ev.flyBoost.value, turn: [t, t, t * 1.5] }, dt);
    }
    setLens(s, normalFov(), 0.5, Math.max(12000, s.extent * 6));
    host.scene.background = null;
  } else if (cam === 'orbit') {
    orbit.update();
    const d = camera.position.distanceTo(orbit.target);
    setLens(s, normalFov(), Math.max(0.1, d / 2000), Math.max(12000, d + s.extent * 3));
    host.scene.background = null;
  } else {
    const D = flatDistance(s);
    // keep the camera far back along its view direction; the lens sets the zoom
    camera.getWorldDirection(fwd);
    camera.position.copy(orbit.target).addScaledVector(fwd, -D);
    orbit.update();
    setLens(s, 2 * deg(Math.atan(s.flatHalf / D)), Math.max(1, D - s.extent * 3), D + s.extent * 3);
    // the sky dome is too close to show through a long lens: a flat backdrop instead
    host.scene.background = s.bg.set((vars.get('render.background')?.value as string) ?? '#05010f');
  }
}

function setLens(s: EditorState, fov: number, near: number, far: number): void {
  const { camera } = s;
  if (camera.fov !== fov || camera.near !== near || camera.far !== far) {
    camera.fov = fov;
    camera.near = near;
    camera.far = far;
    camera.updateProjectionMatrix();
  }
}

function isTypingNow(): boolean {
  const a = document.activeElement;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
}
