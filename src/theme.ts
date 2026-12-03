/**
 * Mode themes, crash-safe.
 *
 * Each mode switches VS Code to a real installed color theme and file icon theme
 * (`focus.modeThemes`; defaults: Deep = One Dark Pro Darker + Minimal icons, Play = Atom One
 * Dark + Material Icon Theme, Night = One Dark Pro Night Flat + Minimal icons). A configured
 * theme that is not installed is skipped (that key keeps the user's own value) with one warning.
 *
 * `workbench.colorCustomizations` is only used for the sprint-end bloom: the status and title
 * bars flash once and are restored right after.
 *
 * Before the first write of a session, the user's original values are persisted with a dirty
 * flag: one backup for `workbench.colorTheme` + `workbench.iconTheme`, one for the color keys.
 * Restore puts back the exact originals (a key the user did not have is removed again) and
 * clears the flag. A crash leaves the flag set, so the next activation restores.
 *
 * No runtime `vscode` import: settings, store and environment are injected.
 */
import type { ThemeMode } from './profile';

export type Colors = Record<string, unknown>;
export type Palette = Record<string, string>;

/** Sprint-end pulse: only the bars flash. */
export const BLOOM: Palette = {
  'statusBar.background': '#2F7A5C',
  'statusBar.noFolderBackground': '#2F7A5C',
  'statusBar.border': '#2F7A5C',
  'statusBar.foreground': '#FFFFFF',
  'titleBar.activeBackground': '#2F7A5C',
  'titleBar.activeForeground': '#FFFFFF',
  'activityBar.activeBorder': '#86CFAE',
  'progressBar.background': '#86CFAE'
};

/** Every color key the extension may write; color backups cover exactly these. */
export const BLOOM_KEYS: readonly string[] = Object.keys(BLOOM);

// ------------------------------------------------------------------ colors (bloom)

/** Same key and shape as v0.2's tint backup, so a leftover from v0.2 is restored too. */
export const THEME_BACKUP_KEY = 'focus.themeBackup';

export interface ThemeBackup {
  /** True while extension colors may be in the user's settings. */
  dirty: boolean;
  /** Whether `workbench.colorCustomizations` existed at all in user settings. */
  hadSetting: boolean;
  /** Original values of keys the user had set. */
  original: Record<string, unknown>;
  /** Keys the user did not have; removed again on restore. */
  absent: string[];
}

const has = (o: Colors | undefined, k: string): boolean => !!o && Object.prototype.hasOwnProperty.call(o, k);

/** Snapshot of the user's values for `keys` before the extension writes anything. */
export function captureBackup(current: Colors | undefined, keys: readonly string[] = BLOOM_KEYS): ThemeBackup {
  const original: Record<string, unknown> = {};
  const absent: string[] = [];
  for (const key of keys) {
    if (has(current, key)) original[key] = (current as Colors)[key];
    else absent.push(key);
  }
  return { dirty: true, hadSetting: current !== undefined, original, absent };
}

/** User's customizations with the palette merged on top; all other keys are kept. */
export function mergePalette(current: Colors | undefined, palette: Palette): Colors {
  return { ...(current ?? {}), ...palette };
}

/**
 * Exact originals back: keys the user had get their value, absent keys are removed, other keys
 * (including ones the user edited mid-session) are kept. Returns `undefined` when the setting
 * did not exist before and nothing else is left, so the setting disappears from settings.json.
 */
export function restoreColors(current: Colors | undefined, backup: ThemeBackup): Colors | undefined {
  const next: Colors = { ...(current ?? {}) };
  for (const key of backup.absent) delete next[key];
  for (const [key, value] of Object.entries(backup.original)) next[key] = value;
  if (!backup.hadSetting && Object.keys(next).length === 0) return undefined;
  return next;
}

// ------------------------------------------------------------------ workbench themes

export type WorkbenchKey = 'colorTheme' | 'iconTheme';
export const WORKBENCH_KEYS: readonly WorkbenchKey[] = ['colorTheme', 'iconTheme'];
export const WORKBENCH_BACKUP_KEY = 'focus.workbenchThemeBackup';

export interface ModeTheme {
  colorTheme?: string;
  iconTheme?: string;
}
export type ModeThemes = Record<ThemeMode, ModeTheme>;

export const DEFAULT_MODE_THEMES: Readonly<ModeThemes> = {
  deep: { colorTheme: 'One Dark Pro Darker', iconTheme: 'vs-minimal' },
  play: { colorTheme: 'Atom One Dark', iconTheme: 'material-icon-theme' },
  night: { colorTheme: 'One Dark Pro Night Flat', iconTheme: 'vs-minimal' }
};

