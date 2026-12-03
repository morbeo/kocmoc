import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { Track } from '../gen/track';
import type { Problem } from '../gen/record';
import { createRecordScene } from './recording';

/** Segments round the tube, as drawn (one ring of vertices per sample). */
const RING = 24;
const GHOST = new THREE.Color('#7fe7ff');
const GOOD = new THREE.Color('#7cff6b');
const BAD = new THREE.Color('#ff3b3b');
const SECTION = new THREE.Color('#6bb7ff');
const YELLOW = new THREE.Color('#ffd23f');

/** The scene and the parts a test looks at. */
const build = (max?: number) => {
  const parent = new THREE.Object3D();
  const rec = createRecordScene(parent, max);
  const group = parent.children[0] as THREE.Group;
  const [tube, start, markers] = group.children as [THREE.Group, THREE.Mesh, THREE.Group];
  const geo = (tube.children[0] as THREE.Mesh).geometry;
  const pos = geo.getAttribute('position');
  const col = geo.getAttribute('color');
  return {
    parent,
    group,
    rec,
    tube,
    start,
    markers,
    /** rings drawn: segments between rings are what the draw range covers */
    drawnRings: () => (geo.drawRange.count === 0 ? 0 : geo.drawRange.count / (RING * 6) + 1),
    vertex: (ring: number, k: number) => new THREE.Vector3().fromBufferAttribute(pos, ring * RING + k),
    colour: (ring: number) => new THREE.Color().fromBufferAttribute(col as THREE.BufferAttribute, ring * RING),
    ringCentre: (ring: number) => {
      const c = new THREE.Vector3();
      for (let k = 0; k < RING; k++) c.add(new THREE.Vector3().fromBufferAttribute(pos, ring * RING + k));
      return c.divideScalar(RING);
    },
  };
};

const expectColour = (got: THREE.Color, want: THREE.Color) => {
  expect(got.r).toBeCloseTo(want.r, 5);
  expect(got.g).toBeCloseTo(want.g, 5);
  expect(got.b).toBeCloseTo(want.b, 5);
};

/** A straight track along +z, one sample every 10 m. */
const straight = (n: number, over: Partial<Track> = {}): Track => ({
  pos: Array.from({ length: n }, (_, i) => new THREE.Vector3(0, 0, i * 10)),
  tan: Array.from({ length: n }, () => new THREE.Vector3(0, 0, 1)),
  up: Array.from({ length: n }, () => new THREE.Vector3(0, 1, 0)),
  right: Array.from({ length: n }, () => new THREE.Vector3(-1, 0, 0)),
  s: Array.from({ length: n }, (_, i) => i * 10),
  length: n * 10,
  radius: 5,
  checkpoints: [0],
  attempts: 1,
  ...over,
});

/** stored as float32, so compared to a tolerance */
const near = (a: THREE.Color, b: THREE.Color) => Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) < 1e-5;

const problem = (i0: number, i1: number): Problem => ({ kind: 'tight', s0: i0 * 10, s1: i1 * 10, i0, i1 });

describe('createRecordScene', () => {
  it('hangs one group under the parent with nothing showing yet', () => {
    const s = build();
    expect(s.parent.children).toEqual([s.group]);
    expect(s.tube.visible).toBe(false);
    expect(s.start.visible).toBe(false);
    expect(s.markers.children).toHaveLength(0);
    expect(s.drawnRings()).toBe(0);
  });
});

