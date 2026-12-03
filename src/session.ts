/**
 * Session orchestration: the on/off switch, which sound plays (Focus's pick or yours), the
 * window-focus fade, Do Not Disturb, optional mode themes, and crash recovery.
 *
 * Everything VS Code-specific is injected (see `SessionUI`, `PlayerPort`, `ThemePort`), so this
 * file has no runtime `vscode` import and is unit-tested with fakes.
 *
 * Crash safety: a lock `{ owner, heartbeat, dnd }` lives in globalState while Focus is on. The
 * owning window refreshes the heartbeat; any window that activates and finds a stale lock restores
 * themes and toggles DND back. A fresh lock (another live window) is left alone and re-checked
 * later.
 */
import {
  clamp,
  musicVariation,
  outputGain,
  planSound,
  readSetup,
  ANC_TIP_KEY,
  DEFAULT_SETUP,
  LOUDNESS_KEY,
  SETUP_KEY,
  SOUNDS,
  SOUND_NAME,
  type MusicVariation,
  type Setup,
  type SoundKind,
  type SoundPlan,
  type SourceView,
  type ThemeMode
} from './profile';
import type { KeyValueStore } from './theme';

export interface FocusSettings {
  volume: number;
  maxVolume: number;
  doNotDisturb: boolean;
  themeShift: boolean;
  /** `focus.customSound`: an audio file on the user's computer ("My sound file"). */
  customSound?: string;
}

export interface PlayRequest {
  kind: SoundKind;
  name: string;
  source?: SourceView;
  /** Focus music only. */
  depth: number;
  rateHz: number;
  bpm: number;
  music?: MusicVariation;
  gain: number;
  maxVolume: number;
  /** False while VS Code is not in front (the sound starts faded out). */
  audible: boolean;
  fadeInSeconds: number;
  /** "My sound file" only: the file to play. */
  file?: string;
}

export interface PlayerPort {
  play(req: PlayRequest): Promise<void> | void;
  setAudible(on: boolean, fadeSeconds: number): void;
  setGain(gain: number, maxVolume: number): void;
  stop(fadeSeconds: number): void;
  /** Everything the Focus panel shows; sent on every render. */
  showSession(state: PanelState): void;
}

/** What the Focus panel renders. */
export interface PanelState {
  on: boolean;
  setup: Setup;
  /** What plays now, or would play when switched on. */
  sound: { kind: SoundKind; name: string; why: string; auto: boolean; source?: SourceView };
  /** Focus's own pick right now (shown on the Auto option). */
  autoName: string;
  sounds: Array<{ id: SoundKind; name: string }>;
  showTip: boolean;
  /** Offer the one-time loudness check (only while off). */
  loudness: boolean;
  volume: number;
  maxVolume: number;
}

export interface ThemePort {
  apply(mode: ThemeMode): Promise<void>;
  restore(): Promise<void>;
  isDirty(): boolean;
}

export interface ChipView {
  text: string;
  tooltip: string;
  command: string;
}

export interface SessionUI {
  confirmTakeover(): Promise<boolean>;
  render(chip: ChipView): void;
  toggleDnd(): Promise<void>;
  notify(kind: 'info' | 'warning' | 'error', message: string): void;
  windowFocused(): boolean;
}

export interface Timers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SessionDeps {
  ui: SessionUI;
  player: PlayerPort;
  theme: ThemePort;
  store: KeyValueStore;
  settings: () => FocusSettings;
  /** Unique per activation; identifies this window's lock. */
  ownerId: string;
  now?: () => number;
  timers?: Timers;
  random?: () => number;
}

export interface SessionLock {
  owner: string;
  heartbeat: number;
  /** True once DND was toggled for this session (persisted before the toggle). */
  dnd: boolean;
}

export const SESSION_KEY = 'focus.session';
/** Index of the last focus-music variation; each play takes the next one. */
export const VARIATION_KEY = 'focus.variation';

export const HEARTBEAT_MS = 10_000;
export const STALE_MS = 30_000;
/** How often Focus re-checks the local time for its own pick. */
export const CLOCK_MS = 60_000;

export const FADE = {
  start: 2,
  blur: 2.5,
  refocus: 1.2,
  stop: 1.5
} as const;

