import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { vars } from '../core/vars';
import { canvasInput } from '../input/input';
import { touchUi } from '../input/touch';
import { parseTrackDoc, parseTrackText, TRACK_KIND, type TrackDoc } from '../gen/trackDoc';
import { gameMode, trackText } from '../world/race';
import { saveTrack } from '../world/library';
import { createEditor, type Editor, type EditorHost, type EditorKeys } from './editor';

vi.mock('../world/library', () => ({ saveTrack: vi.fn(() => Promise.resolve('id')) }));

// --- a fake page: listeners are recorded by target and event type, and tests call them with plain event objects
type Handler = (e: never) => void;
const fakeTarget = () => {
  const on = new Map<string, Handler[]>();
  return {
    on,
    addEventListener: (type: string, fn: Handler) => on.set(type, [...(on.get(type) ?? []), fn]),
    removeEventListener: (type: string, fn: Handler) => on.set(type, (on.get(type) ?? []).filter((f) => f !== fn)),
    fire(type: string, e: Record<string, unknown> = {}) {
      const ev = { type, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), ...e };
      for (const fn of on.get(type) ?? []) fn(ev as never);
      return ev;
    },
  };
};
const fakeElement = (tagName: string) => ({ ...fakeTarget(), tagName: tagName.toUpperCase(), id: '', hidden: false, innerHTML: '', href: '', download: '', click: vi.fn() });
type El = ReturnType<typeof fakeElement>;

const win = fakeTarget();
const classes = new Set<string>();
const created: El[] = [];
const doc = {
  ...fakeTarget(),
  pointerLockElement: null as unknown,
  activeElement: null as unknown,
  exitPointerLock: vi.fn(),
  body: { append: vi.fn(), classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) } },
  createElement: (tag: string) => {
    const el = fakeElement(tag);
    created.push(el);
    return el;
  },
};
const W = 1280;
const H = 720;
const canvas = {
  ...fakeTarget(),
  style: {} as Record<string, string>,
  clientHeight: H,
  ownerDocument: doc,
  getRootNode: () => doc,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H, right: W, bottom: H }),
  setPointerCapture: vi.fn(),
  releasePointerCapture: vi.fn(),
  hasPointerCapture: () => false,
};

const keyCodes = ['edit', 'focus', 'frame', 'insert', 'remove', 'rollLeft', 'rollRight', 'smooth', 'camera', 'record', 'wider', 'narrower', 'center', 'yawLeft', 'yawRight', 'pitchUp', 'pitchDown', 'viewRollLeft', 'viewRollRight', 'step'] as const;
const keys = Object.fromEntries(keyCodes.map((k, i) => [k, { value: `Key${String.fromCharCode(65 + i)}` }])) as unknown as EditorKeys;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, W / H, 0.5, 20000);
const host = { scene, camera, canvas: canvas as unknown as HTMLCanvasElement, keys, respawn: vi.fn(), record: vi.fn(), view: () => ({ w: W, h: H }) } satisfies EditorHost;

let editor: Editor;
let panel: El;
let help: El;
let gizmo: TransformControls;
let pivot: THREE.Object3D;
type Hook = { point(i: number): number[] | null; screen(i: number): { x: number; y: number } | null; line(i: number): { x: number; y: number } | null; samples(): number; view(): { fwd: number[]; up: number[]; target: number[] }; arrow(axis: 'x' | 'y' | 'z', px: number): { from: { x: number; y: number }; dir: { x: number; y: number } } };
let hook: Hook;

beforeAll(() => {
  vi.stubGlobal('addEventListener', win.addEventListener);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', {});
  editor = createEditor(host);
  [panel, help] = created;
  const root = scene.children.find((c) => (c as { isTransformControlsRoot?: boolean }).isTransformControlsRoot) as unknown as { controls: TransformControls };
  gizmo = root.controls;
  pivot = scene.children[scene.children.indexOf(root as unknown as THREE.Object3D) + 1];
  hook = (window as unknown as { __editor: Hook }).__editor;
});

// --- tracks
const LOOP: TrackDoc = parseTrackDoc({
  kind: TRACK_KIND,
  version: 1,
  closed: true,
  title: 'Test Loop',
  seed: 1,
  radius: 30,
  points: Array.from({ length: 8 }, (_, i) => {
    const a = (i / 8) * Math.PI * 2;
    return { p: [Math.cos(a) * 600, (i % 2) * 40, Math.sin(a) * 600] };
  }),
})!;
const RUN: TrackDoc = parseTrackDoc({
  kind: TRACK_KIND,
  version: 1,
  closed: false,
  title: 'Test Run',
  seed: 2,
  radius: 30,
  points: [0, 1, 2, 3].map((i) => ({ p: [i * 400, (i % 2) * 150, 0] })),
})!;

// --- vars are put back after each test
let snap: ReturnType<typeof vars.snapshot>;
beforeEach(() => {
  snap = vars.snapshot();
});
afterEach(() => {
  editor.close();
  vi.useRealTimers();
  vars.restore(snap, false);
  touchUi.value = false;
  doc.activeElement = null;
  doc.pointerLockElement = null;
  host.respawn.mockClear();
  host.record.mockClear();
  camera.position.set(0, 0, 0);
  camera.quaternion.identity();
  camera.up.set(0, 1, 0);
  camera.near = 0.5;
  camera.far = 20000;
  camera.fov = 70;
  camera.updateProjectionMatrix();
});

