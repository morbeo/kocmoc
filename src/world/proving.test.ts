import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { vars } from '../core/vars';
import { generateProving, type ProvingCourse } from '../gen/proving';
import { pointOnTrack } from '../gen/gauntlet';
import type { ProvingState } from '../sim/proving';
import { track } from './race';
import { createProvingScene, nextGatePoint, provingCourse, provingLevel, provingParams, provingRules } from './proving';

// the scene's effect lives as long as the page; a test stops each one it started, or every later var change would rebuild all the old scenes
const effects = vi.hoisted(() => ({ stop: [] as (() => void)[] }));
vi.mock('@preact/signals-core', async (original) => {
  const signals = await original<typeof import('@preact/signals-core')>();
  return { ...signals, effect: (fn: () => void) => { const stop = signals.effect(fn); effects.stop.push(stop); return stop; } };
});

// every var a test sets is put back afterwards, so tests never leak into each other
const touched = new Set<string>();
const set = (path: string, value: unknown) => {
  touched.add(path);
  vars.set(path, value);
};
afterEach(() => {
  for (const stop of effects.stop.splice(0)) stop();
  for (const p of touched) vars.unset(p);
  touched.clear();
});

/** A small, quick proving track (about 25 tube radii across) with no forks or sections. */
const small = (mode = 'proving') => {
  set('game.mode', mode);
  set('gen.race.points', 10);
  set('gen.race.radius', 1000);
  set('gen.race.tubeRadius', 40);
  set('gen.race.spacing', 8);
  set('gen.race.forks', 0);
  set('gen.race.pitLane', false);
  set('gen.race.sections', 0);
};

/** A run with every gate pending and no beacon taken. */
const fresh = (c: ProvingCourse): ProvingState => ({
  timeLeft: 100,
  gates: new Int8Array(c.gates.length),
  beacons: new Uint8Array(c.beacons.length),
  hits: 0,
  misses: 0,
  collected: 0,
  result: null,
  score: 0,
});

