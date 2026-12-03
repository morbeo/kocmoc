import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { vars } from '../core/vars';
import { noControls } from '../sim/ship';
import { applyCurve } from './curve';
import { padCapture } from './pad';
import { resetTouch, touch } from './touch';
import { AXES, attachInput, canvasInput, curveOf, debug, onKey, pollPad, sampleInput, zoom } from './input';

// --- a fake page: listeners are recorded by target and event type, and tests call them with plain event objects
type Handler = (e: never) => void;
const fakeTarget = () => {
  const on = new Map<string, Handler[]>();
  return {
    on,
    addEventListener: (type: string, fn: Handler) => on.set(type, [...(on.get(type) ?? []), fn]),
    fire(type: string, e: Record<string, unknown> = {}) {
      const ev = { preventDefault: vi.fn(), ...e };
      for (const fn of on.get(type) ?? []) fn(ev as never);
      return ev;
    },
  };
};
const win = fakeTarget();
const doc = { ...fakeTarget(), pointerLockElement: null as unknown, dialog: null as unknown, querySelector: () => doc.dialog };
const canvas = { ...fakeTarget(), requestPointerLock: vi.fn() };

beforeAll(() => {
  vi.stubGlobal('addEventListener', win.addEventListener);
  vi.stubGlobal('document', doc);
  // input listens for the page's lifetime: attach once
  attachInput(canvas as unknown as HTMLCanvasElement);
});

const key = (code: string, over: Record<string, unknown> = {}) => win.fire('keydown', { code, repeat: false, ctrlKey: false, metaKey: false, target: null, ...over });
const release = (code: string) => win.fire('keyup', { code });
const lock = (on: boolean) => {
  doc.pointerLockElement = on ? canvas : null;
  doc.fire('pointerlockchange');
};
const wheel = (e: Record<string, unknown>) => canvas.fire('wheel', { deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, ...e });
const sample = (dt = 1 / 60) => sampleInput(noControls(), dt);

/** Pads as the Gamepad API reports them; nothing connected unless a test says so. */
const connect = (axes: number[] = [], pressed: number[] = []) => {
  const buttons = Array.from({ length: 17 }, (_, i) => ({ value: pressed.includes(i) ? 1 : 0, pressed: pressed.includes(i) }));
  vi.stubGlobal('navigator', { getGamepads: () => [{ id: 'Test pad', connected: true, axes, buttons }] });
};

// every var a test sets is put back afterwards, and the module's held keys, stick, scroll and throttle are let go
const touched = new Set<string>();
const set = (path: string, value: unknown) => {
  touched.add(path);
  vars.set(path, value);
};
afterEach(() => {
  for (const p of touched) vars.unset(p);
  touched.clear();
  win.fire('blur');
  lock(false);
  canvasInput.on = true;
  padCapture.on = false;
  doc.dialog = null;
  vi.stubGlobal('navigator', {});
  pollPad(0);
  resetTouch();
  wheel({ ctrlKey: true, deltaY: 1e6 }); // throttle back to 0
  zoom.value = 1;
  vars.set('input.pointer.mode', 'scroll');
  sample(100); // scroll and key ramps settle at 0
  vars.unset('input.pointer.mode');
});