// --- helpers
const current = () => parseTrackText(trackText.value)!;
const selText = () => /<div class="ed-sel">\s*<p>(.*?)<\/p>/s.exec(panel.innerHTML)?.[1] ?? /class="ed-sel"[^>]*>[\s\S]*?<p>([\s\S]*?)<\/p>/.exec(panel.innerHTML)?.[1];
const ptr = (x: number, y: number, o: Record<string, unknown> = {}) => ({ clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: 'mouse', shiftKey: false, ctrlKey: false, metaKey: false, movementX: 0, movementY: 0, ...o });
/** A click as the browser sends it; the camera controls listen on the canvas and the document. */
function click(x: number, y: number, o: Record<string, unknown> = {}, to = { x, y }) {
  canvas.fire('pointerdown', ptr(x, y, o));
  canvas.fire('pointerup', ptr(to.x, to.y, o));
  doc.fire('pointerup', ptr(to.x, to.y, o));
}
const clickPoint = (i: number, o: Record<string, unknown> = {}) => {
  // points are sized on screen each frame, as the browser would have drawn one by now
  editor.frame(0);
  const p = hook.screen(i)!;
  click(p.x, p.y, o);
};
const key = (code: string, o: Record<string, unknown> = {}) => win.fire('keydown', { code, ctrlKey: false, metaKey: false, shiftKey: false, target: null, ...o });
/** A button in the panel, as the click handler finds it. */
const press = (dataset: Record<string, string>) => {
  const b = { dataset, blur: vi.fn() };
  panel.fire('click', { target: { closest: () => b } });
  return b;
};
const change = (dataset: Record<string, string>, value: string) => panel.fire('change', { target: { dataset, value } });
const near = (a: number[], b: number[], d = 1e-6) => a.every((x, i) => Math.abs(x - b[i]) < d);
const round = (a: ArrayLike<number>, n = 2) => Array.from(a, (x) => Number(x.toFixed(n)) + 0);

describe('open and close', () => {
  it('opens on a track file: panel, help, editing class, no game input, orbit cam, whole track framed', () => {
    editor.open(LOOP);
    expect(editor.active).toBe(true);
    expect(panel.id).toBe('edit-panel');
    expect(help.id).toBe('edit-help');
    expect(panel.hidden).toBe(false);
    expect(help.hidden).toBe(false);
    expect(classes.has('editing')).toBe(true);
    expect(canvasInput.on).toBe(false);
    expect(gizmo.enabled).toBe(true);
    expect(vars.get('edit.cam')!.value).toBe('orbit');
    expect(panel.innerHTML).toContain('Loop');
    expect(panel.innerHTML).toContain('8 points');
    expect(panel.innerHTML).toContain('value="Test Loop"');
    expect(help.innerHTML).not.toBe('');
    expect(current().points).toHaveLength(8);
    expect(editor.ghost).toBe(true);
    // the orbit target is the track's middle, and every point is on screen
    const t = hook.view().target;
    expect(Math.hypot(t[0], t[2])).toBeLessThan(50);
    for (let i = 0; i < 8; i++) {
      const s = hook.screen(i)!;
      expect(s.x).toBeGreaterThan(0);
      expect(s.x).toBeLessThan(W);
      expect(s.y).toBeGreaterThan(0);
      expect(s.y).toBeLessThan(H);
    }
    // framed along the way the camera was looking (here level, as the game camera starts)
    expect(Math.abs(hook.view().fwd[1])).toBeLessThan(1e-6);
  });

  it('closes: everything put back and the ship respawned', () => {
    camera.near = 0.3;
    camera.far = 5000;
    editor.open(LOOP);
    editor.frame(1 / 60);
    editor.close();
    expect(editor.active).toBe(false);
    expect(editor.ghost).toBe(false);
    expect(panel.hidden).toBe(true);
    expect(help.hidden).toBe(true);
    expect(classes.has('editing')).toBe(false);
    expect(canvasInput.on).toBe(true);
    expect(gizmo.enabled).toBe(false);
    expect([camera.near, camera.far]).toEqual([0.3, 5000]);
    expect(scene.background).toBeNull();
    expect(host.respawn).toHaveBeenCalledOnce();
    editor.close();
    expect(host.respawn).toHaveBeenCalledOnce();
  });

  it('toggles', () => {
    vars.change([{ layer: 'scenario', path: 'gen.race.track', before: undefined, after: JSON.stringify(RUN) }], false);
    editor.toggle();
    expect(editor.active).toBe(true);
    expect(current().title).toBe('Test Run');
    editor.toggle();
    expect(editor.active).toBe(false);
  });

  it('is desktop only', () => {
    touchUi.value = true;
    editor.open(LOOP);
    expect(editor.active).toBe(false);
    expect(panel.hidden).toBe(true);
  });

  it('leaves pointer lock', () => {
    doc.pointerLockElement = canvas;
    editor.open(LOOP);
    expect(doc.exitPointerLock).toHaveBeenCalled();
  });

  it('opening another track while open starts over on it', () => {
    editor.open(LOOP);
    clickPoint(2);
    editor.act('delete');
    editor.open(RUN);
    expect(current().title).toBe('Test Run');
    expect(panel.innerHTML).toContain('4 points');
    expect(panel.innerHTML).toContain('data-a="undo" disabled');
    // open with nothing while open does nothing
    editor.open();
    expect(current().title).toBe('Test Run');
  });

  it('with a track file on in another mode, switches to race', () => {
    vars.change([{ layer: 'scenario', path: 'gen.race.track', before: undefined, after: JSON.stringify(LOOP) }], false);
    vars.set('game.mode', 'free');
    editor.open();
    expect(gameMode.value).toBe('race');
    expect(editor.active).toBe(true);
  });

  it('with no track file, bakes the generated track and edits that', () => {
    vars.unset('gen.race.track');
    vars.unset('gen.race.track', 'scenario');
    expect(trackText.value).toBe('');
    editor.open();
    expect(editor.active).toBe(true);
    expect(current().points.length).toBeGreaterThan(3);
  });

  it('keeps the camera asked for', () => {
    vars.set('edit.cam', 'top');
    editor.open(LOOP);
    expect(vars.get('edit.cam')!.value).toBe('top');
    expect(hook.view().fwd[1]).toBeLessThan(-0.99);
  });

  it('a user track file stays in the user layer', () => {
    vars.change([{ layer: 'user', path: 'gen.race.track', before: undefined, after: JSON.stringify(LOOP) }], false);
    editor.open();
    editor.act('all');
    editor.act('wider');
    expect(parseTrackText(vars.layerValue('user', 'gen.race.track') as string)!.points[0].r).toBe(35);
  });
});

