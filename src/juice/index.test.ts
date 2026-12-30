import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { vars } from '../core/vars';
import type { ShipState } from '../sim/ship';
import type { RaceEvent } from '../sim/race';
import { lens } from '../render/pipeline';
import { SKY_LAYER } from '../render/sky';
import { createJuice, master, type JuiceFrame } from './index';

const sound = vi.hoisted(() => ({ enable: vi.fn(), engine: vi.fn(), thump: vi.fn(), whoosh: vi.fn(), chime: vi.fn() }));
vi.mock('./audio', () => ({ createAudio: () => sound }));

// --- a fake page: the speed-line canvas, the flash div and the HUD clock
const g2 = { clearRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), strokeStyle: '', lineWidth: 0 };
const els: Record<string, { id: string; width: number; height: number; style: Record<string, string>; getContext: () => typeof g2 }> = {};
const hudTime = { style: { setProperty: vi.fn() }, offsetWidth: 0, classList: { add: vi.fn(), remove: vi.fn() } };
const doc = {
  body: { appendChild: vi.fn() },
  createElement: (tag: string) => (els[tag] = { id: '', width: 0, height: 0, style: {}, getContext: () => g2 }),
  querySelector: vi.fn((sel: string) => (sel === '#race-hud .time' ? hudTime : null)),
};

let snap: ReturnType<typeof vars.snapshot>;
beforeEach(() => {
  snap = vars.snapshot();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('innerWidth', 800);
  vi.stubGlobal('innerHeight', 600);
});
afterEach(() => {
  vars.restore(snap, false);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  lens.aberration = 0;
  lens.vignette = 0;
});

const set = (path: string, after: unknown) => vars.change([{ layer: 'user', path, before: vars.layerValue('user', path), after }], false);
const off = (fx: string) => set(`juice.${fx}.enabled`, false);

const makeShip = (o: { vel?: [number, number, number]; yaw?: number; boosting?: boolean } = {}) => ({ vel: new THREE.Vector3(...(o.vel ?? [0, 0, 0])), angVel: new THREE.Vector3(0, o.yaw ?? 0, 0), boosting: o.boosting ?? false }) as unknown as ShipState;
const setup = () => {
  const scene = new THREE.Scene();
  const j = createJuice(scene, () => '#ffffff');
  const camera = new THREE.PerspectiveCamera(70, 1.5, 0.5, 20000);
  const shipModel = new THREE.Object3D();
  const frame = (o: Partial<JuiceFrame> = {}, ship: ShipState = makeShip()) => j.frame({ dt: 1 / 60, camera, ship, shipModel, maxSpeed: 100, chase: true, scrape: null, ...o });
  return { scene, j, camera, shipModel, frame };
};
const ev = (e: RaceEvent) => e;
const hit = (impact: number): RaceEvent => ({ type: 'hit', what: 'wall', impact });
const ship0 = makeShip();
/** How far the frame moved the camera: position and orientation. */
const moved = (c: THREE.PerspectiveCamera) => c.position.length() + c.quaternion.angleTo(new THREE.Quaternion());

describe('setup', () => {
  it('adds a speed-line canvas and a flash overlay to the page', () => {
    setup();
    expect(els.canvas.id).toBe('speed-lines');
    expect(els.div.id).toBe('juice-flash');
    expect(doc.body.appendChild).toHaveBeenCalledTimes(2);
  });

  it('adds two trail ribbons and a spark cloud to the scene on the sky layer', () => {
    const { scene } = setup();
    expect(scene.children).toHaveLength(3);
    for (const c of scene.children) {
      expect(c.frustumCulled).toBe(false);
      expect(c.layers.isEnabled(SKY_LAYER)).toBe(true);
      expect(c.layers.isEnabled(0)).toBe(false);
    }
    expect(scene.children[0]).toBeInstanceOf(THREE.Mesh);
    expect(scene.children[2]).toBeInstanceOf(THREE.Points);
  });

  it('registers a master var and a pair of vars for every effect', () => {
    expect(master.value).toBe(1);
    for (const fx of ['shake', 'fov', 'speedLines', 'hitStop', 'nearMiss', 'camLag', 'bank', 'trails', 'sparks', 'flash', 'lens', 'audio']) {
      expect(vars.layerValue('user', `juice.${fx}.enabled`)).toBeUndefined();
      expect(vars.get(`juice.${fx}.enabled`), fx).toBeDefined();
      expect(vars.get(`juice.${fx}.intensity`), fx).toBeDefined();
    }
    // audio is the one effect that starts off
    expect(vars.get('juice.audio.enabled')?.value).toBe(false);
    expect(vars.get('juice.shake.enabled')?.value).toBe(true);
  });
});