describe('keys', () => {
  it('ramp an axis to full at input.key.ramp per second', () => {
    key('KeyW');
    sample(0.05);
    expect(debug.keys.thrust).toBeCloseTo(0.4);
    sample(0.1);
    expect(debug.keys.thrust).toBe(1);
    release('KeyW');
    sample(0.05);
    expect(debug.keys.thrust).toBeCloseTo(0.6);
  });

  it('jump straight to full with no ramp', () => {
    set('input.key.ramp', 0);
    key('KeyA');
    sample();
    expect(debug.keys.strafe).toBe(-1);
  });

  it('cancel out when both directions are held', () => {
    set('input.key.ramp', 0);
    key('KeyQ');
    key('KeyE');
    sample();
    expect(debug.keys.roll).toBe(0);
  });

  it('give each axis its own pair', () => {
    set('input.key.ramp', 0);
    for (const k of ['KeyW', 'KeyD', 'Space', 'KeyE', 'ArrowUp', 'ArrowRight']) key(k);
    sample();
    expect(AXES.map((a) => debug.keys[a])).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it('follow rebinding, any of several codes', () => {
    set('input.key.ramp', 0);
    set('input.key.forward', 'KeyT, KeyY');
    key('KeyW');
    sample();
    expect(debug.keys.thrust).toBe(0);
    key('KeyY');
    sample();
    expect(debug.keys.thrust).toBe(1);
  });

  it('swap pitch up and down when inverted', () => {
    set('input.key.ramp', 0);
    set('input.invert.keyPitch', true);
    key('ArrowUp');
    sample();
    expect(debug.keys.pitch).toBe(-1);
  });

  it('are all let go when the window loses focus', () => {
    set('input.key.ramp', 0);
    key('KeyW');
    win.fire('blur');
    sample();
    expect(debug.keys.thrust).toBe(0);
  });

  it('are ignored while typing in a text field or with ctrl / cmd held', () => {
    set('input.key.ramp', 0);
    key('KeyW', { target: { tagName: 'INPUT', type: 'text' } });
    key('KeyS', { ctrlKey: true });
    key('KeyD', { metaKey: true });
    sample();
    expect([debug.keys.thrust, debug.keys.strafe]).toEqual([0, 0]);
  });

  it('keep Space and the arrows from scrolling the page, but not other keys', () => {
    expect(key('Space').preventDefault).toHaveBeenCalled();
    expect(key('ArrowLeft').preventDefault).toHaveBeenCalled();
    expect(key('KeyW').preventDefault).not.toHaveBeenCalled();
  });

  it('boost while a boost key is held', () => {
    key('ShiftRight');
    expect(sample().boost).toBe(true);
    release('ShiftRight');
    expect(sample().boost).toBe(false);
  });
});

describe('onKey', () => {
  it('fires once per press of any bound key, not on auto-repeat', () => {
    const fn = vi.fn();
    onKey({ value: 'KeyZ,KeyU' }, fn);
    key('KeyZ');
    key('KeyZ', { repeat: true });
    key('KeyU');
    key('KeyB');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('fires on the gamepad twin of an input.key var, on the press edge only', () => {
    const fn = vi.fn();
    onKey(vars.get('input.key.respawn') as { value: string; path?: string }, fn); // pad twin: b3
    connect([], [3]);
    pollPad(1 / 60);
    pollPad(1 / 60);
    expect(fn).toHaveBeenCalledTimes(1);
    connect();
    pollPad(1 / 60);
    connect([], [3]);
    pollPad(1 / 60);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('does not fire the pad twin while a binding is being captured, nor when that capture ends', () => {
    const fn = vi.fn();
    onKey(vars.get('input.key.autopilot') as { value: string; path?: string }, fn);
    set('input.pad.autopilot', 'b11');
    connect([], [11]);
    padCapture.on = true;
    pollPad(1 / 60);
    padCapture.on = false;
    pollPad(1 / 60); // still held after the capture
    expect(fn).not.toHaveBeenCalled();
  });

  it('leaves menu buttons to an open menu', () => {
    set('input.pad.menuNav', false); // the menu itself does nothing here, but still owns its buttons
    const nav = vi.fn();
    const other = vi.fn();
    onKey(vars.get('input.key.assist') as { value: string; path?: string }, nav); // b1: the menu's back button
    onKey(vars.get('input.key.camera') as { value: string; path?: string }, other); // b2
    doc.dialog = {};
    connect([], [1, 2]);
    pollPad(1 / 60);
    expect(nav).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledTimes(1);
  });
});

describe('pointer stick', () => {
  it('a click on the canvas asks for pointer lock instead of acting', () => {
    canvas.requestPointerLock.mockClear();
    canvas.fire('mousedown', { button: 0 });
    expect(canvas.requestPointerLock).toHaveBeenCalledTimes(1);
    expect(sample().boost).toBe(false);
  });

  it('ignores other buttons, and the canvas while the editor owns it', () => {
    canvas.requestPointerLock.mockClear();
    canvas.fire('mousedown', { button: 2 });
    canvasInput.on = false;
    canvas.fire('mousedown', { button: 0 });
    expect(canvas.requestPointerLock).not.toHaveBeenCalled();
  });

  it('once captured, mouse motion steers: right yaws right, up pitches up', () => {
    set('input.stick.recenter', 0);
    lock(true);
    win.fire('mousemove', { movementX: 50, movementY: -100 });
    sample();
    expect(debug.captured).toBe(true);
    expect(debug.pointer.yaw).toBeCloseTo(0.25);
    expect(debug.pointer.pitch).toBeCloseTo(0.5);
  });

  it('ignores motion before capture', () => {
    win.fire('mousemove', { movementX: 50, movementY: -100 });
    sample();
    expect(debug.pointer.yaw).toBe(0);
  });

  it('recentres over time', () => {
    set('input.stick.recenter', 2);
    lock(true);
    win.fire('mousemove', { movementX: 100, movementY: 0 });
    sample(0.5);
    expect(debug.pointer.yaw).toBeCloseTo(0.5 * Math.exp(-1));
  });

  it('pitch is flipped by input.invert.pointerY', () => {
    set('input.stick.recenter', 0);
    set('input.invert.pointerY', true);
    lock(true);
    win.fire('mousemove', { movementX: 0, movementY: -100 });
    sample();
    expect(debug.pointer.pitch).toBeCloseTo(-0.5);
  });

  it('losing capture centres the stick and lets go of the click', () => {
    set('input.stick.recenter', 0);
    lock(true);
    win.fire('mousemove', { movementX: 100, movementY: 0 });
    canvas.fire('mousedown', { button: 0 });
    lock(false);
    lock(true);
    const out = sample();
    expect(debug.pointer.yaw).toBe(0);
    expect(out.boost).toBe(false);
  });

  it('a held click boosts by default, or thrusts', () => {
    lock(true);
    canvas.fire('mousedown', { button: 0 });
    expect(sample().boost).toBe(true);
    set('input.pointer.click', 'thrust');
    const out = sample();
    expect(out.boost).toBe(false);
    expect(debug.pointer.thrust).toBe(1);
    win.fire('mouseup');
    sample();
    expect(debug.pointer.thrust).toBe(0);
  });

  it('is off in off mode', () => {
    set('input.pointer.mode', 'off');
    lock(true);
    win.fire('mousemove', { movementX: 100, movementY: 0 });
    sample();
    expect(debug.pointer.yaw).toBe(0);
  });
});

describe('wheel', () => {
  it('always stops the page scrolling, even while the editor owns the canvas', () => {
    canvasInput.on = false;
    expect(wheel({ deltaY: 10 }).preventDefault).toHaveBeenCalled();
  });

  it('steers in scroll mode, and the push fades away', () => {
    set('input.pointer.mode', 'scroll');
    set('input.scroll.sens', 0.01);
    set('input.scroll.decay', 6);
    wheel({ deltaX: 30, deltaY: 20 });
    sample(0);
    expect(debug.pointer.yaw).toBeCloseTo(0.3);
    expect(debug.pointer.pitch).toBeCloseTo(-0.2);
    sample(0.1);
    expect(debug.pointer.yaw).toBeCloseTo(0.3 * Math.exp(-0.6));
  });

  it('counts line and page deltas in pixels, and clamps to full', () => {
    set('input.pointer.mode', 'scroll');
    set('input.scroll.sens', 0.01);
    wheel({ deltaX: 2, deltaMode: 1 });
    sample(0);
    expect(debug.pointer.yaw).toBeCloseTo(0.32);
    wheel({ deltaX: 1, deltaMode: 2 });
    sample(0);
    expect(debug.pointer.yaw).toBe(1);
  });

  it('does not steer in stick mode, or while the editor owns the canvas', () => {
    wheel({ deltaX: 30 });
    set('input.pointer.mode', 'scroll');
    canvasInput.on = false;
    wheel({ deltaX: 30 });
    sample(0);
    expect(debug.pointer.yaw).toBeCloseTo(0, 9); // what earlier tests left has decayed to ~0
  });

  it('pinch out sets a cruise throttle, held between 0 and 1', () => {
    set('input.pinch.sens', 0.01);
    wheel({ ctrlKey: true, deltaY: -30 });
    sample();
    expect(debug.cruise).toBeCloseTo(0.3);
    expect(debug.pointer.thrust).toBeCloseTo(0.3);
    wheel({ ctrlKey: true, deltaY: -1000 });
    sample();
    expect(debug.cruise).toBe(1);
    wheel({ ctrlKey: true, deltaY: 5000 });
    sample();
    expect(debug.cruise).toBe(0);
  });

  it('pinch zooms the camera in zoom mode, within 0.25 to 4', () => {
    set('input.pinch.action', 'zoom');
    set('input.pinch.sens', 0.01);
    wheel({ ctrlKey: true, deltaY: -50 });
    expect(zoom.value).toBeCloseTo(Math.exp(-0.5));
    wheel({ ctrlKey: true, deltaY: -10000 });
    expect(zoom.value).toBe(0.25);
    wheel({ ctrlKey: true, deltaY: 10000 });
    expect(zoom.value).toBe(4);
    sample();
    expect(debug.cruise).toBe(0);
  });

  it('pinch does nothing when off', () => {
    set('input.pinch.action', 'off');
    wheel({ ctrlKey: true, deltaY: -50 });
    sample();
    expect([zoom.value, debug.cruise]).toEqual([1, 0]);
  });
});

describe('touch', () => {
  it('on-screen sticks add to the pointer axes, and boost', () => {
    touch.yaw = 0.4;
    touch.lift = -0.7;
    touch.boost = true;
    const out = sample();
    expect(debug.pointer.yaw).toBeCloseTo(0.4);
    expect(debug.pointer.lift).toBeCloseTo(-0.7);
    expect(out.boost).toBe(true);
  });
});

describe('gamepad', () => {
  it('drives flight axes from its bindings', () => {
    connect([0, -1, 1, 0], [7]); // left stick up, right stick right, right trigger
    pollPad(1 / 60);
    sample();
    expect(debug.padActive).toBe(true);
    expect(debug.pad.pitch).toBe(1);
    expect(debug.pad.strafe).toBe(1);
    expect(debug.pad.thrust).toBe(1);
  });

  it('inverts pitch with input.invert.padPitch', () => {
    set('input.invert.padPitch', true);
    connect([0, -1]);
    pollPad(1 / 60);
    sample();
    expect(debug.pad.pitch).toBe(-1);
  });

  it('boosts from its boost button', () => {
    connect([], [0]);
    pollPad(1 / 60);
    expect(sample().boost).toBe(true);
  });

  it('reads zero while a menu is open or a binding is being captured', () => {
    connect([0, -1], [0, 7]);
    doc.dialog = {};
    set('input.pad.menuNav', false);
    pollPad(1 / 60);
    let out = sample();
    expect([debug.pad.pitch, debug.pad.thrust, out.boost, debug.padActive]).toEqual([0, 0, false, false]);
    doc.dialog = null;
    padCapture.on = true;
    pollPad(1 / 60);
    out = sample();
    expect([debug.pad.thrust, out.boost]).toEqual([0, false]);
  });

  it('is inactive with nothing connected', () => {
    pollPad(1 / 60);
    sample();
    expect(debug.padActive).toBe(false);
  });
});

describe('mixing', () => {
  it('adds keys, pointer and pad, clamps to full, then applies each axis curve', () => {
    set('input.key.ramp', 0);
    key('KeyW');
    touch.thrust = 0.5;
    touch.yaw = 0.3;
    connect([0.6]); // left stick right: yaw
    pollPad(1 / 60);
    const out = sample();
    expect(debug.raw.thrust).toBe(1);
    expect(out.thrust).toBe(applyCurve(1, curveOf('thrust')));
    expect(debug.raw.yaw).toBeCloseTo(0.3 + debug.pad.yaw);
    expect(out.yaw).toBeCloseTo(applyCurve(debug.raw.yaw, curveOf('yaw')));
    expect(debug.curved.yaw).toBe(out.yaw);
  });

  it('curves follow their vars, the move axes sharing one', () => {
    set('input.curve.pitch.expo', 2);
    set('input.curve.move.sens', 0.5);
    expect(curveOf('pitch').expo).toBe(2);
    expect(curveOf('strafe').sensitivity).toBe(0.5);
    expect(curveOf('lift').sensitivity).toBe(0.5);
    expect(curveOf('yaw').expo).toBe(1.6);
  });

  it('writes into the controls it is given', () => {
    const prev = noControls();
    expect(sampleInput(prev, 1 / 60)).toBe(prev);
  });
});