describe('selecting', () => {
  beforeEach(() => editor.open(LOOP));

  it('a click selects a point, shift or ctrl/cmd adds and takes away, a click on nothing clears', () => {
    expect(selText()).toContain('No point selected');
    clickPoint(3);
    expect(selText()).toBe('Point 4 of 8');
    clickPoint(5, { shiftKey: true });
    expect(selText()).toBe('2 points');
    clickPoint(6, { ctrlKey: true });
    expect(selText()).toBe('3 points');
    clickPoint(6, { metaKey: true });
    expect(selText()).toBe('2 points');
    // a modifier click on nothing keeps the selection
    click(5, 5, { shiftKey: true });
    expect(selText()).toBe('2 points');
    click(5, 5);
    expect(selText()).toContain('No point selected');
  });

  it('a plain click on another point replaces the selection', () => {
    clickPoint(1);
    clickPoint(4);
    expect(selText()).toBe('Point 5 of 8');
  });

  it('a drag, or another button, is not a click', () => {
    const p = hook.screen(2)!;
    click(p.x, p.y, {}, { x: p.x + 6, y: p.y });
    expect(selText()).toContain('No point selected');
    click(p.x, p.y, { button: 1 });
    expect(selText()).toContain('No point selected');
    click(p.x, p.y, {}, { x: p.x + 3, y: p.y + 3 });
    expect(selText()).toBe('Point 3 of 8');
  });

  it('keys: Ctrl/Cmd+A selects all, Escape clears', () => {
    const a = key('KeyA', { ctrlKey: true });
    expect(a.preventDefault).toHaveBeenCalled();
    expect(a.stopImmediatePropagation).toHaveBeenCalled();
    expect(selText()).toBe('8 points');
    key('Escape');
    expect(selText()).toContain('No point selected');
    // Escape with nothing selected is left to the game
    expect(key('Escape').preventDefault).not.toHaveBeenCalled();
    key('KeyA', { metaKey: true });
    expect(selText()).toBe('8 points');
  });

  it('keys are left alone while typing, closed, or without a modifier', () => {
    expect(key('KeyA', { ctrlKey: true, target: { tagName: 'INPUT', type: 'text' } }).preventDefault).not.toHaveBeenCalled();
    expect(key('KeyA').preventDefault).not.toHaveBeenCalled();
    expect(key('KeyQ', { ctrlKey: true }).preventDefault).not.toHaveBeenCalled();
    editor.close();
    expect(key('KeyA', { ctrlKey: true }).preventDefault).not.toHaveBeenCalled();
  });

  it('the gizmo sits on the selection’s middle', () => {
    expect(gizmo.object).toBeUndefined();
    clickPoint(0);
    expect(gizmo.object).toBe(pivot);
    expect(round(pivot.position.toArray())).toEqual(round(LOOP.points[0].p));
    clickPoint(4, { shiftKey: true });
    expect(round(pivot.position.toArray())).toEqual(round([(600 - 600) / 2, 0, 0]));
    editor.act('none');
    expect(gizmo.object).toBeUndefined();
  });

  it('selections past the end are dropped when points go', () => {
    editor.act('all');
    editor.act('undo');
    clickPoint(7);
    clickPoint(6, { shiftKey: true });
    editor.act('delete');
    expect(current().points).toHaveLength(6);
    editor.act('undo');
    expect(current().points).toHaveLength(8);
    expect(selText()).toContain('No point selected');
  });
});