describe('time scale', () => {
  it('is 1 with nothing going on', () => {
    const { j } = setup();
    expect(j.timeScale(0.016)).toBe(1);
  });

  it('a hard hit freezes time for the hit-stop, then lets it go', () => {
    const { j } = setup();
    j.event(hit(30), ship0);
    expect(j.timeScale(0.03)).toBe(0);
    expect(j.timeScale(0.03)).toBe(0);
    expect(j.timeScale(0.03)).toBe(1);
  });

  it('a hit right at the threshold freezes; just below does not', () => {
    const a = setup().j;
    a.event(hit(25), ship0);
    expect(a.timeScale(0.001)).toBe(0);
    const b = setup().j;
    b.event(hit(24.9), ship0);
    expect(b.timeScale(0.001)).toBe(1);
  });

  it('the freeze scales with intensity, at most three times over', () => {
    // frozen steps of 50 ms before time runs again
    const frozen = (intensity: number) => {
      set('juice.hitStop.intensity', intensity);
      const { j } = setup();
      j.event(hit(40), ship0);
      let n = 0;
      while (j.timeScale(0.05) === 0 && n < 100) n++;
      return n;
    };
    expect(frozen(1)).toBe(2); // 60 ms
    expect(frozen(2)).toBe(3); // 120 ms
    expect(frozen(3)).toBe(4); // 180 ms
    expect(frozen(20)).toBe(4); // still 180 ms
  });

  it('hit-stop off: no freeze', () => {
    off('hitStop');
    const { j } = setup();
    j.event(hit(80), ship0);
    expect(j.timeScale(0.016)).toBe(1);
  });

  it('master scales the freeze, and zero turns every effect off', () => {
    set('juice.master', 0);
    const { j } = setup();
    j.event(hit(80), ship0);
    j.event({ type: 'nearMiss' }, ship0);
    expect(j.timeScale(0.016)).toBe(1);
  });

  it('a near miss slows time to the set scale, easing back over its duration', () => {
    const { j } = setup();
    j.event({ type: 'nearMiss' }, ship0);
    expect(j.timeScale(0.3)).toBeCloseTo(0.35);
    const mid = j.timeScale(0.3);
    expect(mid).toBeGreaterThan(0.35);
    expect(mid).toBeLessThan(1);
    expect(j.timeScale(0.1)).toBe(1);
  });

  it('a weaker near-miss intensity slows less', () => {
    set('juice.nearMiss.intensity', 0.5);
    const { j } = setup();
    j.event({ type: 'nearMiss' }, ship0);
    expect(j.timeScale(0.01)).toBeCloseTo(1 - 0.65 * 0.5);
  });

  it('near-miss off: no slow-mo', () => {
    off('nearMiss');
    const { j } = setup();
    j.event({ type: 'nearMiss' }, ship0);
    expect(j.timeScale(0.01)).toBe(1);
  });

  it('missed gates and timeouts jolt without freezing; other events leave time alone', () => {
    const { j } = setup();
    for (const e of [ev({ type: 'gate', ok: false, index: 1 }), ev({ type: 'timeout' }), ev({ type: 'gate', ok: true, index: 1 }), ev({ type: 'oob' }), ev({ type: 'pad', kind: 'boost' }), ev({ type: 'route', kind: null, branch: -1 })]) {
      j.event(e, ship0);
      expect(j.timeScale(0.016)).toBe(1);
    }
  });
});

