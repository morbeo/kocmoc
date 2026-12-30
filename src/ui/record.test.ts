import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { vars } from '../core/vars';
import { serializeTrackDoc, type TrackDoc } from '../gen/trackDoc';
import type { Track } from '../gen/track';
import type { ShipState } from '../sim/ship';
import { gameMode } from '../world/race';
import { saveTrack } from '../world/library';
import { loadTrackDoc } from '../world/trackFile';
import { createRecording, type RecordHost } from './record';

vi.mock('../world/library', () => ({ saveTrack: vi.fn(() => Promise.resolve('id')) }));
vi.mock('../world/trackFile', () => ({ loadTrackDoc: vi.fn() }));

// --- a fake page: listeners recorded by type, fired with plain event objects
type Handler = (e: never) => void;
const fakeTarget = () => {
  const on = new Map<string, Handler[]>();
  return {
    addEventListener: (type: string, fn: Handler) => on.set(type, [...(on.get(type) ?? []), fn]),
    fire(type: string, e: Record<string, unknown> = {}) {
      for (const fn of on.get(type) ?? []) fn(e as never);
    },
  };
};
const fakeElement = (tagName: string) => {
  const msg = { textContent: '' };
  const self = { ...fakeTarget(), tagName, id: '', hidden: false, innerHTML: '', href: '', download: '', click: vi.fn(), msg, querySelector: (sel: string) => (sel === '.rp-msg' && /class="rp-msg"/.test(self.innerHTML) ? msg : null) };
  return self;
};
type El = ReturnType<typeof fakeElement>;
const created: El[] = [];
const win = fakeTarget();
const doc = {
  pointerLockElement: null as unknown,
  exitPointerLock: vi.fn(),
  body: { append: vi.fn() },
  createElement: (tag: string) => {
    const el = fakeElement(tag);
    created.push(el);
    return el;
  },
};

// --- the host: the scene is a set of spies, the ship a position and a heading
const scene = { reset: vi.fn(), append: vi.fn(), truncate: vi.fn(), closable: vi.fn(), showTrack: vi.fn(), hide: vi.fn(), mark: vi.fn(), marked: 0 };
const ship = { pos: new Vector3(), quat: new Quaternion() };
const flownTrack = {} as Track;
const keys = { record: { value: 'KeyJ' }, wider: { value: 'BracketRight' }, narrower: { value: 'BracketLeft' }, pause: { value: 'KeyP' }, undo: { value: 'KeyU' } };
const host = {
  scene,
  ship: () => ship as unknown as ShipState,
  respawn: vi.fn(),
  track: () => flownTrack,
  keys,
} satisfies RecordHost;
const edit = vi.fn();
const leaving = vi.fn();
const camPos = { pos: new Vector3(7, 8, 9), quat: new Quaternion() };

let appended: unknown[] = [];
let rec: ReturnType<typeof createRecording>;
let hud: El;
let panel: El;
const hostWith = (extra: Partial<RecordHost> = {}) => ({ ...host, ...extra });

beforeAll(() => {
  vi.stubGlobal('document', doc);
  vi.stubGlobal('addEventListener', win.addEventListener);
  rec = createRecording(hostWith({ edit, leaving, camera: () => camPos }));
  [hud, panel] = created;
  appended = doc.body.append.mock.calls[0];
});

let snap: ReturnType<typeof vars.snapshot>;
beforeEach(() => {
  snap = vars.snapshot();
});
afterEach(() => {
  // leave whatever state a test ended in
  const state = (): string => rec.state;
  if (state() !== 'idle') {
    if (state() === 'recording') rec.act('finish');
    panel.fire('click', clickOn('discard'));
    if (state() !== 'idle') panel.fire('click', clickOn('discard'));
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  vars.restore(snap, false);
  vi.clearAllMocks();
  doc.pointerLockElement = null;
  ship.pos.set(0, 0, 0);
  ship.quat.identity();
});

const set = (path: string, after: unknown) => vars.change([{ layer: 'user', path, before: vars.layerValue('user', path), after }], false);
function clickOn(a: string) {
  const target = { blur: vi.fn(), closest: () => ({ dataset: { a }, blur: vi.fn() }) };
  return { target };
}
const hudClick = (a: string) => hud.fire('click', clickOn(a));
const panelClick = (a: string) => panel.fire('click', clickOn(a));
/** Fly a circle of radius R round the origin, from angle 0 to `turns` of a full turn, a frame per `dm` metres. */
function fly(R = 150, turns = 1, dm = 4, who = rec) {
  const n = Math.ceil((2 * Math.PI * R * turns) / dm);
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * turns * Math.PI * 2;
    ship.pos.set(Math.cos(a) * R, 0, Math.sin(a) * R);
    who.frame();
  }
}
const record = () => {
  set('game.mode', 'free');
  rec.start();
};

