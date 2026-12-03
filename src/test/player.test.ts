/**
 * Runs the real webview engine (media/player.js) in a VM sandbox with a fake DOM and Web Audio:
 * autoplay blocking, the volume cap, the focus-music graph (16 Hz on the 200 Hz-1 kHz band,
 * phase-locked to the beat), every background sound as a steady loop with no pulse, the on/off
 * switch, the setup questions, source links and the loudness check.
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import * as vm from 'node:vm';
import { musicVariation, SOUNDS, SOUND_NAME } from '../profile';

/* eslint-disable @typescript-eslint/no-explicit-any */

class FakeParam {
  value = 0;
  events: Array<{ type: string; v: number; t: number }> = [];
  private rec(type: string, v: number, t: number): void {
    this.events.push({ type, v, t });
    this.value = v;
  }
  setValueAtTime(v: number, t = 0): void {
    this.rec('set', v, t);
  }
  linearRampToValueAtTime(v: number, t = 0): void {
    this.rec('linear', v, t);
  }
  exponentialRampToValueAtTime(v: number, t = 0): void {
    this.rec('exp', v, t);
  }
  setTargetAtTime(v: number, t = 0): void {
    this.rec('target', v, t);
  }
  cancelScheduledValues(): void {}
}

const node = (extra: Record<string, unknown> = {}): any => ({
  connections: [] as unknown[],
  connect(target: unknown) {
    this.connections.push(target);
  },
  disconnect() {},
  ...extra
});

interface Harness {
  ctx: () => any;
  gains: any[];
  oscillators: any[];
  filters: any[];
  bufferSources: any[];
  posted: any[];
  els: Record<string, any>;
  engine: () => any;
  send: (msg: unknown) => void;
  setAutoplayBlocked: (blocked: boolean) => void;
}