describe('screen shake', () => {
  it('a hit shakes the camera; it settles', () => {
    const { j, camera, frame } = setup();
    frame();
    expect(moved(camera)).toBe(0);
    j.event(hit(50), ship0);
    frame();
    expect(moved(camera)).toBeGreaterThan(1e-4);
    // 1 / decay 1.6 per second: gone well inside two seconds
    for (let i = 0; i < 120; i++) frame();
    camera.position.set(0, 0, 0);
    camera.quaternion.identity();
    frame();
    expect(moved(camera)).toBe(0);
  });

  it('a harder hit shakes more than a soft one', () => {
    const soft = setup();
    soft.j.event(hit(5), ship0);
    soft.frame();
    const hard = setup();
    hard.j.event(hit(50), ship0);
    hard.frame();
    expect(moved(hard.camera)).toBeGreaterThan(moved(soft.camera) * 3);
  });

  it('shake off, or master 0: the camera stays put', () => {
    off('shake');
    const a = setup();
    a.j.event(hit(50), ship0);
    a.j.event({ type: 'nearMiss' }, ship0);
    a.frame();
    expect(moved(a.camera)).toBe(0);
  });

  it('near misses, missed gates, timeouts and pads all add some trauma', () => {
    const events: RaceEvent[] = [{ type: 'nearMiss' }, { type: 'gate', ok: false, index: 0 }, { type: 'timeout' }, { type: 'pad', kind: 'boost' }, { type: 'pad', kind: 'slow' }];
    for (const e of events) {
      const { j, camera, frame } = setup();
      j.event(e, ship0);
      frame();
      expect(moved(camera), e.type).toBeGreaterThan(0);
    }
  });

  it('oob, routes, and passed gates add none', () => {
    for (const e of [ev({ type: 'oob' }), ev({ type: 'route', kind: null, branch: -1 }), ev({ type: 'gate', ok: true, index: 0 })]) {
      const { j, camera, frame } = setup();
      j.event(e, ship0);
      frame();
      expect(moved(camera), e.type).toBe(0);
    }
  });
});

describe('field of view', () => {
  /** The camera rig sets the FOV afresh each frame; the effect adds its kick on top. */
  const settledFov = (ship: ShipState) => {
    const { camera, frame } = setup();
    for (let i = 0; i < 300; i++) {
      camera.fov = 70;
      frame({}, ship);
    }
    return camera.fov;
  };

  it('widens with speed past the start fraction, and not below it', () => {
    expect(settledFov(makeShip({ vel: [0, 0, 30] }))).toBe(70);
    expect(settledFov(makeShip({ vel: [0, 0, 100] }))).toBeCloseTo(80, 1);
    expect(settledFov(makeShip({ vel: [0, 0, 70] }))).toBeCloseTo(75, 1);
  });

  it('boosting adds its kick', () => {
    expect(settledFov(makeShip({ vel: [0, 0, 100], boosting: true }))).toBeCloseTo(88, 1);
    expect(settledFov(makeShip({ vel: [0, 0, 0], boosting: true }))).toBeCloseTo(78, 1);
  });

  it('is capped at 170 degrees, and off means untouched', () => {
    set('juice.fov.intensity', 3);
    set('juice.fov.speed', 500);
    expect(settledFov(makeShip({ vel: [0, 0, 100] }))).toBe(170);
    off('fov');
    expect(settledFov(makeShip({ vel: [0, 0, 100] }))).toBe(70);
  });

  it('eases in rather than jumping', () => {
    const { camera, frame } = setup();
    frame({}, makeShip({ vel: [0, 0, 100] }));
    expect(camera.fov).toBeGreaterThan(70);
    expect(camera.fov).toBeLessThan(71);
  });
});

