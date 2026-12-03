import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ANC_TIP_KEY, LOUDNESS_KEY, SETUP_KEY, type Setup, type ThemeMode } from '../profile';
import {
  FADE,
  SESSION_KEY,
  Session,
  STALE_MS,
  VARIATION_KEY,
  type ChipView,
  type FocusSettings,
  type PanelState,
  type PlayRequest,
  type Timers
} from '../session';
import { THEME_BACKUP_KEY, type KeyValueStore } from '../theme';

class MemoryStore implements KeyValueStore {
  data = new Map<string, unknown>();
  get<T>(key: string): T | undefined {
    const v = this.data.get(key);
    return v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as T);
  }
  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) this.data.delete(key);
    else this.data.set(key, JSON.parse(JSON.stringify(value)));
  }
}

class FakeTimers implements Timers {
  timeouts = new Map<number, () => void>();
  intervals = new Map<number, () => void>();
  private next = 1;
  setInterval(fn: () => void): unknown {
    const id = this.next++;
    this.intervals.set(id, fn);
    return id;
  }
  clearInterval(h: unknown): void {
    this.intervals.delete(h as number);
  }
  setTimeout(fn: () => void): unknown {
    const id = this.next++;
    this.timeouts.set(id, fn);
    return id;
  }
  clearTimeout(h: unknown): void {
    this.timeouts.delete(h as number);
  }
  runTimeouts(): void {
    const fns = [...this.timeouts.values()];
    this.timeouts.clear();
    fns.forEach((fn) => fn());
  }
}

const settings = (over: Partial<FocusSettings> = {}): FocusSettings => ({
  volume: 0.4,
  maxVolume: 0.5,
  doNotDisturb: true,
  themeShift: true,
  ...over
});

const flush = () => new Promise((r) => setImmediate(r));

/** 2026-12-02, a Wednesday afternoon, unless `at` says otherwise. */
function harness(opts: { settings?: Partial<FocusSettings>; setup?: Setup; at?: Date; focused?: boolean } = {}) {
  const store = new MemoryStore();
  if (opts.setup) store.data.set(SETUP_KEY, opts.setup);
  const timers = new FakeTimers();
  let now = (opts.at ?? new Date(2026, 11, 2, 14, 0)).getTime();
  const calls = {
    themeApply: [] as ThemeMode[],
    themeRestore: 0,
    play: [] as PlayRequest[],
    audible: [] as Array<[boolean, number]>,
    gains: [] as Array<[number, number]>,
    stop: 0,
    dnd: 0,
    notes: [] as string[],
    chips: [] as ChipView[],
    panels: [] as PanelState[]
  };
  const script = { takeover: false, dndGate: undefined as Promise<void> | undefined };
  const session = new Session({
    ownerId: 'me',
    store,
    timers,
    now: () => now,
    random: () => 0,
    settings: () => settings(opts.settings),
    theme: {
      apply: async (mode) => {
        calls.themeApply.push(mode);
        await store.update(THEME_BACKUP_KEY, { dirty: true, hadSetting: false, original: {}, absent: [] });
      },
      restore: async () => {
        calls.themeRestore++;
        await store.update(THEME_BACKUP_KEY, undefined);
      },
      isDirty: () => store.get<{ dirty: boolean }>(THEME_BACKUP_KEY)?.dirty === true
    },
    player: {
      play: async (req) => {
        calls.play.push(req);
      },
      setAudible: (on, s) => calls.audible.push([on, s]),
      setGain: (g, m) => calls.gains.push([g, m]),
      stop: () => {
        calls.stop++;
      },
      showSession: (state) => calls.panels.push(state)
    },
    ui: {
      confirmTakeover: async () => script.takeover,
      render: (chip) => calls.chips.push(chip),
      toggleDnd: async () => {
        calls.dnd++;
        const gate = script.dndGate;
        script.dndGate = undefined;
        if (gate) await gate;
      },
      notify: (_k, m) => calls.notes.push(m),
      windowFocused: () => opts.focused ?? true
    }
  });
  return {
    session,
    store,
    timers,
    calls,
    script,
    panel: () => calls.panels.at(-1)!,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now
  };
}

