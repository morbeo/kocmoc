import * as THREE from 'three';
import { isTyping } from '../core/dom';
import { invert } from '../input/input';
import { docSections, insertPoint, movePoints, radiusPoints, removeSection, sampleSegment, setSection, updateSection, type Vec3 } from '../gen/edit';
import { parseTrackText } from '../gen/trackDoc';
import { SECTION_KINDS, type SectionKind } from '../gen/sections';
import type { Pick } from '../world/editScene';
import type { EditCam } from './editorPanel';
import { act, type Action } from './editorActions';
import { focusProblem, focusStretch, setCam } from './editorCams';
import { commit, draw, placeGizmo, select, selected, tell } from './editorDoc';
import type { EditorState } from './editorState';
import { ev, rad, setUserVar } from './editorVars';

/** Wire the editor to the page: the gizmo, the canvas, the panel and the Ctrl/Cmd keys. Listens for the page's lifetime. */
export function attachEditorInput(s: EditorState): void {
  attachGizmo(s);
  attachCanvas(s);
  attachPanel(s);
  attachKeys(s);
}

// --- dragging points with the gizmo -------------------------------------------------

function attachGizmo(s: EditorState): void {
  const { gizmo, pivot, orbit, v } = s;
  gizmo.addEventListener('mouseDown', () => {
    s.gizmoGrabbed = true;
    const doc = s.doc;
    if (!doc) return;
    s.drag = { start: pivot.position.clone(), from: new Map(selected(s).map((i) => [i, [...doc.points[i].p] as Vec3])), base: doc, doc: null };
  });
  gizmo.addEventListener('dragging-changed', (e) => {
    orbit.enabled = s.active && !(e as unknown as { value: boolean }).value && ev.cam.value !== 'fly';
  });
  gizmo.addEventListener('objectChange', () => {
    const drag = s.drag;
    if (!drag || !s.doc) return;
    const d = v.subVectors(pivot.position, drag.start);
    const moves = new Map<number, Vec3>();
    for (const [i, p] of drag.from) moves.set(i, [p[0] + d.x, p[1] + d.y, p[2] + d.z]);
    // the latest drag preview; committed on release
    s.pending = drag.doc = movePoints(drag.base, moves) ?? null;
  });
  gizmo.addEventListener('mouseUp', () => {
    const d = s.drag?.doc;
    s.pending = null;
    s.drag = null;
    if (d) commit(s, d);
    else placeGizmo(s);
  });
}

// --- picking, looking and the wheel on the canvas ------------------------------------

/** World size of one CSS pixel at distance `d` from the camera. */
const pixel = (s: EditorState, d: number) => (2 * d * Math.tan(rad(s.camera.fov) / 2)) / Math.max(1, s.host.view().h);

function pickAt(s: EditorState, e: PointerEvent | MouseEvent): Pick | null {
  const { canvas, camera, ray, ndc, orbit } = s;
  const r = canvas.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  camera.updateMatrixWorld();
  ray.setFromCamera(ndc, camera);
  const d = ev.cam.value === 'fly' ? 300 : camera.position.distanceTo(orbit.target);
  return s.overlay.pick(ray, pixel(s, d) * 8);
}

function attachCanvas(s: EditorState): void {
  const { canvas, camera, v } = s;
  canvas.addEventListener('pointerdown', (e) => {
    if (!s.active) return;
    s.down = { x: e.clientX, y: e.clientY, button: e.button };
    if (e.button === 2 && ev.cam.value === 'fly') {
      s.looking = true;
      canvas.setPointerCapture(e.pointerId);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!s.active || !s.looking) return;
    const k = ev.look.value;
    const pitch = (invert.pointer.value ? 1 : -1) * e.movementY * k;
    camera.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(v.set(0, 1, 0), -e.movementX * k));
    camera.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(v.set(1, 0, 0), pitch)).normalize();
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!s.active) return;
    s.looking = false;
    const d = s.down;
    s.down = null;
    const grabbed = s.gizmoGrabbed;
    s.gizmoGrabbed = false;
    if (!d || d.button !== 0 || grabbed || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
    const hit = pickAt(s, e);
    const add = e.shiftKey || e.ctrlKey || e.metaKey;
    if (hit?.kind === 'point') {
      const next = new Set(add ? s.selection : []);
      if (add && next.has(hit.index)) next.delete(hit.index);
      else next.add(hit.index);
      select(s, next);
    } else if (!add) select(s, new Set());
  });
  canvas.addEventListener('dblclick', (e) => {
    const { doc, base } = s;
    if (!s.active || !doc || !base) return;
    const hit = pickAt(s, e);
    if (hit?.kind !== 'line') return;
    const [seg, t] = sampleSegment(doc, base, hit.sample);
    const r = insertPoint(doc, seg, t);
    if (r && commit(s, r.doc)) select(s, new Set([r.index]));
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (!s.active) return;
      const cam = ev.cam.value;
      if (cam === 'fly') {
        const f = ev.flySpeed;
        const next = Math.min(f.meta.hardMax ?? 20000, Math.max(f.meta.hardMin ?? 0.5, f.value * Math.exp(-e.deltaY * 0.002)));
        setUserVar(f.path, Math.round(next * 10) / 10);
        tell(s, `Fly speed ${f.value.toFixed(0)} m/s`);
      } else if (cam === 'top' || cam === 'side') {
        s.flatHalf = Math.min(s.extent * 4, Math.max(10, s.flatHalf * Math.exp(e.deltaY * 0.0015)));
      }
    },
    { passive: true },
  );
}