describe('camera lag', () => {
  it('trails behind an acceleration in the chase camera, and not in the cockpit', () => {
    const chase = setup();
    chase.frame({}, makeShip());
    for (let i = 0; i < 10; i++) chase.frame({}, makeShip({ vel: [0, 0, 50] }));
    expect(chase.camera.position.z).toBeLessThan(0);
    expect(chase.camera.position.x).toBe(0);
    const cockpit = setup();
    cockpit.frame({ chase: false }, makeShip());
    for (let i = 0; i < 10; i++) cockpit.frame({ chase: false }, makeShip({ vel: [0, 0, 50] }));
    expect(cockpit.camera.position.length()).toBe(0);
  });

  it('is limited to the max offset', () => {
    set('juice.camLag.max', 0.5);
    set('juice.camLag.damping', 2);
    const { camera, frame } = setup();
    frame();
    for (let i = 0; i < 200; i++) {
      camera.position.set(0, 0, 0);
      frame({}, makeShip({ vel: [0, 0, 5000 + i * 100] }));
    }
    expect(camera.position.length()).toBeLessThan(0.6);
  });

  it('reset forgets the motion history so a respawn does not streak', () => {
    const a = setup();
    a.frame({}, makeShip());
    a.j.reset();
    a.frame({}, makeShip({ vel: [0, 0, 200] }));
    expect(a.camera.position.length()).toBe(0);
    const b = setup();
    b.frame({}, makeShip());
    b.frame({}, makeShip({ vel: [0, 0, 200] }));
    expect(b.camera.position.length()).toBeGreaterThan(0);
  });
});

describe('banking', () => {
  it('rolls the ship model into a turn, clamped, and leaves it alone when off', () => {
    const a = setup();
    a.frame({}, makeShip({ yaw: -1 }));
    const roll = new THREE.Euler().setFromQuaternion(a.shipModel.quaternion).z;
    expect(roll).toBeCloseTo(-0.35, 3);
    const b = setup();
    b.frame({}, makeShip({ yaw: 10 }));
    expect(new THREE.Euler().setFromQuaternion(b.shipModel.quaternion).z).toBeCloseTo(0.7, 3);
    off('bank');
    const c = setup();
    c.frame({}, makeShip({ yaw: -1 }));
    expect(c.shipModel.quaternion.angleTo(new THREE.Quaternion())).toBe(0);
  });
});

describe('trails', () => {
  const lit = (m: THREE.Object3D) => (((m as THREE.Mesh).geometry.attributes.color as THREE.BufferAttribute).array as Float32Array).some((v) => v > 0);

  it('draw glowing ribbons from both wing tips while flying fast', () => {
    const { scene, frame, shipModel } = setup();
    for (let i = 0; i < 20; i++) {
      shipModel.position.z = i * 2;
      frame({}, makeShip({ vel: [0, 0, 100] }));
    }
    const [l, r] = scene.children as THREE.Mesh[];
    expect(l.visible && r.visible).toBe(true);
    expect(lit(l) && lit(r)).toBe(true);
    // the tips are at x = ∓2.1 of the model: each ribbon starts there
    const xs = [l, r].map((m) => (m.geometry.attributes.position as THREE.BufferAttribute).getX(0));
    expect(Math.min(...xs)).toBeCloseTo(-2.1, 0);
    expect(Math.max(...xs)).toBeCloseTo(2.1, 0);
  });

  it('are dark when the ship is not moving', () => {
    const { scene, frame } = setup();
    frame();
    expect(scene.children.slice(0, 2).some((m) => lit(m))).toBe(false);
  });

  it('are hidden when off', () => {
    off('trails');
    const { scene, frame } = setup();
    frame({}, makeShip({ vel: [0, 0, 100] }));
    expect(scene.children[0].visible).toBe(false);
    expect(scene.children[1].visible).toBe(false);
  });
});