describe('starting', () => {
  it('builds a hidden HUD and panel on the page', () => {
    expect(created.map((e) => e.id)).toEqual(['rec-hud', 'rec-panel']);
    expect(hud.hidden).toBe(true);
    expect(panel.hidden).toBe(true);
    expect(appended).toEqual([hud, panel]);
    expect(rec.state).toBe('idle');
    expect(rec.frozen).toBe(false);
  });

  it('from the ship in a race: switches to free flight, which respawns the ship', () => {
    set('game.mode', 'race');
    rec.start();
    expect(rec.state).toBe('recording');
    expect(rec.source).toBe('ship');
    expect(gameMode.value).toBe('free');
    expect(scene.reset).toHaveBeenCalledTimes(1);
    expect(hud.hidden).toBe(false);
    expect(hud.innerHTML).toContain('● REC');
  });

  it('already in free flight: respawns the ship by hand', () => {
    set('game.mode', 'free');
    rec.start();
    expect(host.respawn).toHaveBeenCalledTimes(1);
    expect(gameMode.value).toBe('free');
  });

  it('from the fly cam: leaves the game mode alone and samples the camera', () => {
    set('game.mode', 'race');
    rec.start('camera');
    expect(rec.source).toBe('camera');
    expect(gameMode.value).toBe('race');
    expect(host.respawn).not.toHaveBeenCalled();
    rec.frame();
    expect(scene.append).toHaveBeenCalledWith(camPos.pos, 40);
  });

  it('a second start while recording does nothing', () => {
    record();
    scene.reset.mockClear();
    rec.start();
    expect(scene.reset).not.toHaveBeenCalled();
  });

  it('releases pointer lock on the way in', () => {
    doc.pointerLockElement = {};
    record();
    expect(doc.exitPointerLock).toHaveBeenCalledTimes(1);
  });

  it('recordKey starts, then finishes (too short: stays recording and says so)', () => {
    set('game.mode', 'free');
    rec.recordKey();
    expect(rec.state).toBe('recording');
    rec.recordKey();
    expect(rec.state).toBe('recording');
    expect(hud.innerHTML).toContain('Fly at least 200 m first');
  });
});

