import { deletePoints, insertPoint, radiusPoints, rollPoints, smoothPoints } from '../gen/edit';
import type { TrackDoc } from '../gen/trackDoc';
import { saveTrack } from '../world/library';
import { EDIT_CAMS, VIEW_STEP_OPTIONS } from './editorPanel';
import { center, focus, frameAll, setCam, turn } from './editorCams';
import { commit, restore, select, selected, tell } from './editorDoc';
import { close } from './editorSession';
import type { EditorState } from './editorState';
import { ev, rad, setUserVar, slug } from './editorVars';

export type Action = 'close' | 'insert' | 'delete' | 'smooth' | 'focus' | 'frame' | 'undo' | 'redo' | 'revert' | 'save' | 'download' | 'record' | 'rollLeft' | 'rollRight' | 'wider' | 'narrower' | 'camera' | 'all' | 'none' | 'center' | 'step' | 'yawLeft' | 'yawRight' | 'pitchUp' | 'pitchDown' | 'viewRollLeft' | 'viewRollRight';

/** Do what a key or panel button asks. */
export function act(s: EditorState, a: Action): void {
  const { doc, panel, help } = s;
  // not while a recording from the fly cam has the screen
  if (!s.active || !doc || panel.hidden) return;
  const sel = selected(s);
  switch (a) {
    case 'close':
      return close(s);
    case 'insert': {
      if (sel.length !== 1) return tell(s, 'Select one point to insert after it');
      const n = doc.points.length;
      const seg = !doc.closed && sel[0] === n - 1 ? n - 2 : sel[0];
      const r = insertPoint(doc, seg);
      if (r && commit(s, r.doc)) select(s, new Set([r.index]));
      return;
    }
    case 'delete':
      if (!sel.length) return;
      if (commit(s, deletePoints(doc, sel), '', `A ${doc.closed ? 'loop' : 'run'} needs at least ${doc.closed ? 4 : 2} points`)) select(s, new Set());
      return;
    case 'smooth':
      if (sel.length) commit(s, smoothPoints(doc, sel), 'smooth');
      return;
    case 'rollLeft':
    case 'rollRight':
      if (sel.length) commit(s, rollPoints(doc, sel, rad(ev.rollStep.value) * (a === 'rollLeft' ? -1 : 1)), a);
      return;
    case 'wider':
    case 'narrower':
      if (sel.length) commit(s, radiusPoints(doc, sel, ev.radiusStep.value * (a === 'narrower' ? -1 : 1)), a);
      return;
    case 'focus':
      return focus(s);
    case 'frame':
      return frameAll(s);
    case 'undo':
      return restore(s, s.history.undo());
    case 'redo':
      return restore(s, s.history.redo());
    case 'revert':
      if (s.history.current !== s.original) {
        s.history.push(s.original);
        restore(s, s.original);
      }
      return;
    case 'save':
      saveTrack(doc).then(
        () => tell(s, 'Saved. It is under My tracks in the track list.'),
        () => tell(s, 'Could not save here (storage blocked?). Download the file instead.'),
      );
      return;
    case 'download':
      return download(doc);
    case 'record':
      if (ev.cam.value !== 'fly') setCam(s, 'fly');
      panel.hidden = help.hidden = true;
      s.gizmo.detach();
      s.gizmoHelper.visible = false;
      s.overlay.show(false);
      return s.host.record();
    case 'center':
      return center(s);
    case 'step': {
      const i = VIEW_STEP_OPTIONS.indexOf(ev.viewStep.value as (typeof VIEW_STEP_OPTIONS)[number]);
      const next = VIEW_STEP_OPTIONS[(i + 1) % VIEW_STEP_OPTIONS.length];
      setUserVar(ev.viewStep.path, next === '45' ? undefined : next);
      tell(s, `Turns ${next}°`);
      return;
    }
    case 'yawLeft':
    case 'yawRight':
      return turn(s, 'yaw', a === 'yawRight' ? 1 : -1);
    case 'pitchUp':
    case 'pitchDown':
      return turn(s, 'pitch', a === 'pitchUp' ? 1 : -1);
    case 'viewRollLeft':
    case 'viewRollRight':
      return turn(s, 'roll', a === 'viewRollRight' ? 1 : -1);
    case 'camera':
      return setCam(s, EDIT_CAMS[(EDIT_CAMS.indexOf(ev.cam.value) + 1) % EDIT_CAMS.length]);
    case 'all':
      return select(s, new Set(doc.points.map((_, i) => i)));
    case 'none':
      return select(s, new Set());
  }
}

/** Save the track as a file. */
function download(doc: TrackDoc): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 1)], { type: 'application/json' }));
  a.download = `${slug(doc.title ?? '') || 'track'}.kocmoc-track.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