describe('Session: on / off switch', () => {
  it('on → sound, chip, DND; off → sound stops, DND and themes restored', async () => {
    const h = harness();
    await h.session.start();
    assert.equal(h.session.isOn, true);
    assert.equal(h.calls.play.length, 1);
    assert.ok(h.calls.play[0].gain <= 0.5);
    assert.equal(h.calls.dnd, 1);
    assert.equal(h.store.get<{ dnd: boolean }>(SESSION_KEY)?.dnd, true);
    assert.match(h.calls.chips.at(-1)!.text, /Clock ticking/);
    assert.equal(h.panel().on, true);

    await h.session.stop();
    assert.equal(h.session.isOn, false);
    assert.equal(h.calls.stop, 1);
    assert.equal(h.calls.dnd, 2, 'DND toggled back once');
    assert.equal(h.calls.themeRestore, 1);
    assert.equal(h.store.get(SESSION_KEY), undefined);
    assert.match(h.calls.chips.at(-1)!.text, /Focus/);
    assert.equal(h.panel().on, false);
  });

  it('toggle flips between on and off', async () => {
    const h = harness();
    await h.session.toggle();
    assert.equal(h.session.isOn, true);
    await h.session.toggle();
    assert.equal(h.session.isOn, false);
  });

  it('there is no timer: Focus stays on until switched off', async () => {
    const h = harness();
    await h.session.start();
    h.advance(3 * 60 * 60_000);
    h.session.checkTime();
    assert.equal(h.session.isOn, true);
  });

  it('a stop racing the DND toggle still leaves DND as it was (toggled exactly twice)', async () => {
    const h = harness();
    let release!: () => void;
    h.script.dndGate = new Promise<void>((r) => (release = r));
    const starting = h.session.start();
    await flush();
    assert.equal(h.calls.dnd, 1, 'first toggle in flight');
    const stopping = h.session.stop();
    await flush();
    assert.equal(h.calls.dnd, 1, 'stop waits for the in-flight toggle');
    release();
    await Promise.all([starting, stopping]);
    assert.equal(h.calls.dnd, 2);
    assert.equal(h.store.get(SESSION_KEY), undefined);
  });

  it('respects doNotDisturb=false and themeShift=false', async () => {
    const h = harness({ settings: { doNotDisturb: false, themeShift: false } });
    await h.session.start();
    await h.session.stop();
    assert.equal(h.calls.dnd, 0);
    assert.deepEqual(h.calls.themeApply, []);
  });

  it('the headphones recommendation stays until dismissed', async () => {
    const h = harness();
    await h.session.start();
    await h.session.stop();
    assert.equal(h.panel().showTip, true);
    await h.store.update(ANC_TIP_KEY, true);
    h.session.render();
    assert.equal(h.panel().showTip, false);
  });
});

describe('Session: leaving VS Code', () => {
  it('window blur fades to silence within ~3 s, refocus brings it back', async () => {
    const h = harness();
    await h.session.start();
    h.session.setWindowFocused(false);
    h.session.setWindowFocused(true);
    assert.deepEqual(h.calls.audible, [
      [false, FADE.blur],
      [true, FADE.refocus]
    ]);
    assert.ok(FADE.blur <= 3);
  });

  it('clicking inside the Focus panel counts as being in VS Code', async () => {
    const h = harness();
    await h.session.start();
    h.session.setPanelFocused(true);
    h.session.setWindowFocused(false); // VS Code reports a blur while the panel has focus
    assert.deepEqual(h.calls.audible, [], 'no fade while the panel is focused');
    h.session.setPanelFocused(false);
    assert.deepEqual(h.calls.audible, [[false, FADE.blur]]);
  });

  it('turned on while VS Code is not in front → the sound starts faded out', async () => {
    const h = harness({ focused: false });
    await h.session.start();
    assert.equal(h.calls.play[0].audible, false);
  });
});