describe('recording', () => {
  it('samples one point per step of path and draws them', () => {
    record();
    rec.frame();
    expect(scene.append).toHaveBeenCalledTimes(1);
    ship.pos.set(3, 0, 0);
    rec.frame();
    expect(scene.append).toHaveBeenCalledTimes(1);
    ship.pos.set(4, 0, 0);
    rec.frame();
    expect(scene.append).toHaveBeenCalledTimes(2);
    expect(scene.append.mock.calls[1][0].x).toBe(4);
    expect(scene.append.mock.calls[1][1]).toBe(40);
  });

  it('the HUD shows the length and the tube radius, and redraws when they change', () => {
    record();
    ship.pos.set(0, 0, 0);
    rec.frame();
    ship.pos.set(500, 0, 0);
    rec.frame();
    expect(hud.innerHTML).toContain('<span>500 m</span>');
    expect(hud.innerHTML).toContain('tube 40 m');
    ship.pos.set(1500, 0, 0);
    rec.frame();
    expect(hud.innerHTML).toContain('1.50 km');
  });

  it('wider and narrower change the radius by a step, within the hard limits', () => {
    record();
    rec.act('wider');
    expect(vars.layerValue('user', 'record.radius')).toBe(45);
    expect(hud.innerHTML).toContain('tube 45 m');
    rec.act('narrower');
    rec.act('narrower');
    expect(vars.layerValue('user', 'record.radius')).toBe(35);
    set('record.radius', 4);
    rec.act('narrower');
    expect(vars.layerValue('user', 'record.radius')).toBe(3);
    set('record.radius', 998);
    rec.act('wider');
    expect(vars.layerValue('user', 'record.radius')).toBe(1000);
  });

  it('pause stops sampling and resume starts it again', () => {
    record();
    rec.frame();
    rec.act('pause');
    expect(hud.innerHTML).toContain('PAUSED');
    expect(hud.innerHTML).toContain('resume');
    ship.pos.set(50, 0, 0);
    rec.frame();
    expect(scene.append).toHaveBeenCalledTimes(1);
    hudClick('pause');
    expect(hud.innerHTML).toContain('● REC');
    rec.frame();
    expect(scene.append).toHaveBeenCalledTimes(2);
  });

  it('undo takes back a stretch of path and truncates the drawing to match', () => {
    record();
    for (let x = 0; x <= 400; x += 4) {
      ship.pos.set(x, 0, 0);
      rec.frame();
    }
    expect(scene.append).toHaveBeenCalledTimes(101);
    rec.act('undo');
    expect(scene.truncate).toHaveBeenCalledWith(51);
    expect(hud.innerHTML).toContain('Took back 200 m');
  });

  it('undo with nothing to take back does not truncate', () => {
    record();
    rec.frame();
    rec.act('undo');
    expect(scene.truncate).not.toHaveBeenCalled();
  });

  it('HUD buttons route to the actions', () => {
    record();
    hudClick('wider');
    expect(vars.layerValue('user', 'record.radius')).toBe(45);
    hud.fire('click', { target: { blur: vi.fn(), closest: () => null } });
    expect(vars.layerValue('user', 'record.radius')).toBe(45);
  });

  it('actions are ignored when not recording', () => {
    rec.act('wider');
    expect(vars.layerValue('user', 'record.radius')).toBeUndefined();
    expect(rec.state).toBe('idle');
  });

  it('a full recording finishes itself', () => {
    record();
    set('record.minLength', 10);
    // one sample per 4 m, 8000 at most
    for (let i = 0; i < 8001; i++) {
      ship.pos.set(i * 5, 0, 0);
      rec.frame();
    }
    expect(rec.state).toBe('finishing');
    expect(rec.frozen).toBe(true);
  });

  it('lights the start ring only while the loop can close', () => {
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 3000); // earlier notices have worn off
    record();
    fly(150, 0.5);
    expect(scene.closable).not.toHaveBeenCalled();
    rec.act('finish');
    panelClick('discard');
    record();
    fly(150, 1);
    expect(scene.closable).toHaveBeenLastCalledWith(true);
    expect(hud.innerHTML).toContain('to close the loop');
    ship.pos.set(0, 0, 900);
    rec.frame();
    expect(scene.closable).toHaveBeenLastCalledWith(false);
  });
});

describe('finishing', () => {
  it('needs the minimum length; a short run stays recording', () => {
    record();
    ship.pos.set(0, 0, 0);
    rec.frame();
    ship.pos.set(100, 0, 0);
    rec.frame();
    hudClick('finish');
    expect(rec.state).toBe('recording');
    expect(panel.hidden).toBe(true);
    expect(hud.innerHTML).toContain('Fly at least 200 m first');
    set('record.minLength', 50);
    hudClick('finish');
    expect(rec.state).toBe('finishing');
  });

  it('offers to close a loop that came back to the start', () => {
    record();
    fly();
    rec.recordKey();
    expect(rec.state).toBe('finishing');
    expect(rec.frozen).toBe(true);
    expect(hud.hidden).toBe(true);
    expect(panel.hidden).toBe(false);
    expect(panel.innerHTML).toContain('Finish recording');
    expect(panel.innerHTML).toContain('data-a="close" class="go"');
    expect(panel.innerHTML).toContain('data-a="bridge">');
    expect(panel.innerHTML).toMatch(/\d+ m recorded, \d+ samples/);
  });

  it('an open run is offered the bridge as the main choice, not the loop', () => {
    record();
    fly(150, 0.5);
    rec.recordKey();
    expect(panel.innerHTML).not.toContain('data-a="close"');
    expect(panel.innerHTML).toContain('data-a="bridge" class="go"');
    expect(panel.innerHTML).toContain('Keep it open');
  });

  it('keep recording goes back to flying; samples stay, and the HUD returns', () => {
    record();
    fly(150, 0.5);
    rec.recordKey();
    panelClick('resume');
    expect(rec.state).toBe('recording');
    expect(panel.hidden).toBe(true);
    expect(hud.hidden).toBe(false);
    scene.append.mockClear();
    ship.pos.set(-150, 0, 40);
    rec.frame();
    expect(scene.append).toHaveBeenCalledTimes(1);
  });

  it('Escape steps back only while the panel is up', () => {
    record();
    win.fire('keydown', { code: 'Escape' });
    expect(rec.state).toBe('recording');
    fly(150, 0.5);
    rec.recordKey();
    win.fire('keydown', { code: 'KeyA' });
    expect(rec.state).toBe('finishing');
    win.fire('keydown', { code: 'Escape' });
    expect(rec.state).toBe('recording');
  });

  it('discard puts the game mode back', () => {
    set('game.mode', 'gauntlet');
    rec.start();
    expect(gameMode.value).toBe('free');
    fly(150, 0.5);
    rec.recordKey();
    panelClick('discard');
    expect(rec.state).toBe('idle');
    expect(gameMode.value).toBe('gauntlet');
    expect(scene.hide).toHaveBeenCalled();
    expect(panel.hidden).toBe(true);
    expect(hud.hidden).toBe(true);
  });

  it('discard from the fly cam leaves the mode alone', () => {
    set('game.mode', 'proving');
    rec.start('camera');
    fly(150, 0.5);
    rec.recordKey();
    panelClick('discard');
    expect(gameMode.value).toBe('proving');
    expect(host.respawn).not.toHaveBeenCalled();
  });

  it('discard when the mode does not change on restore respawns the ship', () => {
    set('game.mode', 'free');
    rec.start();
    fly(150, 0.5);
    rec.recordKey();
    host.respawn.mockClear();
    panelClick('discard');
    expect(gameMode.value).toBe('free');
    expect(host.respawn).toHaveBeenCalledTimes(1);
  });
});