describe('sparks', () => {
  const alive = (scene: THREE.Scene) => (((scene.children[2] as THREE.Points).geometry.attributes.color as THREE.BufferAttribute).array as Float32Array).filter((v, i) => i % 3 === 0 && v > 0).length;
  const scrape = new THREE.Vector3(1, 2, 3);

  it('fly off a wall while scraping at speed, in proportion to speed', () => {
    const fast = setup();
    fast.frame({ scrape, dt: 0.1 }, makeShip({ vel: [0, 0, 60] }));
    const n = alive(fast.scene);
    expect(n).toBeGreaterThan(20);
    expect(n).toBeLessThanOrEqual(30);
    const slow = setup();
    slow.frame({ scrape, dt: 0.1 }, makeShip({ vel: [0, 0, 30] }));
    expect(alive(slow.scene)).toBeLessThan(n);
  });

  it('start at the scrape point', () => {
    const { scene, frame } = setup();
    frame({ scrape, dt: 0.01 }, makeShip({ vel: [0, 0, 60] }));
    const pos = (scene.children[2] as THREE.Points).geometry.attributes.position as THREE.BufferAttribute;
    const col = (scene.children[2] as THREE.Points).geometry.attributes.color as THREE.BufferAttribute;
    let found = 0;
    for (let i = 0; i < pos.count; i++) {
      if (col.getX(i) > 0) {
        found++;
        expect(Math.hypot(pos.getX(i) - 1, pos.getY(i) - 2, pos.getZ(i) - 3)).toBeLessThan(1);
      }
    }
    expect(found).toBeGreaterThan(0);
  });

  it('need a wall, speed above 5 m/s and the effect on', () => {
    const noWall = setup();
    noWall.frame({ dt: 0.1 }, makeShip({ vel: [0, 0, 60] }));
    expect(alive(noWall.scene)).toBe(0);
    const crawl = setup();
    crawl.frame({ scrape, dt: 0.1 }, makeShip({ vel: [0, 0, 4] }));
    expect(alive(crawl.scene)).toBe(0);
    off('sparks');
    const none = setup();
    none.frame({ scrape, dt: 0.1 }, makeShip({ vel: [0, 0, 60] }));
    expect(alive(none.scene)).toBe(0);
  });

  it('a hit with a contact point throws a burst, up to 80 sparks', () => {
    const a = setup();
    a.j.event(hit(30), makeShip({ vel: [0, 0, 60] }), scrape);
    a.frame();
    expect(alive(a.scene)).toBe(30);
    const b = setup();
    b.j.event(hit(500), makeShip({ vel: [0, 0, 60] }), scrape);
    b.frame();
    expect(alive(b.scene)).toBe(80);
    const c = setup();
    c.j.event(hit(30), makeShip({ vel: [0, 0, 60] }));
    c.frame();
    expect(alive(c.scene)).toBe(0);
  });

  it('die out, and reset clears them at once', () => {
    const a = setup();
    a.j.event(hit(30), ship0, scrape);
    for (let i = 0; i < 90; i++) a.frame();
    expect(alive(a.scene)).toBe(0);
    const b = setup();
    b.j.event(hit(30), ship0, scrape);
    b.j.reset();
    b.frame();
    expect(alive(b.scene)).toBe(0);
  });
});

describe('speed lines', () => {
  it('sizes the canvas to the window', () => {
    const { frame } = setup();
    frame();
    expect(els.canvas.width).toBe(800);
    expect(els.canvas.height).toBe(600);
  });

  it('draw streaks from the screen edges at speed, more of them the faster', () => {
    const a = setup();
    a.frame({}, makeShip({ vel: [0, 0, 75] }));
    expect(g2.stroke).toHaveBeenCalledTimes(1);
    expect(g2.moveTo.mock.calls.length).toBe(Math.round(70 * 0.5));
    expect(g2.lineTo).toHaveBeenCalledTimes(g2.moveTo.mock.calls.length);
    g2.moveTo.mockClear();
    const b = setup();
    b.frame({}, makeShip({ vel: [0, 0, 100] }));
    expect(g2.moveTo.mock.calls.length).toBe(70);
    // every streak starts beyond 35% of the way out
    const R = Math.hypot(800, 600) / 2;
    for (const [x, y] of g2.moveTo.mock.calls) expect(Math.hypot(x - 400, y - 300)).toBeGreaterThanOrEqual(0.35 * R - 1e-6);
  });

  it('fade in with the stroke alpha, capped at 0.6', () => {
    const { frame } = setup();
    frame({}, makeShip({ vel: [0, 0, 100] }));
    expect(g2.strokeStyle).toBe('rgba(255,255,255,0.35)');
    set('juice.speedLines.intensity', 2);
    frame({}, makeShip({ vel: [0, 0, 100] }));
    expect(g2.strokeStyle).toBe('rgba(255,255,255,0.6)');
  });

  it('boosting alone brings some in below the speed threshold', () => {
    const { frame } = setup();
    frame({}, makeShip({ vel: [0, 0, 10], boosting: true }));
    expect(g2.stroke).toHaveBeenCalledTimes(1);
  });

  it('slow flight draws none; slowing down clears what was drawn, once', () => {
    const { frame } = setup();
    frame({}, makeShip({ vel: [0, 0, 20] }));
    expect(g2.stroke).not.toHaveBeenCalled();
    expect(g2.clearRect).not.toHaveBeenCalled();
    frame({}, makeShip({ vel: [0, 0, 100] }));
    g2.clearRect.mockClear();
    frame({}, makeShip({ vel: [0, 0, 20] }));
    expect(g2.clearRect).toHaveBeenCalledWith(0, 0, 800, 600);
    frame({}, makeShip({ vel: [0, 0, 20] }));
    expect(g2.clearRect).toHaveBeenCalledTimes(1);
  });

  it('off: nothing drawn', () => {
    off('speedLines');
    const { frame } = setup();
    frame({}, makeShip({ vel: [0, 0, 100] }));
    expect(g2.stroke).not.toHaveBeenCalled();
  });
});