describe('editing', () => {
  beforeEach(() => editor.open(LOOP));

  it('insert needs exactly one point, and selects the new one', () => {
    vi.useFakeTimers();
    editor.act('insert');
    expect(panel.innerHTML).toContain('Select one point to insert after it');
    vi.advanceTimersByTime(2600);
    expect(panel.innerHTML).not.toContain('Select one point to insert after it');
    clickPoint(2);
    editor.act('insert');
    expect(current().points).toHaveLength(9);
    expect(selText()).toBe('Point 4 of 9');
    const p = current().points[3].p;
    expect(near(p, [(LOOP.points[2].p[0] + LOOP.points[3].p[0]) / 2, p[1], p[2]], 200)).toBe(true);
  });

  it('insert after the last point of a run goes before it', () => {
    editor.close();
    editor.open(RUN);
    clickPoint(3);
    expect(selText()).toBe('Point 4 of 4');
    editor.act('insert');
    const pts = current().points;
    expect(pts).toHaveLength(5);
    expect(selText()).toBe('Point 4 of 5');
    expect(pts[4].p).toEqual(RUN.points[3].p);
    expect(pts[3].p[0]).toBeGreaterThan(800);
    expect(pts[3].p[0]).toBeLessThan(1200);
  });

  it('delete removes the selection, but a loop keeps 4 points and a run 2', () => {
    editor.act('delete');
    expect(current().points).toHaveLength(8);
    clickPoint(1);
    clickPoint(2, { shiftKey: true });
    editor.act('delete');
    expect(current().points).toHaveLength(6);
    expect(selText()).toContain('No point selected');
    editor.act('all');
    editor.act('delete');
    expect(current().points).toHaveLength(6);
    expect(panel.innerHTML).toContain('A loop needs at least 4 points');
    expect(selText()).toBe('6 points');
    editor.open(RUN);
    editor.act('all');
    editor.act('delete');
    expect(panel.innerHTML).toContain('A run needs at least 2 points');
  });

  it('roll and radius steps, smooth', () => {
    clickPoint(1);
    editor.act('rollRight');
    expect(current().points[1].roll).toBeCloseTo((5 * Math.PI) / 180);
    editor.act('rollLeft');
    editor.act('rollLeft');
    expect(current().points[1].roll).toBeCloseTo((-5 * Math.PI) / 180);
    vars.set('edit.rollStep', 10);
    editor.act('rollRight');
    expect(current().points[1].roll).toBeCloseTo((5 * Math.PI) / 180);
    editor.act('wider');
    expect(current().points[1].r).toBe(35);
    vars.set('edit.radiusStep', 2);
    editor.act('narrower');
    expect(current().points[1].r).toBe(33);
    const before = current().points[1].p;
    editor.act('smooth');
    expect(current().points[1].p).not.toEqual(before);
  });

  it('point edits do nothing with nothing selected', () => {
    const text = trackText.value;
    for (const a of ['smooth', 'rollLeft', 'rollRight', 'wider', 'narrower', 'delete'] as const) editor.act(a);
    expect(trackText.value).toBe(text);
    expect(panel.innerHTML).toContain('data-a="undo" disabled');
  });

  it('undo, redo, revert; repeated steps of one kind are one undo', () => {
    clickPoint(1);
    editor.act('wider');
    editor.act('wider');
    editor.act('rollRight');
    expect(current().points[1].r).toBe(40);
    expect(panel.innerHTML).not.toContain('data-a="undo" disabled');
    editor.act('undo');
    expect(current().points[1].roll ?? 0).toBe(0);
    expect(current().points[1].r).toBe(40);
    editor.act('undo');
    expect(current().points[1].r).toBeUndefined();
    expect(panel.innerHTML).toContain('data-a="undo" disabled');
    editor.act('undo');
    editor.act('redo');
    expect(current().points[1].r).toBe(40);
    editor.act('revert');
    expect(current().points[1].r).toBeUndefined();
    expect(panel.innerHTML).toContain('data-a="revert" disabled');
    // the revert is itself undoable
    editor.act('undo');
    expect(current().points[1].r).toBe(40);
    // nothing to revert: no step
    editor.act('revert');
    editor.act('revert');
    editor.act('undo');
    expect(current().points[1].r).toBe(40);
  });

  it('undo and redo keys', () => {
    clickPoint(1);
    editor.act('wider');
    key('KeyZ', { ctrlKey: true });
    expect(current().points[1].r).toBeUndefined();
    key('KeyZ', { ctrlKey: true, shiftKey: true });
    expect(current().points[1].r).toBe(35);
    key('KeyZ', { metaKey: true });
    key('KeyY', { ctrlKey: true });
    expect(current().points[1].r).toBe(35);
  });

  it('the panel’s fields: title, roll, radius', () => {
    change({ f: 'title' }, '  New name  ');
    expect(current().title).toBe('New name');
    change({ f: 'title' }, 'x'.repeat(100));
    expect(current().title).toHaveLength(80);
    change({ f: 'title' }, '   ');
    expect(current().title).toBeUndefined();
    // title edits are one undo step
    editor.act('undo');
    expect(current().title).toBe('Test Loop');
    // roll and radius want a selection and a number
    change({ f: 'roll' }, '30');
    expect(current().points[0].roll ?? 0).toBe(0);
    clickPoint(0);
    clickPoint(1, { shiftKey: true });
    change({ f: 'roll' }, 'abc');
    expect(current().points[0].roll ?? 0).toBe(0);
    change({ f: 'roll' }, '30');
    expect(current().points[0].roll).toBeCloseTo(Math.PI / 6);
    expect(current().points[1].roll).toBeCloseTo(Math.PI / 6);
    change({ f: 'radius' }, '50');
    expect([current().points[0].r, current().points[1].r]).toEqual([50, 50]);
    change({ f: 'nope' }, '50');
  });

  it('the panel’s fields: tube shape over the selection, and each section’s kind, roll and ramp', () => {
    clickPoint(1);
    clickPoint(3, { shiftKey: true });
    change({ f: 'shape' }, 'hex');
    expect(current().sections).toHaveLength(1);
    expect(current().sections![0].kind).toBe('hex');
    expect(panel.innerHTML).toContain('ed-sec');
    change({ secKind: '0' }, 'square');
    expect(current().sections![0].kind).toBe('square');
    change({ secRoll: '0' }, '90');
    expect(current().sections![0].roll).toBeCloseTo(Math.PI / 2);
    change({ secRamp: '0' }, '12');
    expect(current().sections![0].ramp).toBe(12);
    change({ secRamp: '0' }, 'x');
    expect(current().sections![0].ramp).toBe(12);
    // not a shape: back to the round tube
    change({ f: 'shape' }, '');
    expect(current().sections ?? []).toHaveLength(0);
    change({ f: 'shape' }, 'hex');
    press({ secRm: '0' });
    expect(current().sections ?? []).toHaveLength(0);
  });

  it('the panel’s buttons run actions, and lose focus', () => {
    clickPoint(1);
    const b = press({ a: 'wider' });
    expect(b.blur).toHaveBeenCalled();
    expect(current().points[1].r).toBe(35);
    // a click off any button
    panel.fire('click', { target: { closest: () => null } });
    press({ a: 'close' });
    expect(editor.active).toBe(false);
  });

  it('edits wait while a recording from the fly cam has the screen, and do nothing closed', () => {
    clickPoint(1);
    editor.act('record');
    editor.act('wider');
    expect(current().points[1].r).toBeUndefined();
    editor.resume();
    editor.act('wider');
    expect(current().points[1].r).toBe(35);
    editor.close();
    editor.act('wider');
    expect(current().points[1].r).toBe(35);
  });

  it('a double click on the line inserts a point there', () => {
    const n = hook.samples();
    const s = hook.line(Math.round(n * 0.31))!;
    canvas.fire('dblclick', ptr(s.x, s.y));
    expect(current().points).toHaveLength(9);
    expect(selText()).toBe('Point 4 of 9');
    // anywhere else: nothing
    canvas.fire('dblclick', ptr(2, 2));
    expect(current().points).toHaveLength(9);
  });

  it('dragging the gizmo moves the selection: previewed each frame, committed on release', () => {
    clickPoint(0);
    clickPoint(2, { shiftKey: true });
    const before = current();
    const text = trackText.value;
    gizmo.dispatchEvent({ type: 'mouseDown' } as never);
    gizmo.dispatchEvent({ type: 'dragging-changed', value: true } as never);
    pivot.position.x += 100;
    pivot.position.y -= 20;
    gizmo.dispatchEvent({ type: 'objectChange' } as never);
    expect(trackText.value).toBe(text);
    editor.frame(1 / 60);
    expect(hook.point(0)).toEqual([before.points[0].p[0] + 100, before.points[0].p[1] - 20, before.points[0].p[2]]);
    expect(current().points[0].p).toEqual(before.points[0].p);
    gizmo.dispatchEvent({ type: 'mouseUp' } as never);
    gizmo.dispatchEvent({ type: 'dragging-changed', value: false } as never);
    expect(current().points[0].p).toEqual([before.points[0].p[0] + 100, before.points[0].p[1] - 20, before.points[0].p[2]]);
    expect(current().points[2].p).toEqual([before.points[2].p[0] + 100, before.points[2].p[1] - 20, before.points[2].p[2]]);
    expect(current().points[1].p).toEqual(before.points[1].p);
    // the release of the drag is not a click
    const p = hook.screen(5)!;
    gizmo.dispatchEvent({ type: 'mouseDown' } as never);
    click(p.x, p.y);
    gizmo.dispatchEvent({ type: 'mouseUp' } as never);
    expect(selText()).toBe('2 points');
    editor.act('undo');
    expect(current().points[0].p).toEqual(before.points[0].p);
  });

  it('a grab let go without moving changes nothing', () => {
    clickPoint(0);
    const text = trackText.value;
    gizmo.dispatchEvent({ type: 'mouseDown' } as never);
    gizmo.dispatchEvent({ type: 'mouseUp' } as never);
    expect(trackText.value).toBe(text);
    expect(panel.innerHTML).toContain('data-a="undo" disabled');
  });

  it('save: to My tracks, or a notice when storage fails', async () => {
    editor.act('save');
    expect(saveTrack).toHaveBeenCalledWith(expect.objectContaining({ title: 'Test Loop' }));
    await Promise.resolve();
    await Promise.resolve();
    expect(panel.innerHTML).toContain('Saved. It is under My tracks in the track list.');
    vi.mocked(saveTrack).mockRejectedValueOnce(new Error('no'));
    editor.act('save');
    await Promise.resolve();
    await Promise.resolve();
    expect(panel.innerHTML).toContain('Could not save here (storage blocked?). Download the file instead.');
  });

  it('download: a file named after the title', () => {
    vi.useFakeTimers();
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    created.length = 2;
    change({ f: 'title' }, 'Über Loop #2!');
    editor.act('download');
    const a = created[2];
    expect(a.tagName).toBe('A');
    expect(a.download).toBe('ber-loop-2.kocmoc-track.json');
    expect(a.href).toBe('blob:x');
    expect(a.click).toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(revoke).toHaveBeenCalledWith('blob:x');
    change({ f: 'title' }, '');
    editor.act('download');
    expect(created[3].download).toBe('track.kocmoc-track.json');
    url.mockRestore();
    revoke.mockRestore();
  });
});