export interface WorkbenchBackup {
  dirty: boolean;
  /** User-level values the user had. */
  original: Partial<Record<WorkbenchKey, string>>;
  /** Keys with no user-level value; removed again on restore. */
  absent: WorkbenchKey[];
}

/**
 * `focus.modeThemes` merged over the defaults per mode and key. A key set to "" means "do not
 * change this one"; non-string values fall back to the default.
 */
export function resolveModeThemes(raw: unknown): ModeThemes {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = {} as ModeThemes;
  for (const mode of Object.keys(DEFAULT_MODE_THEMES) as ThemeMode[]) {
    const entry = src[mode] && typeof src[mode] === 'object' ? (src[mode] as Record<string, unknown>) : {};
    const resolved: ModeTheme = {};
    for (const key of WORKBENCH_KEYS) {
      const v = entry[key];
      const value = typeof v === 'string' ? v.trim() : DEFAULT_MODE_THEMES[mode][key];
      if (value) resolved[key] = value;
    }
    out[mode] = resolved;
  }
  return out;
}

export interface InstalledThemes {
  colorTheme: Set<string>;
  iconTheme: Set<string>;
}

/**
 * Setting values of every installed color theme (`id`, else `label`) and icon theme (`id`),
 * from the extensions' package.json `contributes`.
 */
export function collectInstalledThemes(packages: readonly unknown[]): InstalledThemes {
  const out: InstalledThemes = { colorTheme: new Set(), iconTheme: new Set() };
  const list = (v: unknown): Array<Record<string, unknown>> =>
    Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];
  for (const pkg of packages) {
    const contributes = (pkg as { contributes?: Record<string, unknown> } | undefined)?.contributes;
    if (!contributes) continue;
    for (const t of list(contributes.themes)) {
      if (typeof t.id === 'string') out.colorTheme.add(t.id);
      if (typeof t.label === 'string') out.colorTheme.add(t.label);
    }
    for (const t of list(contributes.iconThemes)) {
      if (typeof t.id === 'string') out.iconTheme.add(t.id);
    }
  }
  return out;
}

/** Built-in themes are also accepted under their legacy "Default ..." names. */
export function isThemeInstalled(installed: InstalledThemes, key: WorkbenchKey, value: string): boolean {
  const set = installed[key];
  return set.has(value) || (key === 'colorTheme' && set.has(value.replace(/^Default /, '')));
}

// ------------------------------------------------------------------ ports

/** User-level `workbench.colorCustomizations` (never the merged workspace value). */
export interface ColorSetting {
  read(): Colors | undefined;
  write(value: Colors | undefined): PromiseLike<void>;
}

/** User-level `workbench.colorTheme` / `workbench.iconTheme`; `undefined` = no user value. */
export interface WorkbenchSetting {
  read(key: WorkbenchKey): string | undefined;
  write(key: WorkbenchKey, value: string | undefined): PromiseLike<void>;
}

/** Shape-compatible with `vscode.Memento` (globalState). */
export interface KeyValueStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void>;
}

export interface ThemeEnv {
  /** Resolved `focus.modeThemes`. */
  modeThemes(): ModeThemes;
  installed(key: WorkbenchKey, value: string): boolean;
  warn(message: string): void;
}

export interface ThemeControllerOptions {
  colors: ColorSetting;
  workbench: WorkbenchSetting;
  store: KeyValueStore;
  env: ThemeEnv;
  bloomMs?: number;
}