describe('review', () => {
  const finishLoop = () => {
    record();
    fly();
    rec.recordKey();
  };

  it('closing the loop fits a closed track and shows it with its problems', () => {
    finishLoop();
    panelClick('close');
    expect(rec.state).toBe('review');
    expect(rec.frozen).toBe(true);
    expect(scene.showTrack).toHaveBeenCalledTimes(1);
    expect(panel.innerHTML).toContain('Recorded track');
    expect(panel.innerHTML).toContain('a loop');
    expect(panel.innerHTML).toContain('control points, tube 40 m');
    expect(panel.innerHTML).toContain('data-a="edit"');
  });

  it('bridging also gives a loop; keeping it open gives a point-to-point run', () => {
    finishLoop();
    panelClick('bridge');
    expect(panel.innerHTML).toContain('a loop');
    panelClick('back');
    expect(rec.state).toBe('finishing');
    panelClick('open');
    expect(panel.innerHTML).toContain('a point-to-point run');
  });

  it('the name field is used for the track, trimmed; blank falls back to Untitled', () => {
    finishLoop();
    panel.fire('input', { target: { dataset: { f: 'title' }, value: '  Night Ring ' } });
    panel.fire('input', { target: { dataset: { f: 'other' }, value: 'ignored' } });
    panelClick('close');
    expect(panel.innerHTML).toContain('<b>Night Ring</b>');
  });

  it('with no edit hook the Edit button is not offered', () => {
    const lone = createRecording(hostWith());
    expect(lone.state).toBe('idle');
    const [, p] = created.slice(-2);
    set('game.mode', 'free');
    lone.start();
    fly(150, 1, 4, lone);
    lone.recordKey();
    p.fire('click', clickOn('open'));
    expect(p.innerHTML).not.toContain('data-a="edit"');
    p.fire('click', clickOn('discard'));
    expect(lone.state).toBe('idle');
  });

  it('back from the review shows the recorded path again, not the fitted track', () => {
    finishLoop();
    panelClick('close');
    scene.reset.mockClear();
    scene.append.mockClear();
    scene.closable.mockClear();
    panelClick('back');
    expect(rec.state).toBe('finishing');
    expect(scene.reset).toHaveBeenCalledTimes(1);
    expect(scene.append.mock.calls.length).toBeGreaterThan(100);
    expect(scene.closable).toHaveBeenCalledWith(true);
    expect(panel.innerHTML).toContain('Finish recording');
  });

  it('Edit hands the doc to the editor and closes', () => {
    finishLoop();
    panelClick('close');
    panelClick('edit');
    expect(edit).toHaveBeenCalledTimes(1);
    const d = edit.mock.calls[0][0] as TrackDoc;
    expect(d.closed).toBe(true);
    expect(d.radius).toBe(40);
    expect(rec.state).toBe('idle');
    expect(scene.hide).toHaveBeenCalled();
  });

  it('Fly it loads the track, clears the mode override and tells the host', () => {
    set('game.mode', 'race');
    rec.start();
    fly();
    rec.recordKey();
    panelClick('close');
    panelClick('fly');
    expect(leaving).toHaveBeenCalledTimes(1);
    expect(loadTrackDoc).toHaveBeenCalledTimes(1);
    expect(vars.layerValue('user', 'game.mode')).toBeUndefined();
    expect(rec.state).toBe('idle');
  });

  it('Download makes a file named for the track, and releases its URL', () => {
    vi.useFakeTimers();
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    finishLoop();
    panel.fire('input', { target: { dataset: { f: 'title' }, value: 'Night Ring!' } });
    panelClick('close');
    const before = created.length;
    panelClick('download');
    const a = created[before];
    expect(a.tagName).toBe('a');
    expect(a.download).toBe('night-ring.kocmoc-track.json');
    expect(a.href).toMatch(/^blob:/);
    expect(a.click).toHaveBeenCalledTimes(1);
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(revoke).toHaveBeenCalledWith(a.href);
  });

  it('Download with an unnamed track falls back to "track"', () => {
    finishLoop();
    panel.fire('input', { target: { dataset: { f: 'title' }, value: '!!!' } });
    panelClick('close');
    const before = created.length;
    panelClick('download');
    expect(created[before].download).toBe('track.kocmoc-track.json');
  });

  it('Save stores the track and says so; a failure says to download instead', async () => {
    finishLoop();
    panelClick('close');
    panelClick('save');
    expect(saveTrack).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(panel.msg.textContent).toBe('Saved. It is under My tracks in the track list.'));
    vi.mocked(saveTrack).mockRejectedValueOnce(new Error('blocked'));
    panelClick('save');
    await vi.waitFor(() => expect(panel.msg.textContent).toBe('Could not save here (storage blocked?). Download the file instead.'));
  });

  it('actions with no result, and unknown actions, do nothing', () => {
    panelClick('fly');
    panelClick('download');
    panelClick('save');
    panelClick('nonsense');
    panel.fire('click', { target: { blur: vi.fn(), closest: () => null } });
    expect(loadTrackDoc).not.toHaveBeenCalled();
    expect(saveTrack).not.toHaveBeenCalled();
    expect(rec.state).toBe('idle');
  });

  it('escapes HTML in the track name', () => {
    finishLoop();
    panel.fire('input', { target: { dataset: { f: 'title' }, value: '<b>"x"</b>' } });
    panelClick('close');
    expect(panel.innerHTML).not.toContain('<b>"x"</b>');
    expect(panel.innerHTML).toContain('&#60;b&#62;&#34;x&#34;&#60;/b&#62;');
  });
});