const gateMeshes = (g: THREE.Group) => g.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.geometry instanceof THREE.TorusGeometry);
const beaconMesh = (g: THREE.Group) => g.children.find((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.geometry instanceof THREE.OctahedronGeometry);
/** Instance colour of each gate, by gate index (instances are grouped by gate radius). */
const gateColours = (g: THREE.Group, c: ProvingCourse) => {
  const out: string[] = new Array(c.gates.length);
  for (const m of gateMeshes(g)) {
    const r = (m.geometry as THREE.TorusGeometry).parameters.radius;
    const ids = c.gates.map((gt, k) => [gt, k] as const).filter(([gt]) => Math.round(gt.r * 100) / 100 === r).map(([, k]) => k);
    ids.forEach((k, j) => {
      const col = new THREE.Color();
      m.getColorAt(j, col);
      out[k] = '#' + col.getHexString();
    });
  }
  return out;
};

describe('vars', () => {
  it('generator params follow the vars, the seed and the ship radius; reverse gates are off by default', () => {
    set('gen.race.seed', 3);
    set('gen.proving.lead', 100);
    set('gen.proving.groupLength', 400);
    set('gen.proving.gates', 6);
    set('gen.proving.gateRadius', 12);
    set('gen.proving.gateRadiusMin', 6);
    set('gen.proving.offsetMin', 0.1);
    set('gen.proving.offsetMax', 0.5);
    set('gen.proving.rampStart', 0.2);
    set('gen.proving.rampEnd', 0.9);
    set('gen.proving.beacons', 2);
    set('gen.proving.beaconRadius', 4);
    set('ship.radius', 2);
    expect(provingParams.value).toEqual({
      seed: 3,
      lead: 100,
      groupLength: 400,
      gates: 6,
      gateRadius: 12,
      gateRadiusMin: 6,
      offsetMin: 0.1,
      offsetMax: 0.5,
      rampStart: 0.2,
      rampEnd: 0.9,
      beacons: 2,
      beaconRadius: 4,
      shipRadius: 2,
      patterns: ['slalom', 'spiral', 'pairs'],
    });
  });

  it('patterns can be switched on and off', () => {
    set('gen.proving.patterns.reverse', true);
    set('gen.proving.patterns.spiral', false);
    expect(provingParams.value.patterns).toEqual(['slalom', 'pairs', 'reverse']);
  });

  it('rules come from the vars, read fresh on each call', () => {
    expect(provingRules()).toEqual({ budget: 120, gateBonus: 1, missPenalty: 10, beaconBonus: 5, oobPenalty: 5, reverseWindow: 120, scoreTime: 10, scoreGate: 50, scoreBeacon: 25 });
    set('proving.budget', 60);
    set('proving.score.gate', 80);
    expect(provingRules()).toMatchObject({ budget: 60, scoreGate: 80 });
  });

  it('the ladder level starts at 1', () => {
    expect(provingLevel.value).toBe(1);
  });
});

describe('provingCourse', () => {
  it('is null outside proving mode', () => {
    for (const mode of ['free', 'race', 'gauntlet']) {
      small(mode);
      expect(provingCourse.value).toBeNull();
    }
  });

  it('is the generated course in proving mode', () => {
    small();
    expect(provingCourse.value).toEqual(generateProving(track.value, provingParams.value));
    expect(provingCourse.value!.gates.length).toBeGreaterThan(0);
  });
});

describe('createProvingScene', () => {
  it('adds one group, empty and hidden outside proving mode', () => {
    small('free');
    const scene = new THREE.Scene();
    const ps = createProvingScene(scene);
    expect(scene.children).toEqual([ps.group]);
    expect(ps.group.children).toHaveLength(0);
    ps.update(0, null);
    expect(ps.group.visible).toBe(false);
  });

  it('draws every gate once, as hoops of its own size placed on the track', () => {
    small();
    set('gen.proving.gateRadiusMin', 5);
    set('gen.proving.rampEnd', 1);
    const c = provingCourse.value!;
    const ps = createProvingScene(new THREE.Scene());
    const ms = gateMeshes(ps.group);
    expect(ms.length).toBeGreaterThan(1); // the ramp shrinks the gates
    expect(ms.reduce((n, m) => n + m.count, 0)).toBe(c.gates.length);
    expect(new Set(ms.map((m) => (m.geometry as THREE.TorusGeometry).parameters.radius)).size).toBe(ms.length);
    // the first gate of the smallest-radius group sits where the course says
    const m = ms[0];
    const r = (m.geometry as THREE.TorusGeometry).parameters.radius;
    const gt = c.gates.find((g) => Math.round(g.r * 100) / 100 === r)!;
    const mat = new THREE.Matrix4();
    m.getMatrixAt(0, mat);
    expect(new THREE.Vector3().setFromMatrixPosition(mat).distanceTo(pointOnTrack(track.value, gt.s, gt.x, gt.y, new THREE.Vector3()))).toBeLessThan(1e-3);
  });

  it('draws one beacon per course beacon, none when there are none', () => {
    small();
    const ps = createProvingScene(new THREE.Scene());
    expect(beaconMesh(ps.group)!.count).toBe(provingCourse.value!.beacons.length);
    set('gen.proving.beacons', 0);
    expect(beaconMesh(ps.group)).toBeUndefined();
  });

  it('colours gates pending, reverse, credited and missed', () => {
    small();
    set('gen.proving.patterns.reverse', true);
    set('gen.proving.gates', 5);
    for (const [p, c] of [['gate', '#102030'], ['reverse', '#405060'], ['hit', '#708090'], ['miss', '#a0b0c0']]) set(`render.proving.${p}`, c);
    const c = provingCourse.value!;
    const rev = c.gates.findIndex((g) => g.reverse);
    const plain = c.gates.findIndex((g, k) => !g.reverse && k > 1);
    expect(rev).toBeGreaterThanOrEqual(0);
    const ps = createProvingScene(new THREE.Scene());
    const st = fresh(c);
    st.gates[0] = 1;
    st.gates[1] = -1;
    ps.update(0, st);
    const got = gateColours(ps.group, c);
    expect(got[0]).toBe('#708090');
    expect(got[1]).toBe('#a0b0c0');
    expect(got[plain]).toBe('#102030');
    expect(got[rev]).toBe('#405060');
  });

  it('recolours when the run changes, and shows a fresh course before any run', () => {
    small();
    set('render.proving.gate', '#123456');
    set('render.proving.hit', '#00ff00');
    const c = provingCourse.value!;
    const ps = createProvingScene(new THREE.Scene());
    ps.update(0, null);
    expect(gateColours(ps.group, c)[0]).toBe('#123456');
    const st = fresh(c);
    st.gates[0] = 1;
    ps.update(0.1, st);
    expect(gateColours(ps.group, c)[0]).toBe('#00ff00');
  });

  it('glows gates and beacons by the glow var', () => {
    small();
    set('render.proving.glow', 2);
    set('render.proving.beacon', '#ff0000');
    const ps = createProvingScene(new THREE.Scene());
    ps.update(0, null);
    expect((gateMeshes(ps.group)[0].material as THREE.MeshBasicMaterial).color.toArray()).toEqual([2, 2, 2]);
    expect((beaconMesh(ps.group)!.material as THREE.MeshBasicMaterial).color.toArray()).toEqual([2, 0, 0]);
  });

  it('spins beacons over time and shrinks the taken ones to nothing', () => {
    small();
    set('gen.proving.beacons', 2);
    const c = provingCourse.value!;
    expect(c.beacons.length).toBeGreaterThan(1);
    const ps = createProvingScene(new THREE.Scene());
    const b = beaconMesh(ps.group)!;
    const at = (j: number) => {
      const m = new THREE.Matrix4();
      b.getMatrixAt(j, m);
      const p = new THREE.Vector3();
      const q = new THREE.Quaternion();
      const s = new THREE.Vector3();
      m.decompose(p, q, s);
      return { p, q, s };
    };
    const st = fresh(c);
    ps.update(0, st);
    const a0 = at(0);
    expect(a0.p.distanceTo(pointOnTrack(track.value, c.beacons[0].s, c.beacons[0].x, c.beacons[0].y, new THREE.Vector3()))).toBeLessThan(1e-3);
    expect(a0.s.x).toBeCloseTo(c.beacons[0].r * 0.6);
    expect(a0.s.y).toBeCloseTo(c.beacons[0].r * 0.6 * 1.4);
    ps.update(0.5, st);
    expect(at(0).q.angleTo(a0.q)).toBeGreaterThan(0.5);
    st.beacons[0] = 1;
    ps.update(0.5, st);
    // zero scale: the rotation/scale part of the matrix is all zeros
    const m = new THREE.Matrix4();
    b.getMatrixAt(0, m);
    expect(m.elements.slice(0, 12).every((x) => x === 0)).toBe(true);
    expect(at(1).s.x).toBeGreaterThan(0);
  });

  it('rebuilds on a new course and empties when leaving proving mode', () => {
    small();
    const ps = createProvingScene(new THREE.Scene());
    set('gen.proving.gates', 2);
    expect(gateMeshes(ps.group).reduce((n, m) => n + m.count, 0)).toBe(provingCourse.value!.gates.length);
    set('game.mode', 'race');
    expect(ps.group.children).toHaveLength(0);
    ps.update(0, null);
    expect(ps.group.visible).toBe(false);
  });
});

describe('nextGatePoint', () => {
  it('points at the first gate still pending', () => {
    small();
    const c = provingCourse.value!;
    const st = fresh(c);
    st.gates[0] = 1;
    st.gates[1] = -1;
    const out = new THREE.Vector3();
    expect(nextGatePoint(c, st, out)).toBe(out);
    const g = c.gates[2];
    expect(out.distanceTo(pointOnTrack(track.value, g.s, g.x, g.y, new THREE.Vector3()))).toBeLessThan(1e-6);
  });

  it('is null once every gate is flown', () => {
    small();
    const c = provingCourse.value!;
    const st = fresh(c);
    st.gates.fill(1);
    expect(nextGatePoint(c, st, new THREE.Vector3())).toBeNull();
  });
});
