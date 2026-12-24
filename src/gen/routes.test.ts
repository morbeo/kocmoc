import { describe, it, expect } from 'vitest';
import { Vector3 } from 'three';
import { generateTrack, nearestOnTrack, type RaceGenParams, type Track } from './track';
import {
  addRoutes,
  branchFrom,
  BRANCH_STYLES,
  courseFrame,
  defaultRoutes,
  drawBulge,
  forkAhead,
  inBand,
  KIND_STYLES,
  locate,
  nearestOnPath,
  newRouteState,
  pickStyle,
  plainShape,
  routeS,
  spanFor,
  styleOf,
  thetaAt,
  type Branch,
  type BranchStyle,
  type RouteParams,
} from './routes';
import { rng } from '../core/rng';

const gen = (seed: number): RaceGenParams => ({ seed, points: 12, radius: 1000, wobble: 0.35, height: 250, twist: 0, twistNoise: 0.5, tubeRadius: 40, spacing: 4, checkpoints: 8 });
const routes = (seed: number, more: Partial<RouteParams> = {}): RouteParams => ({ ...defaultRoutes, seed, ...more });
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
const tracks: Track[] = SEEDS.map((seed) => addRoutes(generateTrack(gen(seed)), routes(seed)));

describe('addRoutes', () => {
  it('leaves the track alone with no forks and no pit lane', () => {
    const t = generateTrack(gen(1));
    expect(addRoutes(t, routes(1, { forks: 0, pitLane: false }))).toBe(t);
  });

  it('is deterministic per seed', () => {
    const again = addRoutes(generateTrack(gen(3)), routes(3));
    const t = tracks[2];
    expect(again.branches!.map((b) => [b.kind, b.s0, b.s1])).toEqual(t.branches!.map((b) => [b.kind, b.s0, b.s1]));
  });

  it('fits forks on every track, always with a way to cut a corner', () => {
    for (const t of tracks) {
      const kinds = t.branches!.map((b) => b.kind);
      expect(kinds.filter((k) => k !== 'pit').length).toBeGreaterThanOrEqual(2);
      expect(kinds.some((k) => k === 'shortcut' || k === 'hidden')).toBe(true);
    }
    // across seeds every kind shows up
    const all = new Set(tracks.flatMap((t) => t.branches!.map((b) => b.kind)));
    expect([...all].sort()).toEqual(['hidden', 'long', 'pit', 'shortcut', 'split']);
  });

  it('branches leave and rejoin the loop seamlessly: same point, heading and up at both ends', () => {
    const p = new Vector3();
    const f = new Vector3();
    const u = new Vector3();
    for (const t of tracks) {
      for (const b of t.branches!) {
        const n = b.pos.length - 1;
        courseFrame(t, b.s0, -1, 0, 0, p, f, u);
        expect(b.pos[0].distanceTo(p)).toBeLessThan(0.5);
        expect(b.tan[0].dot(f)).toBeGreaterThan(0.999);
        expect(b.up[0].dot(u)).toBeGreaterThan(0.99);
        courseFrame(t, b.s1, -1, 0, 0, p, f, u);
        expect(b.pos[n].distanceTo(p)).toBeLessThan(4);
        expect(b.tan[n].dot(f)).toBeGreaterThan(0.99);
        expect(b.up[n].dot(u)).toBeGreaterThan(0.99);
        // the tube is the loop's size at the mouths and its own in the middle (narrowed or widened by its pinch)
        expect(b.rad[0]).toBeCloseTo(t.radius);
        expect(b.rad[Math.floor(n / 2)]).toBeCloseTo(b.radius * b.shape.pinch, 0);
        expect(b.s1).toBeGreaterThan(b.s0);
        expect(b.s0).toBeGreaterThan(0);
        expect(b.s1).toBeLessThan(t.length);
      }
    }
  });

  it('shortcuts are shorter than the loop they cut, long ways longer, and the pit lane ends before the line', () => {
    for (const t of tracks) {
      for (const b of t.branches!) {
        if (b.kind === 'shortcut' || b.kind === 'hidden') expect(b.length).toBeLessThan(b.s1 - b.s0);
        if (b.kind === 'long') expect(b.length).toBeGreaterThan(b.s1 - b.s0);
        if (b.kind === 'pit') expect(t.length - b.s1).toBeLessThan(t.radius * 8);
        if (b.kind !== 'pit') expect(inBand(b.kind, b.save, defaultRoutes)).toBe(true);
      }
    }
  });

  it('once clear of the loop a branch stays clear until it merges, and keeps away from the rest of the loop', () => {
    for (const t of tracks) {
      const R = t.radius;
      for (const b of t.branches!) {
        expect(b.open0).toBeGreaterThan(0);
        expect(b.open1).toBeLessThan(b.length);
        expect(b.open1 - b.open0).toBeGreaterThan(b.length * 0.3);
        for (let k = 0; k < b.pos.length; k += 3) {
          const near = nearestOnTrack(t, b.pos[k]);
          if (b.s[k] > b.open0 && b.s[k] < b.open1) expect(near.dist).toBeGreaterThan(R + b.rad[k]);
        }
      }
    }
  });

  it('forks do not overlap, and checkpoints sit only where every route runs together', () => {
    for (const t of tracks) {
      const bs = t.branches!;
      for (let k = 1; k < bs.length; k++) expect(bs[k].s0).toBeGreaterThan(bs[k - 1].s1);
      expect(t.checkpoints[0]).toBe(0);
      for (let k = 1; k < t.checkpoints.length; k++) {
        const s = t.checkpoints[k];
        expect(s).toBeGreaterThan(t.checkpoints[k - 1]);
        for (const b of bs) expect(s < b.s0 || s > b.s1).toBe(true);
      }
      expect(t.checkpoints.length).toBeGreaterThanOrEqual(5);
    }
  });

  // two seeds, not all of SEEDS: a strict band makes addRoutes search hard for forks that fit (~0.5 s plain,
  // ~4 s under coverage; all eight took ~15 s, more on slow CI runners). Seed 2 keeps none, seed 3 keeps 2 of 3.
  it('a generous band keeps more forks than a strict one', { timeout: 30_000 }, () => {
    const count = (p: Partial<RouteParams>) => [2, 3].reduce((x, seed) => x + (addRoutes(generateTrack(gen(seed)), routes(seed, p)).branches?.length ?? 0), 0);
    expect(count({ saveMin: 0.5, saveMax: 0.6, costMax: 0.01, pitLane: false })).toBeLessThan(count({ pitLane: false }));
  });
});