const defaultTimers: Timers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as NodeJS.Timeout),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout)
};

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class Session {
  private on = false;
  private generation = 0;
  private starting = false;
  private plan: SoundPlan | undefined;
  private themeOn = false;
  private focused: boolean;
  private panelFocused = false;
  private loudnessOffer = false;
  private dndStep: Promise<void> = Promise.resolve();
  private heartbeatHandle: unknown;
  private clockHandle: unknown;
  private watchHandle: unknown;
  private readonly now: () => number;
  private readonly timers: Timers;
  private readonly random: () => number;

  constructor(private readonly d: SessionDeps) {
    this.now = d.now ?? Date.now;
    this.timers = d.timers ?? defaultTimers;
    this.random = d.random ?? Math.random;
    this.focused = d.ui.windowFocused();
  }

  get isOn(): boolean {
    return this.on;
  }

  /** The saved answers (talking nearby, energy, sound). */
  setup(): Setup {
    return readSetup(this.d.store.get(SETUP_KEY)) ?? DEFAULT_SETUP;
  }

  // ---------------------------------------------------------------- commands

  toggle(): Promise<void> {
    return this.on ? this.stop() : this.start();
  }

  async start(): Promise<void> {
    if (this.on || this.starting) return;
    this.starting = true;
    try {
      const lock = this.d.store.get<SessionLock>(SESSION_KEY);
      if (lock && lock.owner !== this.d.ownerId && !this.isStale(lock)) {
        if (!(await this.d.ui.confirmTakeover())) return;
      }
      const leftover = this.d.store.get<SessionLock>(SESSION_KEY);
      if (leftover && leftover.owner !== this.d.ownerId) {
        this.clearWatch();
        await this.recover(leftover);
      }
      await this.begin();
    } catch (err) {
      this.d.ui.notify('error', `Focus could not turn on: ${errorText(err)}`);
      await this.teardown();
    } finally {
      this.starting = false;
    }
  }

  async stop(): Promise<void> {
    if (!this.on) return;
    await this.teardown();
  }

  /** The panel changed an answer or the sound. Saved; while on, the sound follows right away. */
  async change(setup: Setup): Promise<void> {
    await this.d.store.update(SETUP_KEY, setup);
    if (this.on) this.replan();
    else this.render();
  }

  /** Re-check the local time (public for tests; runs every minute while on). */
  checkTime(): void {
    if (this.on) this.replan();
  }

  /** Music as a leash: silence when VS Code loses focus, sound back on return. */
  setWindowFocused(focused: boolean): void {
    const before = this.hearing();
    this.focused = focused;
    this.focusChanged(before);
  }

  /**
   * The Focus panel itself has keyboard focus. VS Code can report the window as unfocused while
   * the user clicks inside a webview, so the panel counts as being in VS Code.
   */
  setPanelFocused(focused: boolean): void {
    const before = this.hearing();
    this.panelFocused = focused;
    this.focusChanged(before);
  }

  /** Re-read settings: the volume cap applies immediately, theme switching can be toggled. */
  settingsChanged(): void {
    if (this.on && this.plan) {
      const s = this.d.settings();
      this.d.player.setGain(outputGain(s.volume, s.maxVolume), s.maxVolume);
      if (s.themeShift !== this.themeOn) {
        this.themeOn = s.themeShift;
        const work = s.themeShift ? this.d.theme.apply(this.plan.theme) : this.d.theme.restore();
        work.catch((err) => this.d.ui.notify('error', `Focus could not update themes: ${errorText(err)}`));
      }
    }
    this.render();
  }

  /** Re-apply the mode's themes, e.g. after `focus.modeThemes` changed. */
  refreshTheme(): void {
    if (!this.on || !this.plan || !this.themeOn) return;
    this.d.theme
      .apply(this.plan.theme)
      .catch((err) => this.d.ui.notify('error', `Focus could not update themes: ${errorText(err)}`));
  }

  /** Show the loudness check in the panel again (only while off). */
  offerLoudnessCheck(): boolean {
    if (this.on) {
      this.d.ui.notify('info', 'Turn Focus off first, then run the loudness check.');
      return false;
    }
    this.loudnessOffer = true;
    this.render();
    return true;
  }

  /** The loudness check was done or skipped: never offered again unless asked for. */
  async loudnessDone(): Promise<void> {
    this.loudnessOffer = false;
    await this.d.store.update(LOUDNESS_KEY, true);
    this.render();
  }

  /** Called on activation: restore what a crashed or killed session left behind. */
  async recoverOnStartup(): Promise<void> {
    const lock = this.d.store.get<SessionLock>(SESSION_KEY);
    if (!lock) {
      if (this.d.theme.isDirty()) await this.safeRestoreTheme();
      return;
    }
    if (lock.owner === this.d.ownerId) return;
    if (this.isStale(lock)) await this.recover(lock);
    else this.watch(lock);
  }

  /** Called from `deactivate`: put every setting back before the window goes away. */
  async shutdown(): Promise<void> {
    this.clearWatch();
    if (!this.on) return;
    this.halt();
    this.d.player.stop(0.1);
    await this.cleanup();
  }

  render(): void {
    this.d.ui.render(this.chip());
    this.d.player.showSession(this.panelState());
  }

  /** Status-bar chip: what is playing. Clicking it opens the Focus panel. */
  chip(): ChipView {
    if (!this.on || !this.plan) {
      return { text: '$(mute) Focus', tooltip: 'Focus sound is off. Click to open Focus.', command: 'focus.showPanel' };
    }
    return {
      text: `$(unmute) ${this.plan.name}`,
      tooltip: `Focus sound is on: ${this.plan.name}\n${this.plan.why}\nClick to open Focus`,
      command: 'focus.showPanel'
    };
  }

  panelState(): PanelState {
    const s = this.d.settings();
    const setup = this.setup();
    const date = new Date(this.now());
    const plan = this.on && this.plan ? this.plan : planSound(setup, date);
    const customName = s.customSound ? `My sound: ${s.customSound.split(/[\\/]/).pop()}` : '';
    const sound: PanelState['sound'] = { kind: plan.kind, name: plan.kind === 'custom' && customName ? customName : plan.name, why: plan.why, auto: plan.auto };
    if (plan.source) sound.source = plan.source;
    return {
      on: this.on,
      setup,
      sound,
      autoName: planSound({ ...setup, sound: 'auto' }, date).name,
      // "My sound file" is listed once a file is chosen.
      sounds: SOUNDS.filter((id) => id !== 'custom' || customName).map((id) => ({ id, name: id === 'custom' ? customName : SOUND_NAME[id] })),
      showTip: !this.d.store.get<boolean>(ANC_TIP_KEY),
      loudness: !this.on && (this.loudnessOffer || !this.d.store.get<boolean>(LOUDNESS_KEY)),
      volume: clamp(s.volume, 0, 1),
      maxVolume: clamp(s.maxVolume, 0, 1)
    };
  }

  // ---------------------------------------------------------------- internals

  private hearing(): boolean {
    return this.focused || this.panelFocused;
  }

  private focusChanged(before: boolean): void {
    const now = this.hearing();
    if (now === before || !this.on) return;
    this.d.player.setAudible(now, now ? FADE.refocus : FADE.blur);
  }

  private async begin(): Promise<void> {
    const s = this.d.settings();
    this.generation++;
    const gen = this.generation;
    this.on = true;
    this.themeOn = s.themeShift;
    this.loudnessOffer = false;
    const lock: SessionLock = { owner: this.d.ownerId, heartbeat: this.now(), dnd: false };
    await this.d.store.update(SESSION_KEY, lock); // before any change, so a crash is recoverable
    // The loudness check is offered before the first use only.
    if (!this.d.store.get<boolean>(LOUDNESS_KEY)) void this.d.store.update(LOUDNESS_KEY, true);
    this.heartbeatHandle = this.timers.setInterval(() => void this.heartbeat(), HEARTBEAT_MS);
    this.clockHandle = this.timers.setInterval(() => this.checkTime(), CLOCK_MS);
    const plan = planSound(this.setup(), new Date(this.now()));
    this.plan = plan;
    this.render();
    const work: Promise<void>[] = [this.play(plan, FADE.start)];
    if (this.themeOn) {
      work.push(
        this.d.theme
          .apply(plan.theme)
          .catch((err) => this.d.ui.notify('error', `Focus could not switch themes: ${errorText(err)}`))
      );
    }
    if (s.doNotDisturb) {
      this.dndStep = (async () => {
        if (gen !== this.generation) return; // turned off already
        // Persist the flag first: a crash after the toggle is then undone by recovery.
        await this.d.store.update(SESSION_KEY, { ...lock, heartbeat: this.now(), dnd: true });
        await this.safeToggleDnd();
      })();
      await this.dndStep;
    }
    await Promise.all(work);
  }

  private play(plan: SoundPlan, fadeInSeconds: number): Promise<void> {
    const s = this.d.settings();
    const req: PlayRequest = {
      kind: plan.kind,
      name: plan.name,
      depth: plan.depth,
      rateHz: plan.rateHz,
      bpm: plan.bpm,
      gain: outputGain(s.volume, s.maxVolume),
      maxVolume: s.maxVolume,
      audible: this.hearing(),
      fadeInSeconds
    };
    if (plan.source) req.source = plan.source;
    if (plan.kind === 'focusMusic') req.music = this.nextVariation();
    if (plan.kind === 'custom' && s.customSound) req.file = s.customSound;
    return Promise.resolve(this.d.player.play(req)).catch((err) =>
      this.d.ui.notify('error', `Focus could not start sound: ${errorText(err)}`)
    );
  }

  /** Setup or time changed: switch sound (and theme) only when the plan really changed. */
  private replan(): void {
    const prev = this.plan;
    if (!prev) return;
    const next = planSound(this.setup(), new Date(this.now()));
    this.plan = next;
    if (this.themeOn && next.theme !== prev.theme) this.refreshTheme();
    if (next.kind !== prev.kind || next.depth !== prev.depth) void this.play(next, FADE.start);
    this.render();
  }

  private nextVariation(): MusicVariation {
    const last = this.d.store.get<number>(VARIATION_KEY);
    const index = typeof last === 'number' && Number.isFinite(last) ? last + 1 : 0;
    void this.d.store.update(VARIATION_KEY, index);
    return musicVariation(index);
  }

  private async teardown(): Promise<void> {
    this.halt();
    this.d.player.stop(FADE.stop);
    this.render();
    await this.cleanup();
  }

  private async settleDnd(): Promise<void> {
    // A stop racing the start must see the DND toggle finished, or DND would flip the wrong way.
    await this.dndStep.catch(() => undefined);
  }

  /** Stop timers; mark off. */
  private halt(): void {
    this.generation++;
    this.on = false;
    this.plan = undefined;
    if (this.heartbeatHandle !== undefined) this.timers.clearInterval(this.heartbeatHandle);
    if (this.clockHandle !== undefined) this.timers.clearInterval(this.clockHandle);
    this.heartbeatHandle = undefined;
    this.clockHandle = undefined;
  }

  /** Restore themes + DND, but only if this window still owns the lock. */
  private async cleanup(): Promise<void> {
    await this.settleDnd();
    const lock = this.d.store.get<SessionLock>(SESSION_KEY);
    if (!lock || lock.owner !== this.d.ownerId) return; // already restored by another window
    // Clear the lock before toggling DND: a crash in between leaves DND on rather than flipping it twice.
    // Toggle DND before restoring themes: if we are cut short during the settings write, the themes
    // stay dirty (recovered next activation), whereas DND has no other record once the lock is gone.
    await this.d.store.update(SESSION_KEY, undefined);
    if (lock.dnd) await this.safeToggleDnd();
    await this.safeRestoreTheme();
  }

  private async recover(lock: SessionLock): Promise<void> {
    await this.d.store.update(SESSION_KEY, undefined);
    if (lock.dnd) await this.safeToggleDnd();
    await this.safeRestoreTheme();
  }

  private async safeRestoreTheme(): Promise<void> {
    try {
      await this.d.theme.restore();
    } catch (err) {
      this.d.ui.notify('error', `Focus could not restore your themes (will retry next start): ${errorText(err)}`);
    }
  }

  private async safeToggleDnd(): Promise<void> {
    try {
      await this.d.ui.toggleDnd();
    } catch (err) {
      this.d.ui.notify('error', `Focus could not toggle Do Not Disturb: ${errorText(err)}`);
    }
  }

  private isStale(lock: SessionLock): boolean {
    return this.now() - lock.heartbeat > STALE_MS;
  }

  private async heartbeat(): Promise<void> {
    if (!this.on) return;
    const lock = this.d.store.get<SessionLock>(SESSION_KEY);
    if (lock?.owner === this.d.ownerId) {
      await this.d.store.update(SESSION_KEY, { ...lock, heartbeat: this.now() });
      return;
    }
    // Another window recovered or took over: turn off here, but leave themes and DND alone, since
    // they are no longer this window's to restore.
    this.halt();
    this.d.player.stop(FADE.stop);
    this.render();
    this.d.ui.notify('info', 'Focus turned off in this window: another VS Code window took over.');
  }

  /** Another window holds a fresh lock: re-check later and recover if its heartbeat stopped. */
  private watch(seen: SessionLock): void {
    this.clearWatch();
    const jitter = Math.floor(this.random() * 5_000);
    this.watchHandle = this.timers.setTimeout(() => void this.checkWatch(seen), STALE_MS + jitter);
  }

  private async checkWatch(seen: SessionLock): Promise<void> {
    this.watchHandle = undefined;
    if (this.on) return;
    if (this.starting) {
      // A start is in flight (takeover prompt); it may be declined, so keep watching.
      this.watch(seen);
      return;
    }
    const current = this.d.store.get<SessionLock>(SESSION_KEY);
    if (!current || current.owner === this.d.ownerId) return;
    if (current.owner === seen.owner && current.heartbeat === seen.heartbeat) await this.recover(current);
    else this.watch(current);
  }

  private clearWatch(): void {
    if (this.watchHandle !== undefined) this.timers.clearTimeout(this.watchHandle);
    this.watchHandle = undefined;
  }
}