describe('checkpoint flash', () => {
  const opacity = () => Number(els.div.style.opacity);

  it('flashes the screen and pops the HUD clock, then fades', () => {
    const { j, frame } = setup();
    j.event({ type: 'checkpoint' }, ship0);
    expect(hudTime.classList.remove).toHaveBeenCalledWith('pop');
    expect(hudTime.classList.add).toHaveBeenCalledWith('pop');
    expect(hudTime.style.setProperty).toHaveBeenCalledWith('--pop', '1.25');
    frame({ dt: 0.05 });
    expect(opacity()).toBeCloseTo((0.2 / 0.25) * 0.3);
    frame({ dt: 0.05 });
    expect(opacity()).toBeCloseTo((0.15 / 0.25) * 0.3);
    frame({ dt: 1 });
    expect(opacity()).toBe(0);
  });

  it('laps and finishes flash too; the HUD pop is capped at 3x intensity', () => {
    set('juice.flash.intensity', 10);
    const { j, frame } = setup();
    j.event({ type: 'lap' }, ship0);
    expect(hudTime.style.setProperty).toHaveBeenCalledWith('--pop', '1.75');
    frame({ dt: 0.01 });
    expect(opacity()).toBeCloseTo((0.24 / 0.25) * 0.3);
  });

  it('is quiet with no HUD clock on the page', () => {
    doc.querySelector.mockReturnValueOnce(null);
    const { j, frame } = setup();
    j.event({ type: 'finish' }, ship0);
    frame({ dt: 0.05 });
    expect(opacity()).toBeGreaterThan(0);
  });

  it('flash off: no overlay and no pop', () => {
    off('flash');
    const { j, frame } = setup();
    j.event({ type: 'checkpoint' }, ship0);
    frame({ dt: 0.01 });
    expect(hudTime.classList.add).not.toHaveBeenCalled();
    expect(opacity()).toBe(0);
  });
});

describe('lens', () => {
  it('splits colour with speed and darkens the edges', () => {
    const { frame } = setup();
    frame({}, makeShip());
    expect(lens.aberration).toBe(0);
    expect(lens.vignette).toBeCloseTo(0.35 * 0.4);
    frame({}, makeShip({ vel: [0, 0, 100] }));
    expect(lens.aberration).toBeCloseTo(0.006);
    expect(lens.vignette).toBeCloseTo(0.35 * 0.8);
  });

  it('boosting adds to the split', () => {
    const { frame } = setup();
    frame({}, makeShip({ vel: [0, 0, 100], boosting: true }));
    expect(lens.aberration).toBeCloseTo(0.006 * 1.5);
  });

  it('a hit pulses it, and the pulse dies away in a third of a second', () => {
    const { j, frame } = setup();
    j.event(hit(60), ship0);
    frame({ dt: 0 });
    expect(lens.aberration).toBeCloseTo(0.006 * 2);
    expect(lens.vignette).toBeCloseTo(0.35 * 1.4);
    frame({ dt: 0.4 });
    expect(lens.aberration).toBe(0);
  });

  it('off: both back to zero', () => {
    off('lens');
    const { frame } = setup();
    frame({}, makeShip({ vel: [0, 0, 100] }));
    expect(lens.aberration).toBe(0);
    expect(lens.vignette).toBe(0);
  });
});

