import * as THREE from 'three';
import { vars } from '../core/vars';
import { canvasInput } from '../input/input';
import { touchUi } from '../input/touch';
import { EditHistory } from '../gen/edit';
import { parseTrackText, type TrackDoc } from '../gen/trackDoc';
import { gameMode, trackDoc, trackText } from '../world/race';
import { bakeCurrent, loadTrackDoc } from '../world/trackFile';
import { configure, frameAll, setCam, setCamVar } from './editorCams';
import { show } from './editorDoc';
import type { EditorState } from './editorState';
import { ev, PATH, setUserVar } from './editorVars';

/** Open on `start`, or on the track flown now (a generated venue is baked into a track file first). */
export function open(s: EditorState, start?: TrackDoc): void {
  const { camera, orbit, fwd } = s;
  if (s.active) {
    if (start) {
      loadTrackDoc(start);
      begin(s);
    }
    return;
  }
  if (touchUi.value) return; // desktop only: mouse and keyboard
  if (document.pointerLockElement) document.exitPointerLock();
  if (start) loadTrackDoc(start);
  else if (trackDoc.value) {
    if (gameMode.value !== 'race') setUserVar('game.mode', 'race');
  } else loadTrackDoc(bakeCurrent());
  s.active = true;
  canvasInput.on = false;
  s.saved = { near: camera.near, far: camera.far };
  document.body.classList.add('editing');
  begin(s);
  s.gizmo.enabled = true;
  // start on the whole track, seen from above and behind where the camera was looking
  const want = ev.cam.value;
  setCamVar('orbit');
  camera.getWorldDirection(fwd);
  fwd.y = Math.min(fwd.y, -0.6);
  orbit.target.copy(s.centre);
  camera.position.copy(s.centre).addScaledVector(fwd.normalize(), -1);
  configure(s);
  frameAll(s);
  if (want !== 'orbit') setCam(s, want);
}

/** Start on the track file in use now. */
function begin(s: EditorState): void {
  const text = trackText.value.trim();
  const d = parseTrackText(text);
  if (!d) return;
  s.layer = vars.layerValue('user', PATH) !== undefined ? 'user' : 'scenario';
  s.original = text;
  s.history = new EditHistory(text);
  s.selection = new Set();
  s.panel.hidden = s.help.hidden = false;
  s.overlay.show(true);
  show(s, d);
  const sphere = new THREE.Box3().setFromPoints(s.base!.pos).getBoundingSphere(new THREE.Sphere());
  s.centre.copy(sphere.center);
}

/** Close: put the camera, input and page back, and start the ship over on the edited track. */
export function close(s: EditorState): void {
  if (!s.active) return;
  const { camera } = s;
  s.active = false;
  s.pending = null;
  s.drag = null;
  s.looking = false;
  s.orbit.enabled = false;
  s.gizmo.enabled = false;
  s.gizmo.detach();
  s.gizmoHelper.visible = false;
  s.overlay.show(false);
  s.panel.hidden = s.help.hidden = true;
  canvasInput.on = true;
  camera.near = s.saved.near;
  camera.far = s.saved.far;
  camera.up.set(0, 1, 0);
  camera.updateProjectionMatrix();
  s.host.scene.background = null;
  document.body.classList.remove('editing');
  s.host.respawn();
}