describe('locate', () => {
  const t = tracks[0];
  const bs = t.branches!;
  const k = bs.findIndex((b) => b.kind === 'shortcut' || b.kind === 'hidden');
  const b = bs[k];

  it('finds the branch in the middle of a fork, with progress mapped back to the loop', () => {
    const mid = Math.floor(b.pos.length / 2);
    const p = b.pos[mid].clone();
    const st = newRouteState(t, p);
    st.route = k; // flying it already
    const out = { index: 0, t: 0, s: 0, point: new Vector3(), dist: 0 };
    locate(t, p, st, out);
    expect(st.route).toBe(k);
    expect(out.dist).toBeLessThan(0.5);
    expect(out.s).toBeCloseTo(routeS(b, b.s[mid]), 0);
    expect(st.radius).toBeCloseTo(b.rad[mid], 0);
  });

  it('switches into the branch only once the ship is out of the loop\'s tube, and back after the merge', () => {
    const st = newRouteState(t, b.pos[0]);
    const out = { index: 0, t: 0, s: 0, point: new Vector3(), dist: 0 };
    const seen: number[] = [];
    let prev = -Infinity;
    let back = false;
    for (let i = 0; i < b.pos.length; i++) {
      locate(t, b.pos[i], st, out, 1.5);
      if (seen[seen.length - 1] !== st.route) seen.push(st.route);
      // progress never runs backwards by more than a hair
      expect(out.s).toBeGreaterThan(prev - 1);
      prev = out.s;
    }
    // past the merge, along the loop
    for (let s = b.s1; s < b.s1 + 200; s += 4) {
      const p = courseFrame(t, s, -1, 0, 0, new Vector3());
      locate(t, p, st, out, 1.5);
      back ||= st.route === -1;
    }
    expect(seen).toEqual([-1, k]);
    expect(back).toBe(true);
  });

  it('staying on the main line through a fork never switches route', () => {
    const st = newRouteState(t, courseFrame(t, b.s0 - 50, -1, 0, 0, new Vector3()));
    const out = { index: 0, t: 0, s: 0, point: new Vector3(), dist: 0 };
    for (let s = b.s0 - 50; s < b.s1 + 50; s += 4) {
      locate(t, courseFrame(t, s, -1, 0, 0, new Vector3()), st, out, 1.5);
      expect(st.route).toBe(-1);
      expect(out.s).toBeCloseTo(s, -1);
    }
  });

  it('outside every tube, the nearest wall wins', () => {
    const mid = Math.floor(b.pos.length / 2);
    // just outside the branch wall, far from the loop
    const p = b.pos[mid].clone().addScaledVector(b.right[mid], b.rad[mid] + 3);
    const st = newRouteState(t, p);
    const out = { index: 0, t: 0, s: 0, point: new Vector3(), dist: 0 };
    locate(t, p, st, out);
    expect(st.route).toBe(k);
    expect(out.dist).toBeGreaterThan(b.rad[mid]);
  });
});