describe('Session: which sound', () => {
  it('Focus picks from talking nearby, energy and local time, and says why with the study behind it', async () => {
    const h = harness({ setup: { talk: 'yes', energy: 'ok', sound: 'auto' } });
    await h.session.start();
    assert.equal(h.calls.play[0].kind, 'stream');
    assert.match(h.panel().sound.why, /people are talking: water sounds cover speech best/);
    assert.equal(h.panel().sound.auto, true);
    assert.equal(h.panel().sound.source?.id, 'haapakangas2011');
  });

  it('your pick wins over Focus pick; the Auto option still shows what Focus would choose', async () => {
    const h = harness({ setup: { talk: 'no', energy: 'ok', sound: 'train' } });
    await h.session.start();
    assert.equal(h.calls.play[0].kind, 'train');
    assert.equal(h.panel().sound.why, 'Your pick');
    assert.equal(h.panel().autoName, 'Clock ticking');
    assert.equal(h.panel().sound.source, undefined, 'no study behind the train sound');
  });

  it('changing an answer while on switches the sound at once; the same pick does not restart it', async () => {
    const h = harness();
    await h.session.start();
    assert.equal(h.calls.play.at(-1)!.kind, 'clock');
    await h.session.change({ talk: 'no', energy: 'wired', sound: 'auto' });
    assert.equal(h.calls.play.at(-1)!.kind, 'ocean');
    assert.equal(h.calls.play.length, 2);
    await h.session.change({ talk: 'no', energy: 'wired', sound: 'ocean' });
    assert.equal(h.calls.play.length, 2, 'already playing the ocean sound');
    assert.equal(h.calls.dnd, 1, 'the session is not restarted');
  });

  it('changing an answer while off saves it and plays nothing', async () => {
    const h = harness();
    await h.session.change({ talk: 'yes', energy: 'low', sound: 'auto' });
    assert.equal(h.calls.play.length, 0);
    assert.equal(h.panel().sound.name, 'Stream');
    assert.deepEqual(h.store.get(SETUP_KEY), { talk: 'yes', energy: 'low', sound: 'auto' });
  });

  it('when the time of day changes, Focus moves to the new pick', async () => {
    const h = harness({ at: new Date(2026, 11, 2, 16, 59) });
    await h.session.start();
    assert.equal(h.calls.play.at(-1)!.kind, 'clock');
    h.advance(2 * 60_000); // 17:01, evening
    h.session.checkTime();
    assert.equal(h.calls.play.at(-1)!.kind, 'trainsea');
    assert.match(h.panel().sound.why, /calm evening/);
  });

  it('focus music gets a fresh variation each time it starts, and its pulse depth from energy', async () => {
    const h = harness({ setup: { talk: 'no', energy: 'low', sound: 'focusMusic' } });
    await h.session.start();
    await h.session.stop();
    await h.session.start();
    const [a, b] = h.calls.play;
    assert.equal(a.depth, 0.7);
    assert.equal(a.rateHz, 16);
    assert.notEqual(a.music?.key + String(a.music?.progression), b.music?.key + String(b.music?.progression));
    assert.equal(h.store.get(VARIATION_KEY), 1);
  });

  it('volume changes apply at once and stay under the cap', async () => {
    const h = harness({ settings: { volume: 0.9, maxVolume: 0.3 } });
    await h.session.start();
    assert.equal(h.calls.play[0].gain, 0.3);
    h.session.settingsChanged();
    assert.deepEqual(h.calls.gains.at(-1), [0.3, 0.3]);
  });

  it('a night theme replaces the day theme when night falls (theme switching on)', async () => {
    const h = harness({ at: new Date(2026, 11, 2, 20, 59) });
    await h.session.start();
    assert.equal(h.calls.themeApply.at(-1), 'play');
    h.advance(2 * 60_000);
    h.session.checkTime();
    assert.equal(h.calls.themeApply.at(-1), 'night');
  });
});