describe('cameras', () => {
  beforeEach(() => editor.open(LOOP));
  const cam = () => vars.get('edit.cam')!.value;

  it('V cycles orbit, fly, top, side; the buttons pick one', () => {
    const seen = [cam()];
    for (let i = 0; i < 4; i++) {
      editor.keys.camera();
      seen.push(cam());
    }
    expect(seen).toEqual(['orbit', 'fly', 'top', 'side', 'orbit']);
    press({ cam: 'top' });
    expect(cam()).toBe('top');
    // orbit is the default: no user value
    press({ cam: 'orbit' });
    expect(vars.layerValue('user', 'edit.cam')).toBeUndefined();
  });

  it('top looks straight down on the same point; side looks level; back to orbit at the same distance', () => {
    const target = hook.view().target;
    const dist = camera.position.distanceTo(new THREE.Vector3(...target));
    press({ cam: 'top' });
    expect(hook.view().fwd[1]).toBeLessThan(-0.999);
    expect(near(hook.view().target, target, 1e-6)).toBe(true);
    editor.frame(1 / 60);
    expect(camera.fov).toBeLessThan(10);
    expect(scene.background).toBeInstanceOf(THREE.Color);
    press({ cam: 'side' });
    expect(Math.abs(hook.view().fwd[1])).toBeLessThan(1e-6);
    editor.frame(1 / 60);
    expect(camera.fov).toBeLessThan(10);
    press({ cam: 'orbit' });
    editor.frame(1 / 60);
    expect(camera.fov).toBe(70);
    expect(scene.background).toBeNull();
    expect(camera.position.distanceTo(new THREE.Vector3(...target))).toBeCloseTo(dist, -1);
  });

  it('frame: lenses per camera', () => {
    // cam.fov is the game's (not registered here): 70 without it
    editor.frame(1 / 60);
    expect(camera.fov).toBe(70);
    const d = camera.position.distanceTo(new THREE.Vector3(...hook.view().target));
    expect(camera.near).toBeCloseTo(Math.max(0.1, d / 2000));
    press({ cam: 'fly' });
    editor.frame(1 / 60);
    expect([camera.fov, camera.near, camera.far]).toEqual([70, 0.5, 12000]);
    expect(scene.background).toBeNull();
    press({ cam: 'top' });
    editor.frame(1 / 60);
    // render.background is the game's (not registered here)
    expect((scene.background as THREE.Color).getHexString()).toBe('05010f');
    expect(camera.far - camera.near).toBeGreaterThan(1000);
  });

  it('fly cam: from where the orbit cam was, and back to an orbit in front of it', () => {
    const pos = camera.position.clone();
    press({ cam: 'fly' });
    expect(camera.position.distanceTo(pos)).toBeLessThan(1e-9);
    const fwd = camera.getWorldDirection(new THREE.Vector3());
    press({ cam: 'orbit' });
    const t = new THREE.Vector3(...hook.view().target);
    expect(t.distanceTo(pos.clone().addScaledVector(fwd, Math.max(80, Math.min(1000, 300))))).toBeLessThan(1e-6);
  });

  it('fly cam: the right button looks around, inverted as set; not in other cams', () => {
    press({ cam: 'fly' });
    const q = camera.quaternion.clone();
    canvas.fire('pointerdown', ptr(100, 100, { button: 2 }));
    expect(canvas.setPointerCapture).toHaveBeenCalled();
    canvas.fire('pointermove', ptr(110, 100, { movementX: 100, movementY: 0 }));
    const yawed = camera.getWorldDirection(new THREE.Vector3());
    expect(camera.quaternion.angleTo(q)).toBeCloseTo(0.3);
    canvas.fire('pointermove', ptr(110, 100, { movementY: 50 }));
    const up = camera.getWorldDirection(new THREE.Vector3()).y - yawed.y;
    vars.set('input.invert.pointerY', true);
    canvas.fire('pointermove', ptr(110, 100, { movementY: 50 }));
    expect(camera.getWorldDirection(new THREE.Vector3()).y - yawed.y).toBeCloseTo(0, 6);
    expect(up).toBeLessThan(0);
    canvas.fire('pointerup', ptr(110, 100, { button: 2 }));
    const q2 = camera.quaternion.clone();
    canvas.fire('pointermove', ptr(110, 100, { movementX: 100 }));
    expect(camera.quaternion.equals(q2)).toBe(true);
  });

  it('the wheel sets fly speed in the fly cam and zooms the flat cams', () => {
    vi.useFakeTimers();
    press({ cam: 'fly' });
    canvas.fire('wheel', { deltaY: -100 });
    expect(vars.get('edit.fly.speed')!.value).toBeCloseTo(Math.round(150 * Math.exp(0.2) * 10) / 10);
    expect(panel.innerHTML).toContain('Fly speed 183 m/s');
    for (let i = 0; i < 100; i++) canvas.fire('wheel', { deltaY: -1000 });
    expect(vars.get('edit.fly.speed')!.value).toBe(20000);
    press({ cam: 'top' });
    editor.frame(1 / 60);
    const fov = camera.fov;
    canvas.fire('wheel', { deltaY: 100 });
    editor.frame(1 / 60);
    expect(camera.fov).toBeGreaterThan(fov);
    press({ cam: 'orbit' });
    const speed = vars.get('edit.fly.speed')!.value;
    canvas.fire('wheel', { deltaY: 100 });
    expect(vars.get('edit.fly.speed')!.value).toBe(speed);
  });

  it('focus: on the selection, or the whole track with none; frame: the whole track', () => {
    editor.keys.focus();
    const whole = hook.view().target;
    clickPoint(2);
    editor.keys.focus();
    expect(near(hook.view().target, LOOP.points[2].p, 1e-6)).toBe(true);
    const close = camera.position.distanceTo(new THREE.Vector3(...LOOP.points[2].p));
    expect(close).toBeCloseTo(Math.max(20, (30 * 4) / Math.tan(Math.PI * 35 / 180)), 3);
    editor.keys.frame();
    expect(near(hook.view().target, whole, 1e-6)).toBe(true);
    // in the fly cam, focus moves the camera back from the point
    press({ cam: 'fly' });
    editor.keys.focus();
    const fwd = camera.getWorldDirection(new THREE.Vector3());
    const to = new THREE.Vector3(...LOOP.points[2].p).sub(camera.position);
    expect(to.normalize().dot(fwd)).toBeCloseTo(1, 6);
    // flat cams: the view's height fits the selection
    press({ cam: 'top' });
    editor.keys.focus();
    editor.frame(1 / 60);
    expect(near(hook.view().target, LOOP.points[2].p, 1e-6)).toBe(true);
  });

  it('center: the selection or the track to the middle without zooming; fly cam turns to face it', () => {
    clickPoint(2);
    const d = camera.position.distanceTo(new THREE.Vector3(...hook.view().target));
    editor.keys.center();
    expect(near(hook.view().target, LOOP.points[2].p, 1e-6)).toBe(true);
    expect(camera.position.distanceTo(new THREE.Vector3(...LOOP.points[2].p))).toBeCloseTo(d, 3);
    press({ cam: 'fly' });
    editor.act('none');
    editor.keys.center();
    const fwd = camera.getWorldDirection(new THREE.Vector3());
    // the middle of the loop's box
    expect(new THREE.Vector3(0, 20, 0).sub(camera.position).normalize().dot(fwd)).toBeGreaterThan(0.99);
  });

  it('view turns: yaw, pitch and roll by the step, about the orbit point; step cycles', () => {
    const t = hook.view().target;
    const f0 = new THREE.Vector3(...hook.view().fwd);
    editor.keys.yawRight();
    const f1 = new THREE.Vector3(...hook.view().fwd);
    expect(f0.angleTo(f1)).toBeGreaterThan(0.1);
    expect(near(hook.view().target, t, 1e-6)).toBe(true);
    editor.keys.yawLeft();
    expect(new THREE.Vector3(...hook.view().fwd).angleTo(f0)).toBeLessThan(1e-6);
    editor.keys.pitchUp();
    editor.keys.pitchDown();
    expect(new THREE.Vector3(...hook.view().fwd).angleTo(f0)).toBeLessThan(1e-6);
    const up0 = new THREE.Vector3(...hook.view().up);
    editor.keys.viewRollRight();
    expect(new THREE.Vector3(...hook.view().up).angleTo(up0)).toBeCloseTo(Math.PI / 4);
    editor.keys.viewRollLeft();
    expect(new THREE.Vector3(...hook.view().up).angleTo(up0)).toBeLessThan(1e-6);
    vi.useFakeTimers();
    const steps = [vars.get('edit.viewStep')!.value];
    for (let i = 0; i < 6; i++) {
      editor.keys.step();
      steps.push(vars.get('edit.viewStep')!.value);
    }
    expect(steps[0]).toBe('45');
    expect(steps.at(-1)).toBe(steps[0]);
    expect(new Set(steps).size).toBeGreaterThan(2);
    expect(panel.innerHTML).toContain(`Turns ${steps.at(-1)}°`);
    expect(vars.layerValue('user', 'edit.viewStep')).toBeUndefined();
    press({ step: String(steps[1]) });
    expect(vars.get('edit.viewStep')!.value).toBe(steps[1]);
    press({ step: '45' });
    expect(vars.layerValue('user', 'edit.viewStep')).toBeUndefined();
  });

  it('view turns in the fly cam turn in place', () => {
    press({ cam: 'fly' });
    const pos = camera.position.clone();
    const f0 = camera.getWorldDirection(new THREE.Vector3());
    editor.keys.yawLeft();
    expect(camera.position.distanceTo(pos)).toBeLessThan(1e-9);
    expect(camera.getWorldDirection(new THREE.Vector3()).angleTo(f0)).toBeCloseTo(Math.PI / 4);
  });

  it('ghost and solid views', () => {
    press({ view: 'solid' });
    expect(editor.ghost).toBe(false);
    expect(panel.innerHTML).toContain('<button data-view="solid" class="on">');
    press({ view: 'ghost' });
    expect(editor.ghost).toBe(true);
  });

  it('section and problem buttons look at that stretch', () => {
    clickPoint(1);
    clickPoint(3, { shiftKey: true });
    change({ f: 'shape' }, 'hex');
    editor.keys.frame();
    const whole = hook.view().target;
    press({ secGo: '0' });
    const t = new THREE.Vector3(...hook.view().target);
    expect(t.distanceTo(new THREE.Vector3(...whole))).toBeGreaterThan(100);
    expect(t.distanceTo(new THREE.Vector3(...LOOP.points[2].p))).toBeLessThan(300);
    press({ secGo: '5' });
    expect(new THREE.Vector3(...hook.view().target).distanceTo(t)).toBe(0);
  });

  it('a failing track lists its problems, and a problem button looks at it', () => {
    // a hairpin too tight for the tube
    const bad = parseTrackDoc({ ...LOOP, radius: 30, points: [{ p: [0, 0, 0] }, { p: [800, 0, 0] }, { p: [810, 0, 40] }, { p: [0, 0, 60] }, { p: [-400, 0, 600] }] })!;
    editor.open(bad);
    expect(panel.innerHTML).toContain('data-problem="0"');
    const before = hook.view().target;
    press({ problem: '0' });
    expect(near(hook.view().target, before, 1)).toBe(false);
  });
});

