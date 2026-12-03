import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { vars } from '../core/vars';
import { CHUNK_KINDS, generateGauntlet, generateHazards, pointOnTrack, type Shape } from '../gen/gauntlet';
import { track } from './race';
import { createGauntletScene, gauntlet, gauntletParams, hazardParams, nearMissDistance, shipRadius } from './gauntlet';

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

/** A small, quick track (about 25 tube radii across, as the var's description advises) with no forks or sections. */
const small = (mode: string) => {
  set('game.mode', mode);
  set('gen.race.points', 10);
  set('gen.race.radius', 1000);
  set('gen.race.tubeRadius', 40);
  set('gen.race.spacing', 8);
  set('gen.race.forks', 0);
  set('gen.race.pitLane', false);
  set('gen.race.sections', 0);
};
/** Only these gauntlet chunk kinds. */
const only = (...kinds: string[]) => {
  for (const k of CHUNK_KINDS) set(`gen.gauntlet.kinds.${k}`, kinds.includes(k));
};

const holders = (g: THREE.Group) => g.children.filter((c): c is THREE.Group => c instanceof THREE.Group);
const spinOf = (holder: THREE.Group) => holder.children[0] as THREE.Group;
/** Everything a frame can move in an obstacle: its spin, its parts' positions, any vertices rewritten each frame. */
const pose = (spin: THREE.Group) => {
  const parts = (spin.children as THREE.Mesh[]).flatMap((m) => [m.position.x, m.position.y, ...(m.frustumCulled ? [] : Array.from(m.geometry.getAttribute('position').array))]);
  return [spin.rotation.z, ...parts].map((x) => Math.round(x * 1e4));
};

describe('vars', () => {
  it('ship radius and near-miss distance have their defaults', () => {
    expect(shipRadius.value).toBe(1.5);
    expect(nearMissDistance.value).toBe(2.5);
  });

  it('gauntlet params follow the vars, the seed and the enabled kinds', () => {
    set('gen.race.seed', 7);
    set('gen.gauntlet.chunkLength', 180);
    set('gen.gauntlet.lead', 300);
    set('gen.gauntlet.rampStart', 0.2);
    set('gen.gauntlet.rampEnd', 0.8);
    set('gen.gauntlet.minClearance', 2.5);
    set('ship.radius', 2);
    set('gen.gauntlet.kinds.laser', false);
    set('gen.gauntlet.kinds.debris', false);
    expect(gauntletParams.value).toEqual({
      seed: 7,
      chunkLength: 180,
      lead: 300,
      rampStart: 0.2,
      rampEnd: 0.8,
      minClearance: 2.5,
      shipRadius: 2,
      kinds: ['ring', 'slalom', 'crusher', 'turbine'],
    });
  });

  it('race hazards: none outside race mode, the count from the var in it', () => {
    set('gen.race.hazards', 5);
    set('game.mode', 'gauntlet');
    expect(hazardParams.value.count).toBe(0);
    set('game.mode', 'race');
    expect(hazardParams.value.count).toBe(5);
  });

  it('race hazard kinds are read from the list, trimmed, dropping unknown ones', () => {
    set('gen.race.hazardKinds', ' laser , bogus,iris,,turbine ');
    set('gen.race.hazardDifficulty', 0.8);
    set('gen.gauntlet.minClearance', 3);
    expect(hazardParams.value).toMatchObject({ kinds: ['laser', 'iris', 'turbine'], difficulty: 0.8, minClearance: 3, shipRadius: 1.5 });
  });
});

describe('gauntlet layout', () => {
  it('is null in free flight, proving and a race without hazards', () => {
    for (const mode of ['free', 'proving', 'race']) {
      small(mode);
      expect(gauntlet.value).toBeNull();
    }
  });

  it('is the generated gauntlet in gauntlet mode', () => {
    small('gauntlet');
    expect(gauntlet.value).toEqual(generateGauntlet(track.value, gauntletParams.value));
    expect(gauntlet.value!.planes.length).toBeGreaterThan(0);
  });

  it('is the race hazards in race mode when there are any', () => {
    small('race');
    set('gen.race.hazards', 4);
    expect(gauntlet.value).toEqual(generateHazards(track.value, hazardParams.value));
    expect(gauntlet.value!.planes.length).toBeGreaterThan(0);
  });

  it('is null in race mode when no hazard kind is valid', () => {
    small('race');
    set('gen.race.hazards', 4);
    set('gen.race.hazardKinds', 'nonsense');
    expect(gauntlet.value).toBeNull();
  });
});