describe('marking failing stretches on a flown recording', () => {
  const flyIt = () => {
    record();
    fly();
    rec.recordKey();
    panelClick('close');
    panelClick('fly');
    // frames while flying the path unmarked what an earlier test left marked
    scene.mark.mockClear();
  };

  it('marks the problems while the recorded track is the one in use', () => {
    flyIt();
    const doc = (loadTrackDoc as unknown as { mock: { calls: [TrackDoc][] } }).mock.calls[0][0];
    scene.marked = -1;
    set('gen.race.track', serializeTrackDoc(doc));
    rec.frame();
    expect(scene.mark).toHaveBeenCalledWith(flownTrack, expect.any(Array));
  });

  it('does not mark again once the scene shows the same number of problems', () => {
    flyIt();
    const doc = (loadTrackDoc as unknown as { mock: { calls: [TrackDoc][] } }).mock.calls[0][0];
    set('gen.race.track', serializeTrackDoc(doc));
    scene.marked = scene.showTrack.mock.calls[0][1].length;
    rec.frame();
    expect(scene.mark).not.toHaveBeenCalled();
  });

  it('unmarks when another track is loaded, once', () => {
    flyIt();
    const doc = (loadTrackDoc as unknown as { mock: { calls: [TrackDoc][] } }).mock.calls[0][0];
    set('gen.race.track', serializeTrackDoc(doc));
    rec.frame();
    scene.mark.mockClear();
    set('gen.race.track', '');
    rec.frame();
    expect(scene.mark).toHaveBeenCalledWith(null, []);
    rec.frame();
    expect(scene.mark).toHaveBeenCalledTimes(1);
  });
});