describe('helpers', () => {
  const t = tracks[0];
  const b = t.branches![0];
  it('routeS maps the ends of a branch to its fork and merge', () => {
    expect(routeS(b, 0)).toBe(b.s0);
    expect(routeS(b, b.length)).toBeCloseTo(b.s1);
    expect(routeS(b, -5)).toBe(b.s0);
  });
  it('nearestOnPath finds a branch sample', () => {
    const n = nearestOnPath(b, b.pos[10]);
    expect(n.dist).toBeLessThan(1e-6);
    expect(n.s).toBeCloseTo(b.s[10]);
  });
  it('courseFrame follows the branch inside the fork and the loop outside it', () => {
    const p = new Vector3();
    courseFrame(t, (b.s0 + b.s1) / 2, 0, 0, 0, p);
    expect(nearestOnPath(b, p).dist).toBeLessThan(1);
    courseFrame(t, b.s1 + 100, 0, 0, 0, p);
    expect(nearestOnTrack(t, p).dist).toBeLessThan(1);
  });
  it('forkAhead names the marked fork coming up', () => {
    expect(forkAhead(t, b.s0 - 100, 450)).toBe(b);
    expect(forkAhead(t, b.s0 - 1000, 450)).not.toBe(b);
    expect(forkAhead(t, b.s1, 450)).not.toBe(b);
  });
});