const KEY_WORD: Record<WorkbenchKey, string> = { colorTheme: 'Color theme', iconTheme: 'File icon theme' };

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ThemeController {
  private chain: Promise<unknown> = Promise.resolve();
  private generation = 0;
  private mode: ThemeMode | undefined;
  private readonly warned = new Set<string>();
  private readonly colors: ColorSetting;
  private readonly workbench: WorkbenchSetting;
  private readonly store: KeyValueStore;
  private readonly env: ThemeEnv;
  private readonly bloomMs: number;

  constructor(o: ThemeControllerOptions) {
    this.colors = o.colors;
    this.workbench = o.workbench;
    this.store = o.store;
    this.env = o.env;
    this.bloomMs = o.bloomMs ?? 900;
  }

  isDirty(): boolean {
    return (
      this.store.get<ThemeBackup>(THEME_BACKUP_KEY)?.dirty === true ||
      this.store.get<WorkbenchBackup>(WORKBENCH_BACKUP_KEY)?.dirty === true
    );
  }

  /** Switch to the mode's color + icon theme. The first write of a session persists the originals first. */
  apply(mode: ThemeMode): Promise<void> {
    this.mode = mode;
    const gen = this.generation;
    return this.enqueue(async () => {
      if (gen === this.generation) await this.applyWorkbench(mode);
    });
  }

  /** One flash of the bars, then the user's exact colors again (unless restored meanwhile). */
  async bloom(): Promise<void> {
    if (!this.mode) return;
    const gen = this.generation;
    await this.enqueue(async () => {
      if (gen === this.generation) await this.writeColors(BLOOM);
    });
    await delay(this.bloomMs);
    await this.enqueue(async () => {
      if (gen === this.generation) await this.restoreColorsNow();
    });
  }

  /** Put the user's exact original themes and colors back and clear the dirty flags. Safe to call anytime. */
  restore(): Promise<void> {
    this.generation++;
    this.mode = undefined;
    return this.enqueue(async () => {
      await this.restoreColorsNow();
      await this.restoreWorkbenchNow();
    });
  }

  /** Configured themes for the mode that are installed; missing ones warn once and are skipped. */
  private targets(mode: ThemeMode): Partial<Record<WorkbenchKey, string>> {
    const wanted = this.env.modeThemes()[mode] ?? {};
    const out: Partial<Record<WorkbenchKey, string>> = {};
    for (const key of WORKBENCH_KEYS) {
      const value = wanted[key];
      if (!value) continue;
      if (this.env.installed(key, value)) {
        out[key] = value;
        continue;
      }
      const id = `${key}:${value}`;
      if (!this.warned.has(id)) {
        this.warned.add(id);
        this.env.warn(
          `Focus: ${KEY_WORD[key].toLowerCase()} "${value}" is not installed, so Focus leaves yours as it is. Install it or change focus.modeThemes.`
        );
      }
    }
    return out;
  }

  private async applyWorkbench(mode: ThemeMode): Promise<void> {
    const targets = this.targets(mode);
    let backup = this.store.get<WorkbenchBackup>(WORKBENCH_BACKUP_KEY);
    if (!backup?.dirty) {
      if (Object.keys(targets).length === 0) return; // nothing to change, nothing to back up
      // Never re-capture while dirty: the current values are ours, not the user's.
      backup = this.captureWorkbench();
      await this.store.update(WORKBENCH_BACKUP_KEY, backup);
    }
    for (const key of WORKBENCH_KEYS) {
      // A key this mode does not set (or cannot, because it is missing) gets the user's own value.
      const value = targets[key] ?? backup.original[key];
      if (this.workbench.read(key) !== value) await this.workbench.write(key, value);
    }
  }

  private captureWorkbench(): WorkbenchBackup {
    const original: Partial<Record<WorkbenchKey, string>> = {};
    const absent: WorkbenchKey[] = [];
    for (const key of WORKBENCH_KEYS) {
      const value = this.workbench.read(key);
      if (value === undefined) absent.push(key);
      else original[key] = value;
    }
    return { dirty: true, original, absent };
  }

  private async restoreWorkbenchNow(): Promise<void> {
    const backup = this.store.get<WorkbenchBackup>(WORKBENCH_BACKUP_KEY);
    if (!backup?.dirty) return;
    for (const key of WORKBENCH_KEYS) {
      if (!backup.absent.includes(key) && !(key in backup.original)) continue; // not ours
      const value = backup.original[key];
      if (this.workbench.read(key) !== value) await this.workbench.write(key, value);
    }
    await this.store.update(WORKBENCH_BACKUP_KEY, undefined);
  }

  private async writeColors(palette: Palette): Promise<void> {
    const current = this.colors.read();
    if (this.store.get<ThemeBackup>(THEME_BACKUP_KEY)?.dirty !== true) {
      await this.store.update(THEME_BACKUP_KEY, captureBackup(current, Object.keys(palette)));
    }
    const backup = this.store.get<ThemeBackup>(THEME_BACKUP_KEY);
    // Start from the user's originals so keys from an earlier write never linger.
    const base = backup ? restoreColors(current, backup) : current;
    await this.colors.write(mergePalette(base, palette));
  }

  private async restoreColorsNow(): Promise<void> {
    const backup = this.store.get<ThemeBackup>(THEME_BACKUP_KEY);
    if (!backup?.dirty) return;
    await this.colors.write(restoreColors(this.colors.read(), backup));
    await this.store.update(THEME_BACKUP_KEY, undefined);
  }

  /** Serialize all config writes so a restore can never interleave with an apply/bloom. */
  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.chain.then(task, task);
    this.chain = run.catch(() => undefined);
    return run;
  }
}
