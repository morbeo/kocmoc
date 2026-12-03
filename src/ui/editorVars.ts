import type * as THREE from 'three';
import { vars } from '../core/vars';
import { EDIT_CAMS, VIEW_STEP_OPTIONS, type EditCam } from './editorPanel';

const tags = ['edit'];
/** The editor's settings. */
export const ev = {
  cam: vars.enum<EditCam>('edit.cam', 'orbit', EDIT_CAMS, { tags, desc: 'editor camera: orbit around a point, fly (6DOF, no physics), top or side (flat, no perspective); V cycles' }),
  view: vars.enum('edit.view', 'ghost', ['ghost', 'solid'], { tags, desc: 'ghost: a see-through tube, red where it fails the checks; solid: the track as raced' }),
  flySpeed: vars.num('edit.fly.speed', 150, { min: 5, max: 2000, hardMin: 0.5, hardMax: 20000, unit: 'm/s', tags, desc: 'fly cam speed (the wheel changes it while flying)' }),
  flyBoost: vars.num('edit.fly.boost', 4, { min: 1, max: 20, hardMin: 1, tags, desc: 'fly cam speed while boosting' }),
  flyTurn: vars.num('edit.fly.turn', 1.4, { min: 0.1, max: 6, hardMin: 0.01, unit: 'rad/s', tags, desc: 'fly cam turn rate' }),
  look: vars.num('edit.look', 0.003, { min: 0.0005, max: 0.02, hardMin: 0, unit: 'rad/px', tags, desc: 'mouse look while the right button is held (fly cam)' }),
  rollStep: vars.num('edit.rollStep', 5, { min: 0.5, max: 45, hardMin: 0.01, unit: '°', tags, desc: 'roll added per key press' }),
  viewStep: vars.enum('edit.viewStep', '45', VIEW_STEP_OPTIONS, { tags, desc: 'degrees the view turns per press of the turn keys or buttons' }),
  radiusStep: vars.num('edit.radiusStep', 5, { min: 0.5, max: 50, hardMin: 0.1, unit: 'm', tags, desc: 'tube radius change per key press' }),
};

/** The game's field of view, for the orbit and fly cams. */
export const normalFov = () => (vars.get('cam.fov')?.value as number | undefined) ?? 70;

/** Set a var in the user layer without an undo step in the debug panel. */
export function setUserVar(path: string, after: unknown): void {
  vars.change([{ layer: 'user', path, before: vars.layerValue('user', path), after }], false);
}

export type Key = { value: string };
export interface EditorKeys {
  edit: Key;
  focus: Key;
  frame: Key;
  insert: Key;
  remove: Key;
  rollLeft: Key;
  rollRight: Key;
  smooth: Key;
  camera: Key;
  record: Key;
  wider: Key;
  narrower: Key;
  center: Key;
  yawLeft: Key;
  yawRight: Key;
  pitchUp: Key;
  pitchDown: Key;
  viewRollLeft: Key;
  viewRollRight: Key;
  step: Key;
}
export interface EditorHost {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  canvas: HTMLCanvasElement;
  keys: EditorKeys;
  /** start the ship over (the editor closed, or the track changed) */
  respawn(): void;
  /** start recording a track from the fly cam */
  record(): void;
  /** the main view's size, CSS px */
  view(): { w: number; h: number };
}

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const deg = (r: number) => (r * 180) / Math.PI;
export const rad = (d: number) => (d * Math.PI) / 180;
/** The var the editor writes its edits to. */
export const PATH = 'gen.race.track';