describe('branch styles', () => {
  const t = generateTrack(gen(1));
  const R = t.radius;
  /** the fork's main-track frame at a fraction `u` of the way along */
  const frameAt = (b: Branch, u: number) => {
    const p = new Vector3();
    const f = new Vector3();
    const up = new Vector3();
    courseFrame(t, b.s0 + u * (b.s1 - b.s0), -1, 0, 0, p, f, up);
    return { p, up, right: new Vector3().crossVectors(f, up).normalize() };
  };
  /** where the branch sits around the loop `u` of the way along: angle from right towards up, and distance */
  const around = (b: Branch, u: number) => {
    const k = Math.round(u * (b.pos.length - 1));
    const { p, up, right } = frameAt(b, u);
    const d = b.pos[k].clone().sub(p);
    return { angle: Math.atan2(d.dot(up), d.dot(right)), dist: d.length(), lift: d.dot(up) };
  };
  // a gentle stretch of the test track to lay hand-made branches on
  const S0 = 1200;

  it('across seeds the generator lays branches in most styles, not just side-by-side lanes', () => {
    const styles = tracks.flatMap((x) => x.branches!.filter((b) => b.kind !== 'pit').map((b) => b.style));
    expect(new Set(styles).size).toBeGreaterThanOrEqual(4);
    expect(styles.filter((x) => x === 'lane').length).toBeLessThan(styles.length / 2);
    // and a track mixes them: no track repeats one style on every fork
    for (const x of tracks) {
      const own = x.branches!.filter((b) => b.kind !== 'pit').map((b) => b.style);
      if (own.length > 1) expect(new Set(own).size).toBeGreaterThan(1);
    }
  });

  it('every generated branch keeps its kind\'s styles, and the pit lane stays a lane', () => {
    for (const x of tracks) for (const b of x.branches!) expect(KIND_STYLES[b.kind]).toContain(b.style);
    for (const x of tracks) for (const b of x.branches!.filter((y) => y.kind === 'pit')) expect(b.style).toBe('lane');
  });

  it('a climb rises well above the loop and a dive drops well below it', () => {
    const climb = branchFrom('split', t, S0, 1200, Math.PI / 2, R * 4, undefined, { smooth: 1 });
    const dive = branchFrom('split', t, S0, 1200, -Math.PI / 2, R * 4, undefined, { smooth: 1 });
    expect(climb.style).toBe('climb');
    expect(dive.style).toBe('dive');
    expect(around(climb, 0.5).lift).toBeGreaterThan(R * 3);
    expect(around(dive, 0.5).lift).toBeLessThan(-R * 3);
  });

  it('a crossover leaves on one side, passes over the loop, and rejoins from the other', () => {
    const b = branchFrom('long', t, S0, 1800, 0, R * 3, undefined, { twist: Math.PI, smooth: 1 });
    expect(b.style).toBe('cross');
    const a = around(b, 0.2);
    const m = around(b, 0.5);
    const z = around(b, 0.8);
    expect(Math.cos(a.angle)).toBeGreaterThan(0.7); // right
    expect(Math.sin(m.angle)).toBeGreaterThan(0.7); // above
    expect(Math.cos(z.angle)).toBeLessThan(-0.7); // left
    // clear of the loop's tube all the way over
    for (const u of [0.3, 0.4, 0.5, 0.6, 0.7]) expect(around(b, u).dist).toBeGreaterThan(R + b.radius);
  });

  it('a corkscrew winds once right round the loop', () => {
    const b = branchFrom('long', t, S0, 2200, 0, R * 2.5, undefined, { twist: -2 * Math.PI, smooth: 1 });
    expect(b.style).toBe('corkscrew');
    // unwrap the angle along the branch: a full turn, the way it was asked
    let turned = 0;
    let last = around(b, 0.15).angle;
    for (let u = 0.16; u <= 0.85; u += 0.01) {
      const a = around(b, u).angle;
      turned += Math.atan2(Math.sin(a - last), Math.cos(a - last));
      last = a;
    }
    expect(turned).toBeLessThan(-Math.PI * 1.5);
  });

  it('a weave swings across its bulge in S-bends, and back on line at both mouths', () => {
    const plain = branchFrom('split', t, S0, 1200, 0, R * 2.5);
    const b = branchFrom('split', t, S0, 1200, 0, R * 2.5, undefined, { weave: R * 2, waves: 1 });
    expect(b.style).toBe('weave');
    const lifts = [0.25, 0.75].map((u) => around(b, u).lift - around(plain, u).lift);
    expect(lifts[0]).toBeGreaterThan(R * 0.6);
    expect(lifts[1]).toBeLessThan(-R * 0.6);
    expect(b.pos[0].distanceTo(plain.pos[0])).toBeLessThan(1e-6);
    expect(b.pos[b.pos.length - 1].distanceTo(plain.pos[plain.pos.length - 1])).toBeLessThan(0.5);
  });

  it('a pinch narrows the middle into a neck or swells it into a chamber, leaving the mouths alone', () => {
    const neck = branchFrom('hidden', t, S0, 1000, 0, R, undefined, { pinch: 0.6 });
    const room = branchFrom('long', t, S0, 1000, 0, R * 4, undefined, { pinch: 1.5 });
    const mid = (b: Branch) => b.rad[Math.floor(b.rad.length / 2)];
    expect(mid(neck)).toBeCloseTo(neck.radius * 0.6, 0);
    expect(mid(room)).toBeCloseTo(room.radius * 1.5, 0);
    expect(neck.rad[0]).toBeCloseTo(R);
    expect(room.rad[room.rad.length - 1]).toBeCloseTo(R, 0);
  });

  it('a plain lane with no smoothing is the shape hand-made files always had', () => {
    const b = branchFrom('split', t, S0, 900, 0.4, R * 2);
    expect(b.shape).toEqual(plainShape);
    expect(b.style).toBe('lane');
    // offset straight out along the loop's own frame in the flat middle
    const { p, up, right } = frameAt(b, 0.5);
    const want = p.addScaledVector(right, Math.cos(0.4) * R * 2).addScaledVector(up, Math.sin(0.4) * R * 2);
    expect(nearestOnPath(b, want).dist).toBeLessThan(2);
  });

  it('styleOf names a hand-made shape', () => {
    expect(styleOf(0, plainShape)).toBe('lane');
    expect(styleOf(1.5, plainShape)).toBe('climb');
    expect(styleOf(-1.5, plainShape)).toBe('dive');
    expect(styleOf(0, { ...plainShape, twist: Math.PI })).toBe('cross');
    expect(styleOf(0, { ...plainShape, twist: -2 * Math.PI })).toBe('corkscrew');
    expect(styleOf(0, { ...plainShape, weave: 30 })).toBe('weave');
  });

  it('thetaAt turns the bulge by its twist, easing in and out, and holds still without one', () => {
    const sh = { ...plainShape, twist: Math.PI };
    expect(thetaAt(0.3, sh, 0)).toBeCloseTo(0.3);
    expect(thetaAt(0.3, sh, 1)).toBeCloseTo(0.3 + Math.PI);
    expect(thetaAt(0.3, sh, 0.5)).toBeCloseTo(0.3 + Math.PI / 2);
    // with a flat-topped bulge it turns only while mostly out
    expect(thetaAt(0, sh, 0.1, 0.4)).toBeCloseTo(0);
    expect(thetaAt(0, sh, 0.9, 0.4)).toBeCloseTo(Math.PI);
    expect(thetaAt(0.3, plainShape, 0.7)).toBe(0.3);
  });

  it('spanFor asks for more room the further out, the more twist and the more weave', () => {
    const base = spanFor('split', R * 2, plainShape, R * 4);
    expect(spanFor('split', R * 4, plainShape, R * 4)).toBeGreaterThan(base);
    expect(spanFor('split', R * 2, { ...plainShape, twist: Math.PI }, R * 4)).toBeGreaterThan(base);
    expect(spanFor('split', R * 2, { ...plainShape, weave: R }, R * 4)).toBeGreaterThan(base);
    expect(spanFor('split', R * 2, plainShape, R * 8)).toBeGreaterThan(base);
    // the long way's rise and fall is gentler than a split's quick step out
    expect(spanFor('long', R * 2, plainShape, R * 4)).toBeLessThan(base);
  });

  it('pickStyle prefers styles the track has not used, falls back to all of them, and keeps the pit a lane', () => {
    const rand = rng(4);
    const used = new Set<BranchStyle>(['climb', 'dive', 'wide', 'cross']);
    for (let k = 0; k < 30; k++) expect(['corkscrew', 'weave']).toContain(pickStyle('long', used, false, rand));
    const all = new Set<BranchStyle>(KIND_STYLES.split.filter((x) => x !== 'lane'));
    for (let k = 0; k < 30; k++) expect(pickStyle('split', all, false, rand)).not.toBe('lane');
    const plain = new Set(Array.from({ length: 60 }, () => pickStyle('split', all, true, rand)));
    expect(plain.has('lane')).toBe(true);
    expect(pickStyle('pit', new Set(), false, rand)).toBe('lane');
    // a corner cut may be a plain sideways cut from the start
    expect(new Set(Array.from({ length: 60 }, () => pickStyle('shortcut', new Set(), false, rand))).has('lane')).toBe(true);
  });

  it('drawBulge gives each style its shape', () => {
    const rand = rng(9);
    for (const style of BRANCH_STYLES) {
      for (let k = 0; k < 10; k++) {
        const kind = style === 'corkscrew' || style === 'cross' ? 'long' : 'split';
        const d = drawBulge(kind, style, R, rand);
        expect(d.shape.smooth).toBe(style === 'lane' ? 0 : 1);
        if (style === 'climb') expect(Math.sin(d.theta)).toBeGreaterThan(0.9);
        if (style === 'dive') expect(Math.sin(d.theta)).toBeLessThan(-0.9);
        if (style === 'cross') expect(Math.abs(d.shape.twist)).toBeCloseTo(Math.PI);
        if (style === 'corkscrew') expect(Math.abs(d.shape.twist)).toBeCloseTo(2 * Math.PI);
        if (style === 'weave') expect(d.shape.weave).toBeGreaterThan(R);
        if (style === 'wide') expect(d.amp).toBeGreaterThan(R * 3);
        // every bulge is clear of the loop's tube at full stretch
        if (style !== 'weave' && style !== 'lane') expect(d.amp).toBeGreaterThan(R * 1.06 + R * 0.8);
      }
    }
    // a pit lane never pinches
    for (let k = 0; k < 20; k++) expect(drawBulge('pit', 'lane', R, rand).shape.pinch).toBe(1);
  });
});
