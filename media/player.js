// @ts-check
/* global acquireVsCodeApi */
/**
 * Focus panel: sound engine + UI (runs inside the webview view in the activity bar).
 *
 * Clock, ocean, rain, stream, night, fire, train and steam are real recordings (media/sounds,
 * BigSoundBank CC0), each already a seamless loop; the noises are generated here:
 *   looped buffer ─► highpass ─► level ─► fade ─► out
 * Recorded sounds are never replaced by generated ones: if a recording cannot load, the panel says
 * so. None is pulsed.
 *
 * Focus music (modelled on Woods et al. 2024), generated at 120 BPM:
 *   pads + bass + soft kick/hat ─► bus ─┬──────────────────────────────────► sum ─► level
 *                                       └► bandpass 200 Hz-1 kHz ─► band gain ─┘
 *                                                       LFO 16 Hz ─► depth/2 ─┘
 *   The LFO, started a quarter cycle before a beat, peaks on every 32nd note.
 * Loudness check: pink noise at the cap (maxVolume).
 *
 * `level` never exceeds maxVolume; the other gains stay at or below 1, so output stays under the cap.
 */
(function () {
  'use strict';

  // @ts-ignore provided by VS Code
  const vscode = acquireVsCodeApi();
  const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));
  const ui = {
    power: $('power'),
    status: $('status'),
    soundName: $('soundName'),
    why: $('why'),
    soundSelect: $('soundSelect'),
    source: $('source'),
    vol: $('vol'),
    setup: $('setup'),
    prep: $('prep'),
    loud: $('loud'),
    loudText: $('loudText'),
    loudActions: $('loudActions'),
    blocked: $('blocked'),
    start: $('start'),
    note: $('note'),
    tip: $('tip'),
    tipClose: $('tipClose')
  };

  /** Schedule notes this far ahead (s), so a throttled timer in a hidden side bar never starves it. */
  const LOOKAHEAD_S = 1.5;
  const SCHEDULE_MS = 200;
  const BAND_LOW_HZ = 200;
  const BAND_HIGH_HZ = 1000;

  /** @type {AudioContext | null} */ let ctx = null;
  /** Bumped by every play and stop, so a recording that finishes loading late is ignored. */
  let playToken = 0;
  /** @type {GainNode | null} */ let level = null;
  /** @type {GainNode | null} */ let fade = null;
  /** @type {AnalyserNode | null} */ let analyser = null;
  /** @type {{ src: AudioBufferSourceNode, hp: BiquadFilterNode } | null} */ let steady = null;
  /** @type {any} */ let gen = null; // pulsed-music generator state
  /** @type {Record<string, AudioBuffer>} */ const buffers = {};

  let playing = false;
  let testing = false;
  let audible = true;
  /** @type {{ name: string, source: any } | null} */ let playInfo = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */ let stopTimer;

  /** @type {any} */ let session = null; // PanelState from the extension
  let lastSourceKey = '';
  let lastLoudKey = '';

  const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (/** @type {number} */ v, /** @type {number} */ lo, /** @type {number} */ hi) =>
    Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
  /** Hard cap: never above maxVolume, never above 1. */
  const capGain = (/** @type {number} */ gain, /** @type {number} */ max) => clamp(Math.min(gain, max, 1), 0, 1);
  const midiHz = (/** @type {number} */ m) => 440 * Math.pow(2, (m - 69) / 12);

  function ensureContext() {
    if (ctx) return ctx;
    ctx = new AudioContext();
    level = ctx.createGain();
    level.gain.value = 0;
    fade = ctx.createGain();
    fade.gain.value = 0;
    level.connect(fade);
    fade.connect(ctx.destination);
    if (typeof ctx.createAnalyser === 'function') {
      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      fade.connect(analyser);
    }
    ctx.addEventListener('statechange', reportState);
    return ctx;
  }

  // ------------------------------------------------------------ sound buffers

  /** The noises are the only generated background sounds (pink/white/brown). */
  /** @type {Record<string, string>} */
  const ENGINE = { balanced: 'pink', bright: 'white', dark: 'brown' };
  /** Loop length (s) and loudness (RMS) per buffer. The quiet rooms are meant to stay quiet. */
  /** @type {Record<string, { s: number, rms: number }>} */
  const SPEC = { white: { s: 8, rms: 0.2 }, pink: { s: 8, rms: 0.2 }, brown: { s: 8, rms: 0.2 } };

  /**
   * Stereo loop, normalized to its loudness (and never clipping), with the tail cross-faded into the
   * head so the seam is inaudible. Only the current sound stays cached; long buffers are large.
   * @param {string} kind
   */
  function loopBuffer(kind) {
    const c = ensureContext();
    const k = SPEC[kind] ? kind : 'pink';
    const key = `${k}@${c.sampleRate}`;
    if (buffers[key]) return buffers[key];
    const rate = c.sampleRate;
    const spec = SPEC[k];
    const len = Math.floor(rate * spec.s);
    const xf = Math.floor(rate * 0.25);
    const L = new Float32Array(len + xf);
    const R = new Float32Array(len + xf);
    fill(k, L, R);
    const buf = c.createBuffer(2, len, rate);
    const outs = [buf.getChannelData(0), buf.getChannelData(1)];
    let sum = 0;
    let peak = 0;
    [L, R].forEach((raw, ch) => {
      const out = outs[ch];
      out.set(raw.subarray(0, len));
      for (let i = 0; i < xf; i++) {
        const t = (i / xf) * (Math.PI / 2);
        out[i] = raw[len + i] * Math.cos(t) + raw[i] * Math.sin(t);
      }
      for (let i = 0; i < len; i++) {
        sum += out[i] * out[i];
        peak = Math.max(peak, Math.abs(out[i]));
      }
    });
    const rms = Math.sqrt(sum / (2 * len)) || 1;
    const gain = Math.min(spec.rms / rms, 0.95 / (peak || 1));
    for (const out of outs) for (let i = 0; i < len; i++) out[i] *= gain;
    for (const other of Object.keys(buffers)) {
      if (other !== `hat@${rate}` && other !== `pink@${rate}`) delete buffers[other];
    }
    buffers[key] = buf;
    return buf;
  }

  /** @param {string} kind @param {Float32Array} L @param {Float32Array} R */
  function fill(kind, L, R) {
    generateNoise(/** @type {'white' | 'pink' | 'brown'} */ (kind), L);
    generateNoise(/** @type {'white' | 'pink' | 'brown'} */ (kind), R);
  }

  /**
   * @param {'white' | 'pink' | 'brown'} color
   * @param {Float32Array} out
   */
  function generateNoise(color, out) {
    if (color === 'white') {
      for (let i = 0; i < out.length; i++) out[i] = Math.random() * 2 - 1;
      return;
    }
    if (color === 'pink') {
      // Paul Kellet's refined pink filter.
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < out.length; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.016898;
        out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
        b6 = w * 0.115926;
      }
      return;
    }
    // Brown: leaky integrated white noise.
    let last = 0;
    for (let i = 0; i < out.length; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.02 * w) / 1.02;
      out[i] = last * 3.5;
    }
  }

  /** Short white-noise burst for the hi-hat. */
  function hatBuffer() {
    const c = ensureContext();
    const key = `hat@${c.sampleRate}`;
    if (buffers[key]) return buffers[key];
    const len = Math.max(1, Math.floor(c.sampleRate * 0.06));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    buffers[key] = buf;
    return buf;
  }

  // ------------------------------------------------------------ steady sources

  /** @param {string} kind engine buffer name */
  function startSteady(kind) {
    const c = ensureContext();
    const src = c.createBufferSource();
    src.buffer = loopBuffer(kind);
    src.loop = true;
    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 20;
    src.connect(hp);
    hp.connect(/** @type {GainNode} */ (level));
    src.start();
    steady = { src, hp };
  }

  // ------------------------------------------------------------ pulsed music

  /**
   * @param {{ bpm?: number, barsPerChord?: number, chords: number[][], bass: number[] }} music
   * @param {{ depth?: number, rateHz?: number }} sound
   */
  function startMusic(music, sound) {
    const c = ensureContext();
    const bpm = clamp(Number(music.bpm) || 120, 40, 200);
    const beat = 60 / bpm;
    const depth = clamp(Number(sound.depth), 0, 0.9);
    const rate = clamp(Number(sound.rateHz), 0, 40);
    const bus = c.createGain();
    bus.gain.value = 1;
    const sum = c.createGain();
    sum.gain.value = 1;
    bus.connect(sum);
    /** @type {AudioNode[]} */ const nodes = [bus, sum];
    const firstBeat = c.currentTime + 0.1;
    /** @type {OscillatorNode | null} */ let lfo = null;
    let lfoStart = 0;
    if (depth > 0 && rate > 0) {
      const center = Math.sqrt(BAND_LOW_HZ * BAND_HIGH_HZ);
      const band = c.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = center;
      band.Q.value = center / (BAND_HIGH_HZ - BAND_LOW_HZ);
      const bandGain = c.createGain();
      bandGain.gain.value = -depth / 2; // + LFO (±depth/2) → swings between -depth and 0
      lfo = c.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = rate;
      const lfoGain = c.createGain();
      lfoGain.gain.value = depth / 2;
      lfo.connect(lfoGain);
      lfoGain.connect(bandGain.gain);
      bus.connect(band);
      band.connect(bandGain);
      bandGain.connect(sum);
      // Phase lock: a sine starting here peaks a quarter cycle later, on the first beat, and
      // (rate × beat being whole cycles) on every 32nd note after it.
      lfoStart = firstBeat - 1 / (4 * rate);
      lfo.start(lfoStart);
      nodes.push(band, bandGain, lfo, lfoGain);
    }
    sum.connect(/** @type {GainNode} */ (level));
    gen = {
      bus,
      sum,
      nodes,
      lfo,
      lfoStart,
      firstBeat,
      beat,
      depth,
      rate,
      barsPerChord: clamp(Math.round(Number(music.barsPerChord) || 2), 1, 8),
      chords: music.chords,
      bass: Array.isArray(music.bass) ? music.bass : [],
      nextBeat: 0,
      /** @type {Set<AudioScheduledSourceNode>} */ sources: new Set(),
      timer: undefined
    };
    scheduleAhead();
    gen.timer = setInterval(scheduleAhead, SCHEDULE_MS);
  }

  function scheduleAhead() {
    const g = gen;
    if (!g || !ctx) return;
    const now = ctx.currentTime;
    let at = g.firstBeat + g.nextBeat * g.beat;
    if (at < now) {
      // After a long timer stall, skip the missed beats rather than play them at once; the grid
      // (and so the phase lock with the LFO) is kept.
      g.nextBeat = Math.ceil((now - g.firstBeat) / g.beat);
      at = g.firstBeat + g.nextBeat * g.beat;
    }
    while (at < now + LOOKAHEAD_S) {
      scheduleBeat(g, g.nextBeat, at);
      g.nextBeat++;
      at = g.firstBeat + g.nextBeat * g.beat;
    }
  }

  /**
   * One beat of a 4/4 bar: chord + bass on the first beat of a chord, soft kick on beats 1 and
   * 3, a quiet hat on every off-beat 8th. No lead melody.
   * @param {any} g @param {number} n @param {number} at
   */
  function scheduleBeat(g, n, at) {
    const inBar = n % 4;
    const bar = Math.floor(n / 4);
    const chordIndex = Math.floor(bar / g.barsPerChord) % g.chords.length;
    if (inBar === 0 && bar % g.barsPerChord === 0) {
      const dur = g.barsPerChord * 4 * g.beat;
      pad(g, g.chords[chordIndex] || [], at, dur);
    }
    if (inBar === 0 && typeof g.bass[chordIndex] === 'number') bassNote(g, g.bass[chordIndex], at, 4 * g.beat - 0.05);
    if (inBar === 0 || inBar === 2) kick(g, at);
    hat(g, at + g.beat / 2, inBar === 3 ? 0.03 : 0.022);
  }

  /** @param {any} g @param {AudioScheduledSourceNode} src @param {AudioNode[]} chain */
  function track(g, src, chain) {
    g.sources.add(src);
    src.onended = () => {
      g.sources.delete(src);
      chain.forEach((node) => node.disconnect());
    };
  }

  /** Soft pad: two slightly detuned triangles per note, slow attack, long release. */
  function pad(/** @type {any} */ g, /** @type {number[]} */ notes, /** @type {number} */ at, /** @type {number} */ dur) {
    const c = /** @type {AudioContext} */ (ctx);
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1500;
    lp.connect(g.bus);
    const env = c.createGain();
    const peak = 0.045;
    const end = at + dur + 1.2;
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(peak, at + 0.9);
    env.gain.setValueAtTime(peak, at + dur);
    env.gain.linearRampToValueAtTime(0, end);
    env.connect(lp);
    let last = null;
    for (const m of notes) {
      for (const cents of [-5, 5]) {
        const osc = c.createOscillator();
        osc.type = 'triangle';
        osc.frequency.value = midiHz(m) * Math.pow(2, cents / 1200);
        osc.connect(env);
        osc.start(at);
        osc.stop(end);
        g.sources.add(osc);
        osc.onended = () => g.sources.delete(osc);
        last = osc;
      }
    }
    if (last) {
      const final = last;
      final.onended = () => {
        g.sources.delete(final);
        env.disconnect();
        lp.disconnect();
      };
    }
  }

  function bassNote(/** @type {any} */ g, /** @type {number} */ m, /** @type {number} */ at, /** @type {number} */ dur) {
    const c = /** @type {AudioContext} */ (ctx);
    const osc = c.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = midiHz(m);
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 450;
    const env = c.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.2, at + 0.04);
    env.gain.linearRampToValueAtTime(0.12, at + dur * 0.6);
    env.gain.linearRampToValueAtTime(0, at + dur);
    osc.connect(lp);
    lp.connect(env);
    env.connect(g.bus);
    osc.start(at);
    osc.stop(at + dur + 0.02);
    track(g, osc, [osc, lp, env]);
  }

  /** Soft, low kick: a short sine drop. */
  function kick(/** @type {any} */ g, /** @type {number} */ at) {
    const c = /** @type {AudioContext} */ (ctx);
    const osc = c.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(110, at);
    osc.frequency.exponentialRampToValueAtTime(45, at + 0.12);
    const env = c.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.3, at + 0.005);
    env.gain.exponentialRampToValueAtTime(0.001, at + 0.35);
    osc.connect(env);
    env.connect(g.bus);
    osc.start(at);
    osc.stop(at + 0.4);
    track(g, osc, [osc, env]);
  }

  /** Quiet closed hat: a high-passed noise tick. */
  function hat(/** @type {any} */ g, /** @type {number} */ at, /** @type {number} */ gain) {
    const c = /** @type {AudioContext} */ (ctx);
    const src = c.createBufferSource();
    src.buffer = hatBuffer();
    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7000;
    const env = c.createGain();
    env.gain.setValueAtTime(gain, at);
    env.gain.exponentialRampToValueAtTime(0.001, at + 0.045);
    src.connect(hp);
    hp.connect(env);
    env.connect(g.bus);
    src.start(at);
    src.stop(at + 0.06);
    track(g, src, [src, hp, env]);
  }

  function stopMusic() {
    const g = gen;
    if (!g) return;
    gen = null;
    clearInterval(g.timer);
    g.sum.disconnect();
    for (const src of g.sources) {
      try {
        src.stop();
      } catch (_) {
        /* not started or already stopped */
      }
    }
    g.sources.clear();
    if (g.lfo) {
      try {
        g.lfo.stop();
      } catch (_) {
        /* already stopped */
      }
    }
    g.nodes.forEach((/** @type {AudioNode} */ node) => node.disconnect());
  }

  // ------------------------------------------------------------ sources

  function stopSources() {
    if (steady) {
      const s = steady;
      steady = null;
      try {
        s.src.stop();
      } catch (_) {
        /* already stopped */
      }
      s.src.disconnect();
      s.hp.disconnect();
    }
    stopMusic();
  }

  /** @type {{ key: string, buffer: AudioBuffer } | null} */ let recorded = null;
  /** Recording URLs per sound, sent by the extension (used for the panel's Real recording label). */
  /** @type {Record<string, { url: string, loop: number }>} */ let recordings = {};

  /**
   * A real recording (media/sounds), already a seamless loop: decoded once, trimmed to its exact
   * loop length (dropping any codec padding) and looped. It is never replaced by a generated
   * sound: if it cannot load, the panel says so and the reason goes to the Focus output channel.
   * @param {string} kind @param {{ url?: string, key?: string, data?: Uint8Array, loop: number }} rec (a URL, or bytes of the user's own file; loop 0 = whole file)
   * @param {() => boolean} wanted still needed when loaded?
   */
  async function startRecorded(kind, rec, wanted) {
    const c = ensureContext();
    try {
      const cacheKey = String(rec.url || rec.key);
      let buffer = recorded && recorded.key === cacheKey ? recorded.buffer : null;
      if (!buffer) {
        let bytes;
        if (rec.data) {
          bytes = rec.data.buffer.slice(rec.data.byteOffset, rec.data.byteOffset + rec.data.byteLength);
        } else {
          const res = await fetch(String(rec.url));
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          bytes = await res.arrayBuffer();
        }
        const decoded = await c.decodeAudioData(bytes);
        const frames = Number(rec.loop) > 0 ? Math.min(decoded.length, Math.round(Number(rec.loop) * decoded.sampleRate)) : decoded.length;
        buffer = c.createBuffer(decoded.numberOfChannels, frames, decoded.sampleRate);
        for (let ch = 0; ch < decoded.numberOfChannels; ch++) buffer.getChannelData(ch).set(decoded.getChannelData(ch).subarray(0, frames));
        recorded = { key: cacheKey, buffer };
      }
      if (!wanted() || steady) return; // replaced or stopped while loading
      const src = c.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      const hp = c.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 20;
      src.connect(hp);
      hp.connect(/** @type {GainNode} */ (level));
      src.start();
      steady = { src, hp };
      vscode.postMessage({ type: 'log', text: `playing the ${kind} recording (${(buffer.length / buffer.sampleRate).toFixed(1)} s loop)` });
    } catch (err) {
      vscode.postMessage({ type: 'log', text: `the ${kind} recording could not load: ${String(err)}` });
      if (wanted()) {
        setNote(kind === 'custom' ? 'Your sound file could not be played. MP3 or WAV files work best.' : `The ${kind} recording could not load. Reinstall Focus, or pick another sound.`);
      }
    }
  }

  /** @param {any} msg */
  function startGenerated(msg) {
    const kind = String(msg.kind || 'balanced');
    if (kind === 'focusMusic' && msg.music && Array.isArray(msg.music.chords) && msg.music.chords.length > 0) {
      startMusic(msg.music, { depth: msg.depth, rateHz: msg.rateHz });
    } else {
      // Only the focus music is ever pulsed; everything else is a steady loop.
      const rec = msg.recording;
      const token = playToken;
      if (ENGINE[kind]) startSteady(ENGINE[kind]);
      else if (kind === 'custom') {
        if (msg.custom && msg.custom.data) void startRecorded('custom', { key: msg.custom.key, data: msg.custom.data, loop: 0 }, () => token === playToken && playing);
        else setNote('Choose your sound file first: open the Sound list and pick "Choose a sound file...".');
      }
      else if (rec && typeof rec.url === 'string' && Number(rec.loop) > 0) void startRecorded(kind, rec, () => token === playToken && playing);
      else setNote(`The ${kind} recording is missing. Reinstall Focus, or pick another sound.`);
    }
  }

  // ------------------------------------------------------------ control

  /** @param {number} target @param {number} seconds */
  function rampFade(target, seconds) {
    if (!ctx || !fade) return;
    const t = ctx.currentTime;
    const g = fade.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(target, t + Math.max(0.02, seconds));
  }

  async function resumeOrBlock() {
    const c = ensureContext();
    if (c.state !== 'running') {
      try {
        // resume() never settles while autoplay is blocked, so don't wait for it.
        await Promise.race([c.resume(), sleep(400)]);
      } catch (_) {
        /* reported below */
      }
    }
    reportState();
  }

  function reportState() {
    if (!ctx) return;
    const blocked = playing && ctx.state !== 'running';
    ui.blocked.hidden = !blocked;
    if (blocked) ui.start.focus();
    vscode.postMessage({ type: 'state', state: blocked ? 'blocked' : playing ? 'running' : 'stopped' });
  }

  /** @param {any} msg */
  async function play(msg) {
    const c = ensureContext();
    clearTimeout(stopTimer);
    testing = false; // playing supersedes the loudness check
    if (playing && fade && fade.gain.value > 0.01) {
      rampFade(0, 0.4); // a short crossfade when the sound changes
      await sleep(420);
    }
    stopSources();
    playToken++;
    playing = true;
    audible = msg.audible !== false;
    playInfo = { name: String(msg.name || ''), source: msg.source || null };
    /** @type {GainNode} */ (level).gain.setValueAtTime(capGain(msg.gain, msg.maxVolume), c.currentTime);
    startGenerated(msg);
    rampFade(audible ? 1 : 0, Number(msg.fadeIn) || 2);
    render();
    await resumeOrBlock();
  }

  /** @param {boolean} on @param {number} seconds */
  function setAudible(on, seconds) {
    audible = on;
    if (!ctx || !playing) return;
    rampFade(on ? 1 : 0, seconds);
  }

  /** @param {number} gain @param {number} max */
  function setGain(gain, max) {
    if (!ctx || !level) return;
    const target = capGain(gain, max);
    const g = level.gain;
    const t = ctx.currentTime;
    g.cancelScheduledValues(t);
    if (target < g.value) {
      // Lowered (e.g. a smaller maxVolume): apply at once so the new cap holds immediately.
      g.setValueAtTime(target, t);
    } else {
      // Raised: approach smoothly; setTargetAtTime never overshoots the (capped) target.
      g.setValueAtTime(g.value, t);
      g.setTargetAtTime(target, t, 0.1);
    }
  }

  /** Fade out, then release every source and suspend the context. @param {number} seconds */
  function fadeOutAndRelease(seconds) {
    if (!ctx) return;
    rampFade(0, seconds);
    clearTimeout(stopTimer);
    stopTimer = setTimeout(() => {
      if (playing || testing) return;
      stopSources();
      if (ctx) ctx.suspend().catch(() => undefined);
    }, Math.max(0.05, seconds) * 1000 + 80);
  }

  /** @param {number} seconds */
  function stop(seconds) {
    playToken++;
    playing = false;
    playInfo = null;
    ui.blocked.hidden = true;
    setNote('');
    render();
    fadeOutAndRelease(seconds);
  }

  // ------------------------------------------------------------ loudness check

  /** Pink noise at the cap: the reference level for Focus's generated sound. Started from a click, so autoplay is allowed. */
  function startLoudnessTest() {
    if (playing) return;
    const c = ensureContext();
    clearTimeout(stopTimer);
    stopSources();
    testing = true;
    const max = clamp(session ? Number(session.maxVolume) : 0.5, 0, 1);
    /** @type {GainNode} */ (level).gain.setValueAtTime(capGain(max, max), c.currentTime);
    startSteady('pink');
    rampFade(1, 0.4);
    c.resume().catch(() => undefined);
  }

  function stopLoudnessTest() {
    if (!testing) return;
    testing = false;
    fadeOutAndRelease(0.3);
  }

  function loudnessDone() {
    stopLoudnessTest();
    lastLoudKey = '';
    vscode.postMessage({ type: 'cmd', cmd: 'loudnessDone' });
  }

  function renderLoudness() {
    const show = !!session && !session.on && (!!session.loudness || testing);
    ui.loud.hidden = !show;
    if (!show) {
      stopLoudnessTest();
      lastLoudKey = '';
      return;
    }
    if (testing && level && ctx) {
      // Follow focus.maxVolume if it changes while the test is playing.
      const max = clamp(Number(session.maxVolume), 0, 1);
      level.gain.setValueAtTime(capGain(max, max), ctx.currentTime);
    }
    const key = testing ? 'testing' : 'offer';
    if (key === lastLoudKey) return;
    lastLoudKey = key;
    if (testing) {
      ui.loudText.textContent =
        "Set your computer's volume so this feels comfortable and you could still hear someone talking at arm's length.";
      ui.loudActions.replaceChildren(
        button('Done', loudnessDone, true),
        button('Stop test', () => {
          stopLoudnessTest();
          renderLoudness();
        })
      );
    } else {
      ui.loudText.textContent =
        "Play a test sound once, then set your computer's volume so it feels comfortable.";
      ui.loudActions.replaceChildren(
        button(
          'Play test sound',
          () => {
            startLoudnessTest();
            renderLoudness();
          },
          true
        ),
        button('Skip', loudnessDone)
      );
    }
  }

  /** @param {string} text */
  function setNote(text) {
    ui.note.textContent = text || '';
    ui.note.hidden = !text;
  }

  // ------------------------------------------------------------ panel UI

  /**
   * @param {string} label
   * @param {() => void} onClick
   * @param {boolean} [primary]
   */
  function button(label, onClick, primary) {
    const b = document.createElement('button');
    b.textContent = label;
    if (primary) b.className = 'primary';
    b.addEventListener('click', onClick);
    return b;
  }

  /** @param {string} text */
  function span(text) {
    const s = document.createElement('span');
    s.textContent = text;
    return s;
  }

  /** @param {string} cmd */
  const command = (cmd) => () => vscode.postMessage({ type: 'cmd', cmd });

  function volumeControl() {
    const wrap = document.createElement('label');
    wrap.className = 'vol';
    wrap.appendChild(span('Volume'));
    const input = /** @type {HTMLInputElement} */ (document.createElement('input'));
    input.type = 'range';
    input.min = '0';
    const max = clamp(session.maxVolume, 0, 1);
    input.max = String(max);
    input.step = '0.01';
    input.value = String(Math.min(session.volume, max));
    input.title = `Capped at ${Math.round(max * 100)}% by focus.maxVolume`;
    input.addEventListener('change', () => vscode.postMessage({ type: 'volume', value: Number(input.value) }));
    wrap.appendChild(input);
    return wrap;
  }

  /** Turn the sound on or off. The click itself lets the audio start. */
  function togglePower() {
    ensureContext().resume().catch(() => undefined);
    if (session) {
      session = Object.assign({}, session, { on: !session.on });
      render();
    }
    vscode.postMessage({ type: 'cmd', cmd: 'toggle' });
  }

  /** @param {Record<string, string>} change */
  function sendSetup(change) {
    if (!session) return;
    const setup = Object.assign({}, session.setup, change);
    session = Object.assign({}, session, { setup });
    render();
    vscode.postMessage({ type: 'setup', setup });
  }

  // ------------------------------------------------------------ questions

  const QUESTIONS = [
    { key: 'talk', title: 'Anyone talking near you?', options: [
      ['no', 'No', 'Quiet around you'], ['yes', 'Yes', 'People talking nearby: Focus picks a water sound that covers speech']] },
    { key: 'energy', title: 'How do you feel?', options: [
      ['low', 'Foggy', 'Tired or slow to start: steady noise can help you focus'], ['ok', 'Okay', 'Normal'],
      ['wired', 'Stressed', 'Tense or wired: nature sounds help you calm down']] }
  ];
  /** @type {{ key: string, value: string, el: HTMLButtonElement }[]} */ const tiles = [];
  let setupBuilt = false;

  function renderSetup() {
    if (!setupBuilt) {
      setupBuilt = true;
      /** @type {HTMLElement[]} */ const parts = [];
      for (const q of QUESTIONS) {
        const wrap = make('div', 'group');
        wrap.appendChild(make('h2', '', q.title));
        const grid = make('div', 'seg');
        for (const [value, label, tip] of q.options) {
          const el = /** @type {HTMLButtonElement} */ (make('button', 'opt', label));
          el.title = tip;
          el.addEventListener('click', () => sendSetup({ [q.key]: value }));
          tiles.push({ key: q.key, value, el });
          grid.appendChild(el);
        }
        wrap.appendChild(grid);
        parts.push(wrap);
      }
      const research = make('div', 'hint research');
      research.appendChild(span('Your answers pick a sound based on published research. '));
      const how = button('How Focus picks', command('howPicks'));
      how.className = 'link';
      how.title = 'Opens the research behind every pick on the Focus extension page';
      research.appendChild(how);
      parts.push(research);
      ui.setup.replaceChildren(...parts);
    }
    for (const t of tiles) t.el.setAttribute('aria-pressed', String(session.setup[t.key] === t.value));
  }

  // ------------------------------------------------------------ sound dropdown

  let selectKey = '';
  const CHOOSE_FILE = '__chooseFile';

  /** "Auto: <Focus's pick>" first, then every sound; picking one sends it at once. */
  function renderSelect() {
    // Focus's research-based pick for your answers is marked as recommended.
    const options = [{ id: 'auto', name: `Auto: ${session.autoName}` }].concat(
      (session.sounds || []).map((/** @type {{ id: string, name: string }} */ s) => (s.name === session.autoName ? { id: s.id, name: `${s.name} (recommended)` } : s))
    );
    options.push({ id: CHOOSE_FILE, name: 'Choose a sound file...' });
    const key = JSON.stringify(options);
    if (key !== selectKey) {
      selectKey = key;
      ui.soundSelect.replaceChildren(
        ...options.map((/** @type {{ id: string, name: string }} */ o) => {
          const el = /** @type {HTMLOptionElement} */ (make('option', '', o.name));
          el.value = o.id;
          return el;
        })
      );
    }
    ui.soundSelect.value = session.setup.sound;
  }

  // ------------------------------------------------------------ clear your head (before a sprint)

  const EXERCISES = [
    { id: 'breathe', name: 'Breathe', time: '1 min', desc: 'Two breaths in, one long breath out.' }
  ];
  /** @type {Record<string, { id: string, lead: string, cite: string, note: string }>} */
  const PREP_SOURCES = {
    breathe: { id: 'balban2023', lead: 'Based on', cite: 'Balban et al. 2023', note: 'People practised 5 minutes a day; this is a 1-minute version.' }
  };
  const BREATH_SECONDS = 56; // 7 full breaths of 8 s

  /** @type {{ open: boolean, timers: any[], voices: AudioBufferSourceNode[], breathing: boolean }} */
  const prep = { open: false, timers: [], voices: [], breathing: false };

  /** @param {string} tag @param {string} [className] @param {string} [text] */
  function make(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  /** @param {() => void} fn @param {number} ms */
  function later(fn, ms) {
    prep.timers.push(setTimeout(fn, ms));
  }

  function stopPrepSound() {
    for (const voice of prep.voices) {
      try {
        voice.stop();
      } catch (_) {
        /* already stopped */
      }
    }
    prep.voices = [];
    prep.breathing = false;
  }

  /** Breath sound clips (media/sounds/breath-*.mp3), sent by the extension: name -> URL. */
  /** @type {Record<string, string>} */ let clips = {};
  /** @type {Record<string, AudioBuffer>} */ const clipBuffers = {};

  /** @param {string} name */
  async function loadClip(name) {
    if (clipBuffers[name]) return clipBuffers[name];
    if (!clips[name]) throw new Error(`${name} is missing`);
    const res = await fetch(clips[name]);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    clipBuffers[name] = await ensureContext().decodeAudioData(await res.arrayBuffer());
    return clipBuffers[name];
  }

  /** Plays one breath clip once, at the user's volume and never above the cap. @param {string} name */
  function playClip(name) {
    const buffer = clipBuffers[name];
    if (!buffer || !ctx) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = capGain(Number(session.volume) || 0.3, Number(session.maxVolume) || 0.5);
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start();
    prep.voices.push(src);
    src.onended = () => {
      prep.voices = prep.voices.filter((v) => v !== src);
    };
  }

  /** Close the running exercise and show the three buttons again. */
  function endExercise() {
    prep.timers.forEach(clearTimeout);
    prep.timers = [];
    stopPrepSound();
    prep.open = false;
    showMenu();
  }

  /** The bottom section: three exercises you can use any time, before or during a sprint. */
  function showMenu() {
    const row = make('div', 'calmrow');
    for (const ex of EXERCISES) {
      const b = button(`${ex.name} · ${ex.time}`, () => {
        prep.timers.forEach(clearTimeout);
        prep.timers = [];
        stopPrepSound();
        prep.open = true;
        runBreathe();
      });
      b.title = `${ex.time} · ${ex.desc}`;
      row.appendChild(b);
    }
    ui.prep.replaceChildren(make('h2', '', 'Clear your head'), row);
  }

  /**
   * Shared layout: title, progress line, visual, cue, extra controls, Done, source.
   * @param {string} id @param {HTMLElement | null} stage @param {HTMLElement} cue @param {HTMLElement | null} extra @param {number} seconds
   */
  function frame(id, stage, cue, extra, seconds) {
    const bar = make('div', 'pbar');
    const fill = make('span');
    bar.appendChild(fill);
    const done = button('Done', endExercise);
    done.className = 'link';
    const ex = EXERCISES.find((e) => e.id === id);
    const src = PREP_SOURCES[id];
    const link = button(src.cite, () => vscode.postMessage({ type: 'source', id: src.id }));
    link.className = 'link';
    link.title = 'Opens the paper in your browser';
    const source = make('div', 'src');
    source.appendChild(span(`${src.lead} `));
    source.appendChild(link);
    source.appendChild(span(`. ${src.note}`));
    /** @type {HTMLElement[]} */ const parts = [make('h2', '', ex ? `${ex.name} · ${ex.time}` : 'Clear your head')];
    if (seconds) parts.push(bar);
    if (stage) parts.push(stage);
    parts.push(cue);
    if (extra) parts.push(extra);
    parts.push(done, source);
    ui.prep.replaceChildren(...parts);
    if (seconds) {
      fill.style.transition = `width ${seconds}s linear`;
      later(() => {
        fill.style.width = '100%';
      }, 30);
      later(endExercise, seconds * 1000);
    }
  }

  /** Cyclic sighing: a double inhale through the nose, then a long exhale (Balban et al. 2023). */
  function runBreathe() {
    const stage = make('div', 'stage');
    stage.innerHTML =
      '<svg viewBox="0 0 200 200" aria-hidden="true"><circle class="guide" cx="100" cy="100" r="92"/><circle class="ring" cx="100" cy="100" r="86"/></svg>';
    const ring = /** @type {any} */ (stage.querySelector('.ring'));
    const cue = make('div', 'cue', 'Breathe in through your nose');
    cue.setAttribute('aria-live', 'polite');
    frame('breathe', stage, cue, null, BREATH_SECONDS);
    // Real breath sounds (two nose inhales, one long mouth exhale) play with each step.
    const c = ensureContext();
    c.resume().catch(() => undefined);
    /** @type {Array<[string, number, number, string]>} text, ring scale, seconds, breath clip */
    const steps = [
      ['Breathe in through your nose', 0.8, 2, 'breath-in'],
      ['A little more', 1, 1, 'breath-top'],
      ['Long, slow breath out through your mouth', 0.42, 5, 'breath-out']
    ];
    prep.breathing = true;
    let i = 0;
    const step = () => {
      if (!prep.breathing) return;
      const [text, scale, sec, clip] = steps[i % steps.length];
      i++;
      cue.textContent = text;
      if (ring) {
        ring.style.transition = `transform ${sec}s ease-in-out`;
        ring.style.transform = `scale(${scale})`;
      }
      playClip(clip);
      later(step, sec * 1000);
    };
    if (ring) ring.style.transform = 'scale(0.42)';
    Promise.all(steps.map((s) => loadClip(s[3])))
      .catch((err) => vscode.postMessage({ type: 'log', text: `breath sounds could not load (${String(err)}); breathing guide runs silently` }))
      .then(() => {
        if (prep.breathing) later(step, 60);
      });
  }


  if (typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', (/** @type {any} */ e) => {
      if (e.key === 'Escape' && prep.open) endExercise();
    });
  }

  /** "Real recording · Related to <Haapakangas et al. 2011>"; the cite opens the paper. */
  function renderSource() {
    const s = session && session.sound;
    const src = s ? s.source : null;
    const real = !!(s && recordings[s.kind]);
    if (!real && (!src || !src.id)) {
      ui.source.hidden = true;
      lastSourceKey = '';
      return;
    }
    const key = JSON.stringify([real, src]);
    if (key === lastSourceKey) return;
    lastSourceKey = key;
    /** @type {HTMLElement[]} */ const parts = [];
    if (real) parts.push(span('Real recording'));
    if (src && src.id) {
      const link = button(String(src.cite), () => vscode.postMessage({ type: 'source', id: src.id }));
      link.className = 'link';
      link.title = `${src.title}${src.note ? `. Note: ${src.note}` : ''}. Opens in your browser.`;
      parts.push(span(`${real ? ' · ' : ''}${src.lead} `), link);
    }
    ui.source.replaceChildren(...parts);
    ui.source.hidden = false;
  }

  let volKey = '';
  function renderVolume() {
    const s = session;
    ui.vol.hidden = !s.on;
    const key = JSON.stringify([s.on, s.volume, s.maxVolume]);
    if (!s.on || key === volKey) return; // keep slider drags stable
    volKey = key;
    ui.vol.replaceChildren(volumeControl());
  }

  function render() {
    const s = session;
    if (!s) return;
    ui.power.setAttribute('aria-checked', String(!!s.on));
    ui.status.textContent = s.on ? 'On' : 'Off';
    ui.soundName.textContent = s.sound ? s.sound.name : '';
    ui.soundName.className = s.on ? 'sname' : 'sname off';
    ui.why.textContent = s.sound ? s.sound.why : '';
    ui.tip.hidden = !s.showTip;
    renderSource();
    renderVolume();
    renderSelect();
    renderSetup();
    renderLoudness();
  }

  // ------------------------------------------------------------ wiring

  ui.power.addEventListener('click', togglePower);
  ui.soundSelect.addEventListener('change', () => {
    const value = String(ui.soundSelect.value);
    if (value === CHOOSE_FILE) {
      ui.soundSelect.value = session ? session.setup.sound : 'auto';
      vscode.postMessage({ type: 'cmd', cmd: 'chooseFile' });
    } else sendSetup({ sound: value });
  });
  ui.start.addEventListener('click', async () => {
    const c = ensureContext();
    try {
      await c.resume();
    } catch (_) {
      /* reported below */
    }
    reportState();
  });
  ui.tipClose.addEventListener('click', command('dismissTip'));

  window.addEventListener('message', (event) => {
    const msg = event.data || {};
    switch (msg.type) {
      case 'play':
        void play(msg);
        break;
      case 'audible':
        setAudible(!!msg.on, Number(msg.seconds) || 1);
        break;
      case 'gain':
        setGain(Number(msg.gain), Number(msg.maxVolume));
        break;
      case 'stop':
        stop(Number(msg.seconds) || 1);
        break;
      case 'note':
        setNote(String(msg.text || ''));
        break;
      case 'session':
        session = msg.state;
        render();
        break;
      case 'recordings':
        recordings = msg.map && typeof msg.map === 'object' ? msg.map : {};
        clips = msg.clips && typeof msg.clips === 'object' ? msg.clips : {};
        render();
        break;
    }
  });

  // Test hook: read-only view of the generator (used by the unit tests' VM harness).
  /** @type {any} */ (window).__focusEngine = {
    music: () => gen,
    steady: () => steady,
    testing: () => testing
  };

  // VS Code can report the window as unfocused while you click inside this panel; tell the
  // extension, so the leash does not mute the sound while you use Focus itself.
  /** @type {any} */ (window).onfocus = () => vscode.postMessage({ type: 'panelFocus', focused: true });
  /** @type {any} */ (window).onblur = () => vscode.postMessage({ type: 'panelFocus', focused: false });

  showMenu();
  vscode.postMessage({ type: 'ready' });
  if (typeof document.hasFocus === 'function' && document.hasFocus()) vscode.postMessage({ type: 'panelFocus', focused: true });
})();