describe('recording', () => {
  it('reset shows the (empty) tube and hides the start ring', () => {
    const s = build();
    s.rec.reset();
    expect(s.tube.visible).toBe(true);
    expect(s.start.visible).toBe(false);
    expect(s.drawnRings()).toBe(0);
  });

  it('draws nothing for the first sample: a ring needs a heading', () => {
    const s = build();
    s.rec.reset();
    s.rec.append(new THREE.Vector3(1, 2, 3), 4);
    expect(s.drawnRings()).toBe(0);
    expect(s.start.visible).toBe(false);
  });

  it('the second sample draws two rings and puts the start ring at the first sample, facing the heading', () => {
    const s = build();
    s.rec.reset();
    s.rec.append(new THREE.Vector3(0, 0, 0), 4);
    s.rec.append(new THREE.Vector3(10, 0, 0), 4);
    expect(s.drawnRings()).toBe(2);
    expect(s.start.visible).toBe(true);
    expect(s.start.position.toArray()).toEqual([0, 0, 0]);
    expect(s.start.scale.x).toBe(4);
    // the torus faces +z locally; its axis now points along the heading
    const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(s.start.quaternion);
    expect(axis.x).toBeCloseTo(1);
  });

  it('rings sit square to the heading, at the radius, in the ghost colour', () => {
    const s = build();
    s.rec.reset();
    s.rec.append(new THREE.Vector3(0, 0, 0), 3);
    s.rec.append(new THREE.Vector3(0, 0, 10), 3);
    s.rec.append(new THREE.Vector3(0, 0, 20), 3);
    for (const [ring, z] of [[0, 0], [1, 10], [2, 20]]) {
      expect(s.ringCentre(ring).distanceTo(new THREE.Vector3(0, 0, z))).toBeLessThan(1e-4);
      for (let k = 0; k < RING; k += 5) {
        const v = s.vertex(ring, k);
        expect(v.z).toBeCloseTo(z, 4);
        expect(Math.hypot(v.x, v.y)).toBeCloseTo(3, 4);
      }
      expectColour(s.colour(ring), GHOST);
    }
  });

  it('keeps rings square when flying straight up, where the last up is no help', () => {
    const s = build();
    s.rec.reset();
    s.rec.append(new THREE.Vector3(0, 0, 0), 2);
    s.rec.append(new THREE.Vector3(0, 10, 0), 2);
    for (let k = 0; k < RING; k++) {
      const v = s.vertex(1, k);
      expect(Number.isFinite(v.x) && Number.isFinite(v.z)).toBe(true);
      expect(v.y).toBeCloseTo(10, 4);
      expect(Math.hypot(v.x, v.z)).toBeCloseTo(2, 4);
    }
  });

  it('copies samples, so moving the caller’s vector later changes nothing', () => {
    const s = build();
    s.rec.reset();
    const p = new THREE.Vector3(0, 0, 0);
    s.rec.append(p, 1);
    p.set(100, 100, 100);
    s.rec.append(new THREE.Vector3(0, 0, 10), 1);
    expect(s.start.position.toArray()).toEqual([0, 0, 0]);
  });

  it('stops at `max` samples', () => {
    const s = build(3);
    s.rec.reset();
    for (let i = 0; i < 6; i++) s.rec.append(new THREE.Vector3(0, 0, i * 10), 1);
    expect(s.drawnRings()).toBe(3);
  });

  it('truncate drops the tail (undo) and never grows the recording', () => {
    const s = build();
    s.rec.reset();
    for (let i = 0; i < 5; i++) s.rec.append(new THREE.Vector3(0, 0, i * 10), 1);
    s.rec.truncate(3);
    expect(s.drawnRings()).toBe(3);
    s.rec.truncate(10);
    expect(s.drawnRings()).toBe(3);
    // the next sample continues from the kept ones
    s.rec.append(new THREE.Vector3(0, 0, 30), 1);
    expect(s.drawnRings()).toBe(4);
    expect(s.ringCentre(3).z).toBeCloseTo(30, 4);
  });

  it('reset starts over after a recording', () => {
    const s = build();
    s.rec.reset();
    for (let i = 0; i < 4; i++) s.rec.append(new THREE.Vector3(0, 0, i * 10), 1);
    s.rec.reset();
    expect(s.drawnRings()).toBe(0);
    expect(s.start.visible).toBe(false);
  });

  it('closable lights the start ring green, and back to yellow', () => {
    const s = build();
    const mat = s.start.material as THREE.MeshBasicMaterial;
    s.rec.closable(true);
    expectColour(mat.color, GOOD);
    s.rec.closable(false);
    expectColour(mat.color, YELLOW);
  });
});