describe('recording from the fly cam', () => {
  beforeEach(() => editor.open(LOOP));

  it('record: fly cam, editor hidden, the host records; resume brings it back', () => {
    clickPoint(1);
    editor.act('record');
    expect(vars.get('edit.cam')!.value).toBe('fly');
    expect(panel.hidden).toBe(true);
    expect(help.hidden).toBe(true);
    expect(gizmo.object).toBeUndefined();
    expect(host.record).toHaveBeenCalledOnce();
    expect(editor.pose().pos).toBe(camera.position);
    expect(editor.pose().quat).toBe(camera.quaternion);
    editor.resume();
    expect(panel.hidden).toBe(false);
    expect(gizmo.object).toBe(pivot);
    editor.close();
    panel.hidden = true;
    editor.resume();
    expect(panel.hidden).toBe(true);
  });

  it('fly cam frames steer the camera unless a text field has focus', () => {
    press({ cam: 'fly' });
    const before = camera.position.clone();
    editor.frame(0.5);
    // no input held: the cam stays (sampleInput reads the game's input state)
    expect(camera.position.distanceTo(before)).toBeLessThan(1e-6);
    doc.activeElement = { tagName: 'INPUT' };
    editor.frame(0.5);
    expect(camera.position.distanceTo(before)).toBeLessThan(1e-6);
  });

  it('frame does nothing closed', () => {
    editor.close();
    camera.fov = 33;
    editor.frame(1 / 60);
    expect(camera.fov).toBe(33);
  });
});