describe('audio', () => {
  it('is off by default: the sound engine is told to stay silent and nothing plays', () => {
    const { j, frame } = setup();
    j.event(hit(40), ship0);
    j.event({ type: 'nearMiss' }, ship0);
    j.event({ type: 'checkpoint' }, ship0);
    j.event({ type: 'pad', kind: 'boost' }, ship0);
    j.event({ type: 'route', kind: 'branch' as never, branch: 1 }, ship0);
    frame({}, makeShip({ vel: [0, 0, 50] }));
    expect(sound.thump).not.toHaveBeenCalled();
    expect(sound.whoosh).not.toHaveBeenCalled();
    expect(sound.chime).not.toHaveBeenCalled();
    expect(sound.enable).toHaveBeenCalledWith(false, 0);
    expect(sound.engine).toHaveBeenCalledWith(0.5, 0, 0);
  });

  it('on: hits thump, near misses whoosh, checkpoints chime', () => {
    set('juice.audio.enabled', true);
    const { j } = setup();
    j.event(hit(40), ship0);
    expect(sound.thump).toHaveBeenLastCalledWith(40, 1);
    j.event({ type: 'nearMiss' }, ship0);
    expect(sound.whoosh).toHaveBeenLastCalledWith(1);
    j.event({ type: 'checkpoint' }, ship0);
    expect(sound.chime).toHaveBeenLastCalledWith(1);
  });

  it('on: missed gates and timeouts thump at 25, pads whoosh or thud, routes whoosh into a branch only', () => {
    set('juice.audio.enabled', true);
    const { j } = setup();
    j.event({ type: 'gate', ok: false, index: 0 }, ship0);
    expect(sound.thump).toHaveBeenLastCalledWith(25, 1);
    j.event({ type: 'timeout' }, ship0);
    expect(sound.thump).toHaveBeenCalledTimes(2);
    j.event({ type: 'gate', ok: true, index: 0 }, ship0);
    expect(sound.chime).toHaveBeenCalledTimes(1);
    j.event({ type: 'pad', kind: 'boost' }, ship0);
    expect(sound.whoosh).toHaveBeenCalledTimes(1);
    j.event({ type: 'pad', kind: 'slow' }, ship0);
    expect(sound.thump).toHaveBeenLastCalledWith(8, 1);
    j.event({ type: 'route', kind: null, branch: -1 }, ship0);
    expect(sound.whoosh).toHaveBeenCalledTimes(1);
    j.event({ type: 'route', kind: 'branch' as never, branch: 0 }, ship0);
    expect(sound.whoosh).toHaveBeenCalledTimes(2);
    j.event({ type: 'oob' }, ship0);
    expect(sound.whoosh).toHaveBeenCalledTimes(2);
  });

  it('on: each frame sets the volume and drives the engine pitch from speed and boost', () => {
    set('juice.audio.enabled', true);
    const { frame } = setup();
    frame({}, makeShip({ vel: [0, 0, 100], boosting: true }));
    expect(sound.enable).toHaveBeenLastCalledWith(true, 0.5);
    expect(sound.engine).toHaveBeenLastCalledWith(1, 1, 1);
    set('juice.audio.volume', 0.8);
    set('juice.audio.intensity', 0.5);
    frame({}, makeShip({ vel: [0, 0, 50] }));
    expect(sound.enable).toHaveBeenLastCalledWith(true, 0.4);
    expect(sound.engine).toHaveBeenLastCalledWith(0.5, 0, 0.5);
  });
});