describe('showTrack', () => {
  it('draws a closed track with one extra ring back to the start, green where it passes', () => {
    const s = build();
    s.rec.showTrack(straight(6), []);
    expect(s.drawnRings()).toBe(7);
    expect(s.tube.visible).toBe(true);
    expect(s.start.visible).toBe(false);
    expect(s.ringCentre(6).distanceTo(new THREE.Vector3(0, 0, 0))).toBeLessThan(1e-4);
    for (let i = 0; i < 7; i++) expectColour(s.colour(i), GOOD);
    expect(Math.hypot(s.vertex(2, 0).x, s.vertex(2, 0).y)).toBeCloseTo(5, 4);
  });

  it('draws an open track end to end, without the closing ring', () => {
    const s = build();
    s.rec.showTrack(straight(6, { closed: false }), []);
    expect(s.drawnRings()).toBe(6);
  });

  it('paints the failing stretches red, the closing ring too when the start fails', () => {
    const s = build();
    s.rec.showTrack(straight(6), [problem(0, 0), problem(3, 4)]);
    expect([0, 1, 2, 3, 4, 5, 6].map((i) => near(s.colour(i), BAD))).toEqual([true, false, false, true, true, false, true]);
  });

  it('ignores problem samples past the end', () => {
    const s = build();
    s.rec.showTrack(straight(4), [problem(2, 99)]);
    expect(s.drawnRings()).toBe(5);
    expect(near(s.colour(3), BAD)).toBe(true);
  });

  it('draws shaped sections with their own walls in blue; red still wins', () => {
    const s = build();
    const shape = { wall: (_i: number, a: number) => 8 + Math.cos(a), on: (i: number) => i === 1 || i === 2 };
    s.rec.showTrack(straight(5), [problem(2, 2)], shape);
    expectColour(s.colour(0), GOOD);
    expectColour(s.colour(1), SECTION);
    expectColour(s.colour(2), BAD);
    // angle 0 is the first vertex: wall 9
    expect(Math.hypot(s.vertex(1, 0).x, s.vertex(1, 0).y)).toBeCloseTo(9, 4);
    expect(Math.hypot(s.vertex(0, 0).x, s.vertex(0, 0).y)).toBeCloseTo(5, 4);
  });

  it('uses the per-sample radius where the track has one', () => {
    const s = build();
    s.rec.showTrack(straight(3, { rad: [2, 4, 6] }), []);
    expect(Math.hypot(s.vertex(1, 0).x, s.vertex(1, 0).y)).toBeCloseTo(4, 4);
    expect(Math.hypot(s.vertex(2, 6).x, s.vertex(2, 6).y)).toBeCloseTo(6, 4);
  });

  it('shows no more than `max` samples', () => {
    const s = build(4);
    s.rec.showTrack(straight(10, { closed: false }), []);
    expect(s.drawnRings()).toBe(4);
  });

  it('a recording after it starts from scratch', () => {
    const s = build();
    s.rec.showTrack(straight(6), []);
    s.rec.append(new THREE.Vector3(0, 0, 0), 1);
    s.rec.append(new THREE.Vector3(0, 0, 10), 1);
    expect(s.drawnRings()).toBe(2);
  });

  it('hide hides the tube and the start ring', () => {
    const s = build();
    s.rec.reset();
    s.rec.append(new THREE.Vector3(0, 0, 0), 1);
    s.rec.append(new THREE.Vector3(0, 0, 10), 1);
    s.rec.hide();
    expect(s.tube.visible).toBe(false);
    expect(s.start.visible).toBe(false);
  });
});

describe('mark', () => {
  it('puts a red ring in the middle of each failing stretch, a little wider than the tube', () => {
    const s = build();
    s.rec.mark(straight(10), [problem(1, 3), problem(6, 7)]);
    expect(s.rec.marked).toBe(2);
    const [a, b] = s.markers.children as THREE.Mesh[];
    expect(a.position.z).toBe(20);
    expect(b.position.z).toBe(70); // (6 + 7) / 2 rounds up
    expect(a.scale.x).toBeCloseTo(5.25);
    expectColour((a.material as THREE.MeshBasicMaterial).color, BAD);
  });

  it('replaces the old markers, and a null track clears them', () => {
    const s = build();
    s.rec.mark(straight(10), [problem(1, 3), problem(6, 7)]);
    s.rec.mark(straight(10), [problem(4, 4)]);
    expect(s.rec.marked).toBe(1);
    s.rec.mark(null, [problem(4, 4)]);
    expect(s.rec.marked).toBe(0);
  });
});