describe('createGauntletScene', () => {
  it('adds one group to the scene, empty outside gauntlet modes', () => {
    small('free');
    const scene = new THREE.Scene();
    const gs = createGauntletScene(scene);
    expect(scene.children).toEqual([gs.group]);
    expect(gs.group.children).toHaveLength(0);
    gs.update(0);
    expect(gs.group.visible).toBe(false);
  });

  it('builds a holder per obstacle, placed and oriented on the track', () => {
    small('gauntlet');
    only('ring', 'crusher', 'laser', 'turbine');
    const gs = createGauntletScene(new THREE.Scene());
    const gl = gauntlet.value!;
    const hs = holders(gs.group);
    expect(hs).toHaveLength(gl.planes.length);
    const t = track.value;
    gl.planes.forEach((pl, k) => {
      expect(hs[k].position.distanceTo(pointOnTrack(t, pl.s, 0, 0, new THREE.Vector3()))).toBeLessThan(1e-3);
      // local Z runs along the track
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(hs[k].quaternion);
      const i = Math.round((pl.s / t.length) * t.pos.length) % t.pos.length;
      expect(fwd.dot(t.tan[i])).toBeGreaterThan(0.95);
    });
    gs.update(0);
    expect(gs.group.visible).toBe(true);
  });

  it('draws every kind of plane with parts', () => {
    small('gauntlet');
    only('ring', 'slalom', 'crusher', 'laser', 'turbine');
    const gs = createGauntletScene(new THREE.Scene());
    const kinds = new Set<Shape['k']>();
    holders(gs.group).forEach((h, k) => {
      kinds.add(gauntlet.value!.planes[k].shape.k);
      expect(spinOf(h).children.length).toBeGreaterThan(0);
    });
    expect([...kinds].sort()).toEqual(['beams', 'blades', 'hole', 'slot']);
  });

  it('draws debris as one instanced mesh of rocks', () => {
    small('gauntlet');
    only('debris');
    const gs = createGauntletScene(new THREE.Scene());
    const rocks = gs.group.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh);
    expect(rocks).toHaveLength(1);
    expect(rocks[0].count).toBe(gauntlet.value!.rocks.length);
    const m = new THREE.Matrix4();
    rocks[0].getMatrixAt(0, m);
    const r = gauntlet.value!.rocks[0];
    const at = new THREE.Vector3().setFromMatrixPosition(m);
    expect(at.distanceTo(pointOnTrack(track.value, r.s, r.x, r.y, new THREE.Vector3()))).toBeLessThan(1e-3);
    expect(new THREE.Vector3().setFromMatrixScale(m).x).toBeCloseTo(r.r);
  });

  it('animates moving obstacles by sim time (hard end, where everything moves)', () => {
    small('gauntlet');
    only('ring', 'crusher', 'laser', 'turbine');
    set('gen.gauntlet.rampStart', 1);
    const gs = createGauntletScene(new THREE.Scene());
    gs.update(0);
    const before = holders(gs.group).map((h) => pose(spinOf(h)));
    gs.update(0.77);
    const after = holders(gs.group).map((h) => pose(spinOf(h)));
    before.forEach((b, k) => expect(after[k], `plane ${k} (${gauntlet.value!.planes[k].shape.k})`).not.toEqual(b));
    // and the same time gives the same pose
    gs.update(0);
    expect(holders(gs.group).map((h) => pose(spinOf(h)))).toEqual(before);
  });

  it('opens and shuts race irises, rewriting their petals', () => {
    small('race');
    set('gen.race.hazards', 3);
    set('gen.race.hazardKinds', 'iris');
    set('gen.race.hazardDifficulty', 1);
    const gs = createGauntletScene(new THREE.Scene());
    const hs = holders(gs.group);
    expect(hs.length).toBeGreaterThan(0);
    expect(gauntlet.value!.planes.every((p) => p.shape.k === 'iris')).toBe(true);
    gs.update(0);
    const before = hs.map((h) => pose(spinOf(h)));
    gs.update(1.3);
    hs.forEach((h, k) => expect(pose(spinOf(h))).not.toEqual(before[k]));
  });

  it('does not animate while hidden', () => {
    small('gauntlet');
    only('turbine');
    const gs = createGauntletScene(new THREE.Scene());
    const spin = spinOf(holders(gs.group)[0]);
    gs.update(0);
    const z0 = spin.rotation.z;
    set('game.mode', 'free');
    gs.update(5);
    expect(gs.group.visible).toBe(false);
    expect(spin.rotation.z).toBe(z0);
  });

  it('rebuilds when the layout changes, disposing the old meshes', () => {
    small('gauntlet');
    only('turbine');
    const gs = createGauntletScene(new THREE.Scene());
    const old = (spinOf(holders(gs.group)[0]).children[0] as THREE.Mesh).geometry;
    const dispose = vi.spyOn(old, 'dispose');
    set('gen.race.seed', 99);
    expect(dispose).toHaveBeenCalled();
    expect(holders(gs.group)).toHaveLength(gauntlet.value!.planes.length);
    set('game.mode', 'free');
    expect(gs.group.children).toHaveLength(0);
  });

  it('takes colours from the vars each frame; lasers glow brighter', () => {
    small('gauntlet');
    only('laser', 'turbine');
    set('render.gauntlet.color', '#ff0000');
    set('render.gauntlet.trim', '#00ff00');
    set('render.gauntlet.laser', '#0000ff');
    set('render.gauntlet.laserGlow', 3);
    const gs = createGauntletScene(new THREE.Scene());
    gs.update(0);
    const mats = new Set<THREE.MeshBasicMaterial>();
    gs.group.traverse((o) => {
      if (o instanceof THREE.Mesh) mats.add(o.material as THREE.MeshBasicMaterial);
    });
    const colours = [...mats].map((m) => m.color.toArray().map((x) => Math.round(x * 100) / 100).join(','));
    expect(colours).toContain('1,0,0');
    expect(colours).toContain('0,1,0');
    expect(colours).toContain('0,0,3');
  });
});