describe('Session: my sound file', () => {
  it('is listed once a file is chosen, plays that file, and is never picked automatically', async () => {
    const none = harness();
    none.session.render();
    assert.ok(!none.panel().sounds.some((s) => s.id === 'custom'), 'not listed without a file');
    const h = harness({ settings: { customSound: '/Users/me/Music/chant.mp3' }, setup: { talk: 'no', energy: 'ok', sound: 'custom' } });
    await h.session.start();
    assert.equal(h.calls.play[0].kind, 'custom');
    assert.equal(h.calls.play[0].file, '/Users/me/Music/chant.mp3');
    assert.equal(h.panel().sound.name, 'My sound: chant.mp3');
    assert.ok(h.panel().sounds.some((s) => s.id === 'custom' && s.name === 'My sound: chant.mp3'));
  });
});

describe('Session: crash recovery', () => {
  it('stale lock from a crashed session → themes restored and DND toggled back once', async () => {
    const h = harness();
    await h.store.update(SESSION_KEY, { owner: 'dead', heartbeat: h.now() - STALE_MS - 1, dnd: true });
    await h.store.update(THEME_BACKUP_KEY, { dirty: true, hadSetting: false, original: {}, absent: [] });
    await h.session.recoverOnStartup();
    assert.equal(h.calls.themeRestore, 1);
    assert.equal(h.calls.dnd, 1);
    assert.equal(h.store.get(SESSION_KEY), undefined);
  });

  it('dirty themes without a lock are restored', async () => {
    const h = harness();
    await h.store.update(THEME_BACKUP_KEY, { dirty: true, hadSetting: false, original: {}, absent: [] });
    await h.session.recoverOnStartup();
    assert.equal(h.calls.themeRestore, 1);
    assert.equal(h.calls.dnd, 0);
  });

  it('fresh lock (another live window) is left alone, then recovered once its heartbeat stops', async () => {
    const h = harness();
    await h.store.update(SESSION_KEY, { owner: 'other', heartbeat: h.now(), dnd: true });
    await h.session.recoverOnStartup();
    assert.equal(h.calls.dnd, 0);
    h.advance(STALE_MS + 5_000);
    await h.store.update(SESSION_KEY, { owner: 'other', heartbeat: h.now(), dnd: true });
    h.timers.runTimeouts();
    await flush();
    assert.equal(h.calls.dnd, 0, 'still alive');
    h.advance(STALE_MS + 5_000);
    h.timers.runTimeouts();
    await flush();
    assert.equal(h.calls.dnd, 1);
    assert.equal(h.calls.themeRestore, 1);
    assert.equal(h.store.get(SESSION_KEY), undefined);
  });

  it('if another window already recovered this session, turning off does not toggle DND again', async () => {
    const h = harness();
    await h.session.start();
    await h.store.update(SESSION_KEY, undefined);
    await h.session.stop();
    assert.equal(h.calls.dnd, 1);
    assert.equal(h.calls.themeRestore, 0);
  });

  it('shutdown (deactivate / reload) restores themes and DND', async () => {
    const h = harness();
    await h.session.start();
    await h.session.shutdown();
    assert.equal(h.calls.dnd, 2);
    assert.equal(h.calls.themeRestore, 1);
    assert.equal(h.store.get(SESSION_KEY), undefined);
  });

  it('a fresh lock from another window asks before taking over; declining changes nothing', async () => {
    const h = harness();
    await h.store.update(SESSION_KEY, { owner: 'other', heartbeat: h.now(), dnd: true });
    await h.session.start();
    assert.equal(h.session.isOn, false);
    assert.equal(h.calls.dnd, 0);
    assert.equal(h.calls.play.length, 0);
  });
});

describe('Session: loudness check', () => {
  it('first run: offered while off, not while on, and the first use retires it', async () => {
    const h = harness();
    h.session.render();
    assert.equal(h.panel().loudness, true);
    await h.session.start();
    assert.equal(h.panel().loudness, false);
    assert.equal(h.store.get(LOUDNESS_KEY), true);
    await h.session.stop();
    assert.equal(h.panel().loudness, false);
  });

  it('the command offers it again, but only while off', async () => {
    const h = harness();
    await h.session.loudnessDone();
    assert.equal(h.session.offerLoudnessCheck(), true);
    assert.equal(h.panel().loudness, true);
    await h.session.start();
    assert.equal(h.session.offerLoudnessCheck(), false);
  });
});