describe('gaps', () => {
  /** Where a world point lands on the canvas, as the dev hook puts it. */
  const onScreen = (p: THREE.Vector3) => {
    const v = p.clone().project(camera);
    return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H };
  };

  it('fly cam: clicks pick points, and a double click takes the line within 8 px of where it is 300 m away', () => {
    editor.open(LOOP);
    press({ cam: 'fly' });
    const n = hook.samples();
    // 300 m above the stretch after point 0, looking straight down
    const base = new THREE.Vector3(...current().points[0].p).lerp(new THREE.Vector3(...current().points[1].p), 0.25);
    camera.position.copy(base).add(new THREE.Vector3(0, 300, 0));
    camera.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    editor.frame(0);
    // the renderer would have updated the camera's matrices by now
    camera.updateMatrixWorld();
    clickPoint(0);
    expect(selText()).toBe('Point 1 of 8');
    // the line's sample nearest the middle of the view, and the way across it on screen
    let best = 0;
    let bestD = Infinity;
    for (let k = 0; k < n; k++) {
      const q = hook.line(k)!;
      const d = Math.hypot(q.x - W / 2, q.y - H / 2);
      if (d < bestD) [best, bestD] = [k, d];
    }
    const c = hook.line(best)!;
    const e = hook.line(best + 1)!;
    const len = Math.hypot(e.x - c.x, e.y - c.y);
    const across = { x: -(e.y - c.y) / len, y: (e.x - c.x) / len };
    // the line here is ~300 m away (it climbs a little between points)
    canvas.fire('dblclick', ptr(c.x + across.x * 14, c.y + across.y * 14));
    expect(current().points).toHaveLength(8);
    canvas.fire('dblclick', ptr(c.x + across.x * 5, c.y + across.y * 5));
    expect(current().points).toHaveLength(9);
    expect(selText()).toBe('Point 2 of 9');
  });

  it('dev hook: arrow() gives a spot along each gizmo arrow, and its direction on screen', () => {
    editor.open(LOOP);
    clickPoint(2);
    const p = new THREE.Vector3(...current().points[2].p);
    const c = onScreen(p);
    for (const axis of ['x', 'y', 'z'] as const) {
      const a = hook.arrow(axis, 40);
      expect(Math.hypot(a.dir.x, a.dir.y)).toBeCloseTo(1, 6);
      expect(a.from.x).toBeCloseTo(c.x + a.dir.x * 40, 3);
      expect(a.from.y).toBeCloseTo(c.y + a.dir.y * 40, 3);
      const step = new THREE.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
      const e = onScreen(p.clone().add(step));
      const l = Math.hypot(e.x - c.x, e.y - c.y);
      expect((e.x - c.x) / l).toBeCloseTo(a.dir.x, 3);
      expect((e.y - c.y) / l).toBeCloseTo(a.dir.y, 3);
    }
  });

  it('the gizmo moving without a grab, and a double click while closed, change nothing', () => {
    editor.open(LOOP);
    clickPoint(0);
    const text = trackText.value;
    pivot.position.x += 100;
    gizmo.dispatchEvent({ type: 'objectChange' } as never);
    editor.frame(1 / 60);
    expect(hook.point(0)).toEqual(current().points[0].p);
    expect(trackText.value).toBe(text);
    const s = hook.line(Math.round(hook.samples() * 0.31))!;
    editor.close();
    canvas.fire('dblclick', ptr(s.x, s.y));
    expect(trackText.value).toBe(text);
  });

  // The flat cams set a long lens; close puts near and far back but not the field of view (the game
  // camera rig sets it again each frame). Marked as failing until close restores it.
  it.fails('closing puts the field of view back', () => {
    camera.fov = 50;
    camera.updateProjectionMatrix();
    editor.open(LOOP);
    press({ cam: 'top' });
    editor.frame(1 / 60);
    expect(camera.fov).toBeLessThan(10);
    editor.close();
    expect(camera.fov).toBe(50);
  });

  it('before the first open, events and calls do nothing', () => {
    const scene2 = new THREE.Scene();
    const canvas2 = { ...canvas, ...fakeTarget() };
    const cam2 = new THREE.PerspectiveCamera(70, W / H, 0.5, 20000);
    const host2 = { ...host, scene: scene2, camera: cam2, canvas: canvas2 as unknown as HTMLCanvasElement, respawn: vi.fn(), record: vi.fn() } satisfies EditorHost;
    const keep = (window as unknown as { __editor: Hook }).__editor;
    const at = created.length;
    const ed = createEditor(host2);
    (window as unknown as { __editor: Hook }).__editor = keep;
    const [panel2] = created.slice(at);
    const root = scene2.children.find((c) => (c as { isTransformControlsRoot?: boolean }).isTransformControlsRoot) as unknown as { controls: TransformControls };
    const text = trackText.value;
    root.controls.dispatchEvent({ type: 'mouseDown' } as never);
    root.controls.dispatchEvent({ type: 'objectChange' } as never);
    root.controls.dispatchEvent({ type: 'mouseUp' } as never);
    panel2.fire('change', { target: { dataset: { f: 'title' }, value: 'x' } });
    panel2.fire('click', { target: { closest: () => ({ dataset: { problem: '0' }, blur: vi.fn() }) } });
    canvas2.fire('dblclick', ptr(10, 10));
    canvas2.fire('pointerdown', ptr(10, 10));
    canvas2.fire('pointerup', ptr(10, 10));
    canvas2.fire('wheel', { deltaY: 100 });
    ed.act('frame');
    ed.resume();
    ed.frame(1 / 60);
    expect(trackText.value).toBe(text);
    expect(panel2.innerHTML).toBe('');
    expect(cam2.position.toArray()).toEqual([0, 0, 0]);
    expect(host2.respawn).not.toHaveBeenCalled();
  });
});
