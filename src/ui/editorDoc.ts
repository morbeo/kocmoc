import * as THREE from 'three';
import { vars } from '../core/vars';
import { keyLabel } from '../input/bindings';
import { compileBase, docSections, sectionOver, sectionSpan } from '../gen/edit';
import { trackProblems } from '../gen/record';
import { parseTrackText, serializeTrackDoc, type TrackDoc } from '../gen/trackDoc';
import { helpText, panelHtml } from './editorPanel';
import type { EditorState } from './editorState';
import { ev, PATH, type EditorKeys, type Key } from './editorVars';

// --- the doc -----------------------------------------------------------------

function write(s: EditorState, text: string): void {
  vars.change([{ layer: s.layer, path: PATH, before: vars.layerValue(s.layer, PATH), after: text }], false);
}

/** Show `d`: overlay, checks, panel. */
export function show(s: EditorState, d: TrackDoc, check = true): void {
  s.doc = d;
  const base = (s.base = compileBase(d));
  if (check) s.problems = trackProblems(base);
  for (const i of s.selection) if (i >= d.points.length) s.selection.delete(i);
  s.overlay.set(d, base, check ? s.problems : [], s.selection);
  const b = new THREE.Box3().setFromPoints(base.pos);
  s.extent = Math.max(100, b.getBoundingSphere(new THREE.Sphere()).radius);
  placeGizmo(s);
  draw(s);
}

/** An edit: the new doc becomes the track (one undo step per `key` burst). */
export function commit(s: EditorState, next: TrackDoc | undefined, key = '', say?: string): boolean {
  if (!next) {
    if (say) tell(s, say);
    return false;
  }
  const text = serializeTrackDoc(next);
  s.history.push(text, key);
  write(s, text);
  show(s, next);
  return true;
}

export function restore(s: EditorState, text: string | undefined): void {
  const d = text && parseTrackText(text);
  if (!d) return;
  write(s, text);
  show(s, d);
}

/** A notice in the panel for a while. */
export function tell(s: EditorState, text: string): void {
  s.notice = text;
  draw(s);
  setTimeout(() => {
    if (s.notice === text) {
      s.notice = '';
      draw(s);
    }
  }, 2500);
}

// --- selection and gizmo ---------------------------------------------------------

export const selected = (s: EditorState) => [...s.selection].sort((a, b) => a - b);

export function placeGizmo(s: EditorState): void {
  const { doc, gizmo, gizmoHelper, pivot, v, fwd } = s;
  if (!doc || !s.selection.size || !s.active) {
    gizmo.detach();
    gizmoHelper.visible = false;
    return;
  }
  if (s.drag) return;
  v.set(0, 0, 0);
  for (const i of s.selection) v.add(fwd.fromArray(doc.points[i].p));
  pivot.position.copy(v.divideScalar(s.selection.size));
  pivot.updateMatrixWorld();
  if (gizmo.object !== pivot) gizmo.attach(pivot);
  gizmoHelper.visible = true;
}

export function select(s: EditorState, next: Set<number>): void {
  s.selection = next;
  s.overlay.select(s.selection);
  placeGizmo(s);
  draw(s);
}

// --- the panel -------------------------------------------------------------------------

const keyOf = (k: Key) => keyLabel(k.value.split(',')[0]?.trim() ?? '');

export function draw(s: EditorState): void {
  const { doc, base } = s;
  if (!s.active || !doc || !base) return;
  const sel = selected(s);
  const span = sel.length ? sectionSpan(doc, sel[0], sel[sel.length - 1]) : null;
  const over = span ? sectionOver(doc, span[0], span[1]) : -1;
  const view = {
    doc,
    length: base.length,
    selection: sel,
    problems: s.problems,
    cam: ev.cam.value,
    view: ev.view.value,
    canUndo: s.history.canUndo,
    canRedo: s.history.canRedo,
    changed: s.history.current !== s.original,
    notice: s.notice,
    step: ev.viewStep.value,
    sections: docSections(doc, base),
    shape: over >= 0 ? doc.sections![over].kind : '',
    span: span && ([span[0] + 1, span[1] + 1] as [number, number]),
  };
  const keys = Object.fromEntries(Object.entries(s.host.keys).map(([n, k]) => [n, keyOf(k)])) as Record<keyof EditorKeys, string>;
  s.panel.innerHTML = panelHtml(view, keys);
  s.help.innerHTML = helpText(view.cam);
}