// --- the panel's buttons and fields --------------------------------------------------

function attachPanel(s: EditorState): void {
  const { panel } = s;
  panel.addEventListener('click', (e) => {
    const el = e.target as HTMLElement;
    const b = el.closest<HTMLElement>('button');
    if (!b) return;
    b.blur();
    const { doc, base } = s;
    if (b.dataset.cam) return setCam(s, b.dataset.cam as EditCam);
    if (b.dataset.step) {
      setUserVar(ev.viewStep.path, b.dataset.step === '45' ? undefined : b.dataset.step);
      return draw(s);
    }
    if (b.dataset.view) {
      setUserVar(ev.view.path, b.dataset.view);
      return draw(s);
    }
    if (b.dataset.problem) return focusProblem(s, s.problems[Number(b.dataset.problem)]);
    if (b.dataset.secRm && doc) return void commit(s, removeSection(doc, Number(b.dataset.secRm)));
    if (b.dataset.secGo && doc && base) {
      const sec = docSections(doc, base)[Number(b.dataset.secGo)];
      if (sec) focusStretch(s, sec.s0, sec.s1);
      return;
    }
    act(s, b.dataset.a as Action);
  });
  panel.addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement;
    const doc = s.doc;
    if (!doc) return;
    const sel = selected(s);
    const x = Number(el.value);
    if (el.dataset.f === 'title') {
      const title = el.value.trim().slice(0, 80);
      const next = { ...doc };
      if (title) next.title = title;
      else delete next.title;
      commit(s, next, 'title');
    } else if (el.dataset.f === 'roll' && Number.isFinite(x) && sel.length) {
      const next = structuredClone(doc);
      for (const i of sel) next.points[i].roll = rad(x);
      commit(s, parseTrackText(JSON.stringify(next)));
    } else if (el.dataset.f === 'radius' && Number.isFinite(x) && sel.length) commit(s, radiusPoints(doc, sel, x, true));
    else if (el.dataset.f === 'shape' && sel.length) {
      const kind = (SECTION_KINDS as readonly string[]).includes(el.value) ? (el.value as SectionKind) : null;
      commit(s, setSection(doc, sel[0], sel[sel.length - 1], kind));
    } else if (el.dataset.secKind) commit(s, updateSection(doc, Number(el.dataset.secKind), { kind: el.value as SectionKind }));
    else if (el.dataset.secRoll && Number.isFinite(x)) commit(s, updateSection(doc, Number(el.dataset.secRoll), { roll: rad(x) }));
    else if (el.dataset.secRamp && Number.isFinite(x)) commit(s, updateSection(doc, Number(el.dataset.secRamp), { ramp: x }));
  });
}

// --- keys --------------------------------------------------------------------------

/** Undo, redo, select all: Ctrl/Cmd combos, ahead of the vars undo in the debug panel. */
function attachKeys(s: EditorState): void {
  addEventListener(
    'keydown',
    (e) => {
      if (!s.active || isTyping(e) || s.panel.hidden) return;
      const mod = e.ctrlKey || e.metaKey;
      let a: Action | null = null;
      if (mod && e.code === 'KeyZ') a = e.shiftKey ? 'redo' : 'undo';
      else if (mod && e.code === 'KeyY') a = 'redo';
      else if (mod && e.code === 'KeyA') a = 'all';
      else if (e.code === 'Escape' && s.selection.size) a = 'none';
      if (!a) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      act(s, a);
    },
    { capture: true },
  );
}