function loadPlayer(autoplayBlocked: boolean, opts: { recordingSeconds?: number; failFetch?: boolean } = {}): Harness {
  let blocked = autoplayBlocked;
  let ctxRef: any;
  const gains: any[] = [];
  const oscillators: any[] = [];
  const filters: any[] = [];
  const bufferSources: any[] = [];
  const posted: any[] = [];
  let onMessage: ((e: { data: unknown }) => void) | undefined;

  const scheduled = (extra: Record<string, unknown>) =>
    node({
      startedAt: undefined as number | undefined,
      stopped: false,
      start(t = 0) {
        this.startedAt = t;
      },
      stop() {
        this.stopped = true;
      },
      ...extra
    });

  class FakeAudioContext {
    state = 'suspended';
    sampleRate = 1000; // small buffers keep the test fast
    currentTime = 0;
    destination = node();
    private listeners: Array<() => void> = [];
    constructor() {
      ctxRef = this;
    }
    addEventListener(_type: string, fn: () => void): void {
      this.listeners.push(fn);
    }
    resume(): Promise<void> {
      if (blocked) return new Promise(() => undefined); // never settles while autoplay is blocked
      this.state = 'running';
      this.listeners.forEach((fn) => fn());
      return Promise.resolve();
    }
    suspend(): Promise<void> {
      return Promise.resolve();
    }
    createGain(): any {
      const g = node({ gain: new FakeParam() });
      gains.push(g);
      return g;
    }
    createBuffer(ch: number, len: number, rate = 1000): any {
      const data = Array.from({ length: ch }, () => new Float32Array(len));
      return { length: len, numberOfChannels: ch, sampleRate: rate, getChannelData: (c: number) => data[c] };
    }
    /** A decoded recording: `recordingSeconds` of a steady 0.1 signal plus 50 ms of codec padding. */
    async decodeAudioData(): Promise<any> {
      const buf = this.createBuffer(2, Math.round(((opts.recordingSeconds ?? 2) + 0.05) * 1000));
      for (const c of [0, 1]) buf.getChannelData(c).fill(0.1);
      return buf;
    }
    createBufferSource(): any {
      const s = scheduled({ buffer: null, loop: false });
      bufferSources.push(s);
      return s;
    }
    createBiquadFilter(): any {
      const f = node({ type: '', frequency: new FakeParam(), Q: new FakeParam() });
      filters.push(f);
      return f;
    }
    createOscillator(): any {
      const o = scheduled({ type: '', frequency: new FakeParam() });
      oscillators.push(o);
      return o;
    }
  }

  const el = (): any => ({
    textContent: '',
    hidden: false,
    className: '',
    title: '',
    style: {},
    children: [] as unknown[],
    onclick: undefined as undefined | (() => Promise<void> | void),
    focus() {},
    setAttribute() {},
    querySelector() {
      return null;
    },
    appendChild(c: unknown) {
      this.children.push(c);
    },
    replaceChildren(...c: unknown[]) {
      this.children = c;
    },
    addEventListener(type: string, fn: () => Promise<void>) {
      this[`on${type}`] = fn;
    }
  });
  const els: Record<string, any> = {};
  const win: Record<string, any> = {
    addEventListener: (_t: string, fn: (e: { data: unknown }) => void) => {
      onMessage = fn;
    }
  };

  const sandbox: Record<string, unknown> = {
    acquireVsCodeApi: () => ({ postMessage: (m: unknown) => posted.push(m) }),
    document: { getElementById: (id: string) => (els[id] ??= el()), createElement: () => el() },
    window: win,
    AudioContext: FakeAudioContext,
    fetch: async () => (opts.failFetch ? { ok: false, status: 404 } : { ok: true, arrayBuffer: async () => new ArrayBuffer(8) }),
    setTimeout,
    clearTimeout,
    setInterval: () => 0, // panel clock and scheduler timers would keep the test process alive
    clearInterval: () => undefined
  };
  const code = fs.readFileSync(path.join(__dirname, '..', '..', 'media', 'player.js'), 'utf8');
  vm.runInNewContext(code, sandbox);

  return {
    ctx: () => ctxRef,
    gains,
    oscillators,
    filters,
    bufferSources,
    posted,
    els,
    engine: () => win.__focusEngine,
    send: (msg) => onMessage?.({ data: msg }),
    setAutoplayBlocked: (b) => {
      blocked = b;
    }
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lastState = (h: Harness) => [...h.posted].reverse().find((m) => m.type === 'state')?.state;
const text = (b: any) => String(b.textContent);
const findButton = (parent: any, label: string): any => parent.children.find((c: any) => text(c) === label);

const variation = musicVariation(3);
const MUSIC = {
  type: 'play',
  kind: 'focusMusic',
  depth: 0.7,
  rateHz: 16,
  bpm: 120,
  music: variation,
  name: 'Focus music',
  source: { id: 'woods2024', lead: 'Modelled on', cite: 'Woods et al. 2024', title: 'Rapid modulation', note: 'pulse depth is an estimate' },
  gain: 0.9,
  maxVolume: 0.5,
  audible: true,
  fadeIn: 2
};
// A pulse sent with a background sound must still never be applied.
const soundMsg = (kind: string) => ({ ...MUSIC, kind, music: undefined, name: kind, source: undefined });
const panel = (over: Record<string, unknown> = {}) => ({
  type: 'session',
  state: {
    on: false,
    setup: { talk: 'no', energy: 'ok', sound: 'auto' },
    sound: { kind: 'clock', name: 'Clock ticking', why: 'Picked for: not in the office, okay energy, afternoon', auto: true },
    autoName: 'Clock ticking',
    sounds: SOUNDS.map((id) => ({ id, name: SOUND_NAME[id] })),
    showTip: false,
    loudness: false,
    volume: 0.4,
    maxVolume: 0.5,
    ...over
  }
});

describe('player engine: autoplay', () => {
  it('AudioContext stays suspended → Start sound shown and "blocked" reported; click starts sound', async () => {
    const h = loadPlayer(true);
    assert.equal(h.posted[0]?.type, 'ready'); // objects come from the VM realm, so compare fields
    h.send(panel({ on: true }));
    h.send(soundMsg('balanced'));
    await sleep(500); // engine waits up to 400 ms for resume()
    assert.equal(h.els.blocked.hidden, false, 'Start sound should be visible');
    assert.equal(lastState(h), 'blocked');
    h.setAutoplayBlocked(false);
    await h.els.start.onclick?.();
    assert.equal(h.els.blocked.hidden, true, 'hidden once sound runs');
    assert.equal(lastState(h), 'running');
  });

  it('autoplay allowed → sound runs with no Start sound prompt', async () => {
    const h = loadPlayer(false);
    h.send(soundMsg('balanced'));
    await sleep(50);
    assert.equal(h.els.blocked.hidden, true);
    assert.equal(lastState(h), 'running');
  });
});

describe('player engine: volume cap', () => {
  it('master level never exceeds maxVolume, at play and on later gain changes', async () => {
    const h = loadPlayer(false);
    h.send(soundMsg('bright')); // asks for 0.9 with a 0.5 cap
    await sleep(50);
    const level = h.gains[0]; // first gain node created is the capped master level
    assert.equal(level.gain.value, 0.5);
    h.send({ type: 'gain', gain: 2, maxVolume: 0.3 });
    assert.equal(level.gain.value, 0.3);
    h.send({ type: 'gain', gain: 0.2, maxVolume: 0.3 });
    assert.equal(level.gain.value, 0.2);
  });
});

describe('player engine: the noises are generated loops, never pulsed', () => {
  for (const kind of ['balanced', 'bright', 'dark']) {
    it(`${kind}: looped stereo buffer, no oscillator, never clipping`, async () => {
      const h = loadPlayer(false);
      h.send(soundMsg(kind));
      await sleep(20);
      assert.equal(h.oscillators.length, 0, 'no LFO or synth voice');
      const steady = h.engine().steady();
      assert.ok(steady && steady.src.loop, 'looping buffer');
      const data: Float32Array = steady.src.buffer.getChannelData(0);
      let sum = 0;
      for (const v of data) sum += v * v;
      assert.ok(Math.abs(Math.sqrt(sum / data.length) - 0.2) < 0.02, `${kind} RMS-normalized`);
    });
  }
});

describe('player engine: real recordings', () => {
  const recordingMsg = (kind: string, loop = 2) => ({ ...soundMsg(kind), recording: { url: 'https://file.test/sounds/x.ogg', loop } });

  it('a recording is trimmed to its exact loop length (no codec padding) and looped, with no pulse', async () => {
    const h = loadPlayer(false, { recordingSeconds: 2 });
    h.send(recordingMsg('clock', 2));
    await sleep(30);
    const steady = h.engine().steady();
    assert.ok(steady && steady.src.loop);
    assert.equal(steady.src.buffer.length, 2000, '2 s at the fake 1 kHz rate, padding dropped');
    assert.equal(steady.src.buffer.getChannelData(1)[1999], Math.fround(0.1));
    assert.equal(h.oscillators.length, 0);
  });

  it('every recorded sound plays its recording and nothing generated', async () => {
    for (const kind of SOUNDS.filter((k) => !['balanced', 'bright', 'dark', 'focusMusic', 'custom'].includes(k))) {
      const h = loadPlayer(false, { recordingSeconds: 3 });
      h.send(recordingMsg(kind, 3));
      await sleep(30);
      const steady = h.engine().steady();
      assert.ok(steady && steady.src.loop, `${kind} loops`);
      assert.equal(steady.src.buffer.length, 3000, `${kind} is the recording`);
      assert.equal(h.oscillators.length, 0);
    }
  });

  it('if a recording cannot load, nothing generated plays: the panel says so and the reason is logged', async () => {
    const h = loadPlayer(false, { failFetch: true });
    h.send(recordingMsg('ocean'));
    await sleep(30);
    assert.equal(h.engine().steady(), null, 'no stand-in sound');
    assert.equal(h.els.note.hidden, false);
    assert.match(h.els.note.textContent, /ocean recording could not load/);
    assert.ok(h.posted.some((m) => m.type === 'log' && /ocean/.test(String(m.text))));
  });

  it('a recorded sound without its recording plays nothing and says it is missing', async () => {
    const h = loadPlayer(false);
    h.send(soundMsg('train'));
    await sleep(30);
    assert.equal(h.engine().steady(), null);
    assert.match(h.els.note.textContent, /train recording is missing/);
  });

  it('the panel labels a recorded sound as a real recording', () => {
    const h = loadPlayer(false);
    h.send({ type: 'recordings', map: { clock: { url: 'https://file.test/clock.ogg', loop: 17 } } });
    h.send(panel({ on: true }));
    assert.equal(h.els.source.hidden, false);
    assert.equal(text(h.els.source.children[0]), 'Real recording');
  });

  it('a recording that finishes loading after a stop is not started', async () => {
    const h = loadPlayer(false);
    h.send(recordingMsg('rain'));
    h.send({ type: 'stop', seconds: 0.1 });
    await sleep(30);
    assert.equal(h.engine().steady(), null);
  });
});

describe('player engine: my sound file', () => {
  it('plays the bytes of your own file, the whole file looped', async () => {
    const h = loadPlayer(false, { recordingSeconds: 4 });
    h.send({ ...soundMsg('custom'), custom: { key: 'chant.mp3:1', data: new Uint8Array([1, 2, 3]) } });
    await sleep(30);
    const steady = h.engine().steady();
    assert.ok(steady && steady.src.loop);
    assert.equal(steady.src.buffer.length, 4050, 'whole decoded file');
  });

  it('without a chosen file it plays nothing and says how to choose one', async () => {
    const h = loadPlayer(false);
    h.send(soundMsg('custom'));
    await sleep(30);
    assert.equal(h.engine().steady(), null);
    assert.match(h.els.note.textContent, /Choose a sound file/);
  });

  it('picking "Choose a sound file..." asks the extension to open the file picker', () => {
    const h = loadPlayer(false);
    h.send(panel());
    h.els.soundSelect.value = '__chooseFile';
    h.els.soundSelect.onchange();
    assert.deepEqual({ ...h.posted.at(-1) }, { type: 'cmd', cmd: 'chooseFile' });
    assert.equal(h.els.soundSelect.value, 'auto', 'the selection stays on the current sound');
  });
});

describe('player panel: Breathe', () => {
  it('Breathe is the only exercise, and it plays the real breath clips with no generated tone', async () => {
    const h = loadPlayer(false, { recordingSeconds: 2 });
    h.send({ type: 'recordings', map: {}, clips: { 'breath-in': 'https://file.test/in.mp3', 'breath-top': 'https://file.test/top.mp3', 'breath-out': 'https://file.test/out.mp3' } });
    h.send(panel());
    const buttons = h.els.prep.children[1].children;
    assert.deepEqual(buttons.map(text), ['Breathe · 1 min']);
    buttons[0].onclick();
    await sleep(150);
    assert.equal(h.oscillators.length, 0, 'no generated tone');
    const played = h.bufferSources.filter((s) => s.startedAt !== undefined && !s.loop);
    assert.equal(played.length, 1, 'the first breath clip (in) is playing');
  });
});

describe('player engine: focus music (modelled on Woods et al.)', () => {
  it('16 Hz LFO on a 200 Hz-1 kHz band, swinging the band between 1 - depth and 1', async () => {
    const h = loadPlayer(false);
    h.send(MUSIC);
    await sleep(20);
    const g = h.engine().music();
    assert.ok(g, 'music generator running');
    assert.equal(g.rate, 16);
    assert.equal(g.depth, 0.7);
    const lfo = g.lfo;
    assert.equal(lfo.type, 'sine');
    assert.equal(lfo.frequency.value, 16);
    const band = h.filters.find((f) => f.type === 'bandpass');
    assert.ok(band, 'band filter');
    const f0 = band.frequency.value;
    assert.ok(Math.abs(f0 - Math.sqrt(200 * 1000)) < 1e-6);
    assert.ok(Math.abs(f0 / band.Q.value - 800) < 1e-6, 'band 200 Hz - 1 kHz');
    const lfoGain = lfo.connections[0];
    const bandGain = band.connections[0];
    assert.equal(lfoGain.gain.value, 0.35);
    assert.equal(bandGain.gain.value, -0.35);
    assert.ok(lfoGain.connections.includes(bandGain.gain), 'LFO drives the band gain');
  });

  it('phase-locked: the LFO peaks on every beat and every 32nd note; notes sit on the 0.5 s grid', async () => {
    const h = loadPlayer(false);
    h.send(MUSIC);
    await sleep(20);
    const g = h.engine().music();
    assert.equal(g.beat, 0.5, '120 BPM');
    assert.ok(Math.abs(g.lfo.startedAt - (g.firstBeat - 1 / 64)) < 1e-9);
    const phaseAt = (t: number) => Math.sin(2 * Math.PI * 16 * (t - g.lfo.startedAt));
    for (let k = 0; k < 64; k++) assert.ok(Math.abs(phaseAt(g.firstBeat + k / 16) - 1) < 1e-6, `32nd note ${k}`);
    const kicks = h.oscillators.filter((o) => o.frequency.events[0]?.v === 110);
    assert.ok(kicks.length >= 2, `kicks scheduled: ${kicks.length}`);
    for (const k of kicks) {
      const beats = (k.startedAt - g.firstBeat) / g.beat;
      assert.ok(Math.abs(beats - Math.round(beats)) < 1e-9, 'kick on the beat grid');
    }
  });

  it('switching sound stops every old voice', async () => {
    const h = loadPlayer(false);
    h.send(MUSIC);
    await sleep(20);
    const voices = h.oscillators.slice();
    h.send(soundMsg('dark'));
    await sleep(500);
    assert.ok(voices.length > 3);
    assert.ok(voices.every((o) => o.stopped), 'every old voice and the LFO stopped');
    assert.equal(h.engine().music(), null);
    assert.ok(h.engine().steady());
  });
});

describe('player panel: switch, questions, sound list, source, loudness', () => {
  it('the switch asks the extension to turn Focus on or off', () => {
    const h = loadPlayer(false);
    h.send(panel());
    assert.equal(h.els.status.textContent, 'Off');
    h.els.power.onclick();
    assert.deepEqual({ ...h.posted.at(-1) }, { type: 'cmd', cmd: 'toggle' });
    h.send(panel({ on: true }));
    assert.equal(h.els.status.textContent, 'On');
    assert.equal(h.els.vol.hidden, false, 'volume shows while on');
  });

  it('answering a question sends the whole setup', () => {
    const h = loadPlayer(false);
    h.send(panel());
    const yes = h.els.setup.children[0].children[1].children.find((b: any) => text(b) === 'Yes');
    yes.onclick();
    assert.deepEqual(JSON.parse(JSON.stringify(h.posted.at(-1))), { type: 'setup', setup: { talk: 'yes', energy: 'ok', sound: 'auto' } });
  });

  it('the Sound dropdown lists Auto first, then every sound; choosing one sends it', () => {
    const h = loadPlayer(false);
    h.send(panel());
    const names = h.els.soundSelect.children.map(text);
    assert.equal(names[0], 'Auto: Clock ticking');
    assert.equal(names.length, SOUNDS.length + 2, 'Auto, every sound, and Choose a sound file...');
    assert.equal(names.at(-1), 'Choose a sound file...');
    assert.equal(h.els.soundSelect.value, 'auto');
    h.els.soundSelect.value = 'ocean';
    h.els.soundSelect.onchange();
    assert.deepEqual(JSON.parse(JSON.stringify(h.posted.at(-1))), { type: 'setup', setup: { talk: 'no', energy: 'ok', sound: 'ocean' } });
  });

  it('a sound with a study shows it; the citation opens the paper; others show none', () => {
    const h = loadPlayer(false);
    h.send(panel({ on: true, sound: { kind: 'focusMusic', name: 'Focus music', why: 'Your pick', auto: false, source: MUSIC.source } }));
    assert.equal(h.els.source.hidden, false);
    const link = findButton(h.els.source, 'Woods et al. 2024');
    assert.match(link.title, /pulse depth is an estimate/);
    link.onclick();
    assert.deepEqual({ ...h.posted.at(-1) }, { type: 'source', id: 'woods2024' });
    h.send(panel({ on: true }));
    assert.equal(h.els.source.hidden, true);
  });

  it('first run: the loudness card plays pink noise at the cap; Done retires it', async () => {
    const h = loadPlayer(false);
    h.send(panel({ loudness: true, maxVolume: 0.42 }));
    assert.equal(h.els.loud.hidden, false);
    const play = findButton(h.els.loudActions, 'Play test sound');
    assert.ok(findButton(h.els.loudActions, 'Skip'), 'skippable');
    play.onclick();
    await sleep(10);
    assert.equal(h.engine().testing(), true);
    assert.equal(h.gains[0].gain.value, 0.42, 'test level = the cap');
    assert.equal(h.oscillators.length, 0, 'steady pink, no pulse');
    assert.match(h.els.loudText.textContent, /arm's length/);
    findButton(h.els.loudActions, 'Done').onclick();
    assert.equal(h.engine().testing(), false);
    assert.deepEqual({ ...h.posted.at(-1) }, { type: 'cmd', cmd: 'loudnessDone' });
  });

  it('the loudness card is hidden while Focus is on', () => {
    const h = loadPlayer(false);
    h.send(panel({ loudness: true, on: true }));
    assert.equal(h.els.loud.hidden, true);
  });
});
