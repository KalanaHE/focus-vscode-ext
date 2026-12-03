import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BLOOM,
  BLOOM_KEYS,
  captureBackup,
  collectInstalledThemes,
  DEFAULT_MODE_THEMES,
  isThemeInstalled,
  mergePalette,
  resolveModeThemes,
  restoreColors,
  THEME_BACKUP_KEY,
  ThemeController,
  WORKBENCH_BACKUP_KEY,
  type ColorSetting,
  type Colors,
  type KeyValueStore,
  type ModeThemes,
  type ThemeBackup,
  type WorkbenchBackup,
  type WorkbenchKey,
  type WorkbenchSetting
} from '../theme';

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

class FakeColors implements ColorSetting {
  writes: Array<Colors | undefined> = [];
  constructor(public value: Colors | undefined) {}
  read(): Colors | undefined {
    return this.value === undefined ? undefined : structuredClone(this.value);
  }
  async write(value: Colors | undefined): Promise<void> {
    this.value = value === undefined ? undefined : structuredClone(value);
    this.writes.push(this.value);
  }
}

class FakeWorkbench implements WorkbenchSetting {
  writes: Array<[WorkbenchKey, string | undefined]> = [];
  onWrite?: () => void;
  constructor(public values: Partial<Record<WorkbenchKey, string>>) {}
  read(key: WorkbenchKey): string | undefined {
    return this.values[key];
  }
  async write(key: WorkbenchKey, value: string | undefined): Promise<void> {
    this.onWrite?.();
    if (value === undefined) delete this.values[key];
    else this.values[key] = value;
    this.writes.push([key, value]);
  }
}

const INSTALLED = new Set([
  'One Dark Pro',
  'One Dark Pro Darker',
  'One Dark Pro Night Flat',
  'Atom One Dark',
  'material-icon-theme',
  'vs-minimal',
  'vs-seti'
]);

function setup(
  opts: {
    workbench?: Partial<Record<WorkbenchKey, string>>;
    colors?: Colors | undefined;
    installed?: Set<string>;
    themes?: ModeThemes;
    bloomMs?: number;
  } = {}
) {
  const store = new MemoryStore();
  const colors = new FakeColors('colors' in opts ? opts.colors : userColors());
  const workbench = new FakeWorkbench(opts.workbench ?? { colorTheme: 'One Dark Pro', iconTheme: 'material-icon-theme' });
  const warnings: string[] = [];
  const installed = opts.installed ?? INSTALLED;
  const env = {
    modeThemes: () => opts.themes ?? resolveModeThemes(undefined),
    installed: (_key: WorkbenchKey, value: string) => installed.has(value),
    warn: (m: string) => warnings.push(m)
  };
  const make = () => new ThemeController({ colors, workbench, store, env, bloomMs: opts.bloomMs ?? 1 });
  return { store, colors, workbench, warnings, theme: make(), make };
}

const userColors = (): Colors => ({
  'statusBar.background': '#123456', // a bloom key the user set
  'editor.background': '#101010', // not ours
  '[Some Theme]': { 'editor.foreground': '#eeeeee' }
});

describe('mode themes config', () => {
  it('defaults: Deep = One Dark Pro Darker + Minimal, Play = Atom One Dark + Material, Night = Night Flat + Minimal', () => {
    assert.deepEqual(resolveModeThemes(undefined), {
      deep: { colorTheme: 'One Dark Pro Darker', iconTheme: 'vs-minimal' },
      play: { colorTheme: 'Atom One Dark', iconTheme: 'material-icon-theme' },
      night: { colorTheme: 'One Dark Pro Night Flat', iconTheme: 'vs-minimal' }
    });
    assert.deepEqual(resolveModeThemes(undefined), DEFAULT_MODE_THEMES);
  });

  it('user values merge per key; "" keeps the user\'s own; junk falls back to the default', () => {
    const t = resolveModeThemes({ deep: { colorTheme: 'Solarized Dark' }, play: { iconTheme: '' }, night: 5 });
    assert.deepEqual(t.deep, { colorTheme: 'Solarized Dark', iconTheme: 'vs-minimal' });
    assert.deepEqual(t.play, { colorTheme: 'Atom One Dark' });
    assert.deepEqual(t.night, DEFAULT_MODE_THEMES.night);
  });

  it('installed themes come from extension contributes (id or label for colors, id for icons)', () => {
    const installed = collectInstalledThemes([
      { contributes: { themes: [{ label: 'One Dark Pro Darker' }, { id: 'Dark Modern', label: '%dark%' }] } },
      { contributes: { iconThemes: [{ id: 'material-icon-theme', label: 'Material Icon Theme' }] } },
      { name: 'no-contributes' },
      undefined
    ]);
    assert.ok(isThemeInstalled(installed, 'colorTheme', 'One Dark Pro Darker'));
    assert.ok(isThemeInstalled(installed, 'colorTheme', 'Default Dark Modern'), 'legacy "Default ..." name');
    assert.ok(isThemeInstalled(installed, 'iconTheme', 'material-icon-theme'));
    assert.ok(!isThemeInstalled(installed, 'iconTheme', 'Material Icon Theme'), 'icon themes match by id');
    assert.ok(!isThemeInstalled(installed, 'colorTheme', 'Atom One Dark'));
  });
});

describe('ThemeController: themes per mode', () => {
  it('each mode switches to its color theme and icon set; the originals are saved (dirty) before the first write', async () => {
    const h = setup();
    let dirtyAtFirstWrite: boolean | undefined;
    h.workbench.onWrite = () => {
      dirtyAtFirstWrite ??= h.store.get<WorkbenchBackup>(WORKBENCH_BACKUP_KEY)?.dirty;
    };
    await h.theme.apply('deep');
    assert.equal(dirtyAtFirstWrite, true);
    assert.deepEqual(h.workbench.values, { colorTheme: 'One Dark Pro Darker', iconTheme: 'vs-minimal' });
    await h.theme.apply('play');
    assert.deepEqual(h.workbench.values, { colorTheme: 'Atom One Dark', iconTheme: 'material-icon-theme' });
    await h.theme.apply('night');
    assert.deepEqual(h.workbench.values, { colorTheme: 'One Dark Pro Night Flat', iconTheme: 'vs-minimal' });
    assert.equal(h.theme.isDirty(), true);
    assert.deepEqual(h.colors.value, userColors(), 'no color tint over the themes');
  });

  it('theme restore on stop: original color theme and icon theme back exactly', async () => {
    const h = setup();
    await h.theme.apply('deep');
    await h.theme.apply('night');
    await h.theme.restore();
    assert.deepEqual(h.workbench.values, { colorTheme: 'One Dark Pro', iconTheme: 'material-icon-theme' });
    assert.equal(h.theme.isDirty(), false);
    assert.equal(h.store.get(WORKBENCH_BACKUP_KEY), undefined);
  });

  it('theme restore after a crash/reload: a new instance restores on next activation', async () => {
    const h = setup();
    await h.theme.apply('play');
    const next = h.make(); // the first controller is gone
    assert.equal(next.isDirty(), true);
    await next.restore();
    assert.deepEqual(h.workbench.values, { colorTheme: 'One Dark Pro', iconTheme: 'material-icon-theme' });
    assert.equal(next.isDirty(), false);
  });

  it('a user with no user-level theme values gets them removed again (not pinned to the defaults)', async () => {
    const h = setup({ workbench: {} });
    await h.theme.apply('deep');
    assert.equal(h.workbench.values.colorTheme, 'One Dark Pro Darker');
    await h.theme.restore();
    assert.deepEqual(h.workbench.values, {});
  });

  it('theme missing: that key is left as the user had it, the other key switches, one warning only', async () => {
    const installed = new Set(INSTALLED);
    installed.delete('One Dark Pro Darker');
    const h = setup({ installed });
    await h.theme.apply('deep');
    assert.equal(h.workbench.values.colorTheme, 'One Dark Pro', 'missing theme skipped');
    assert.equal(h.workbench.values.iconTheme, 'vs-minimal');
    assert.ok(!h.workbench.writes.some(([k]) => k === 'colorTheme'), 'colorTheme never written');
    await h.theme.apply('deep'); // another sprint
    assert.equal(h.warnings.length, 1);
    assert.match(h.warnings[0], /One Dark Pro Darker.*not installed/);
    await h.theme.restore();
    assert.deepEqual(h.workbench.values, { colorTheme: 'One Dark Pro', iconTheme: 'material-icon-theme' });
  });

  it('nothing installed: no write, no backup, nothing to restore', async () => {
    const h = setup({ installed: new Set() });
    await h.theme.apply('play');
    assert.equal(h.workbench.writes.length, 0);
    assert.equal(h.theme.isDirty(), false);
    assert.equal(h.warnings.length, 2);
  });

  it('switching to a mode whose theme is missing gives the user\'s own value back for that key', async () => {
    const installed = new Set(INSTALLED);
    installed.delete('One Dark Pro Night Flat');
    const h = setup({ installed });
    await h.theme.apply('deep');
    await h.theme.apply('night');
    assert.equal(h.workbench.values.colorTheme, 'One Dark Pro');
    assert.equal(h.workbench.values.iconTheme, 'vs-minimal');
  });

  it('restore without a session is a no-op', async () => {
    const h = setup();
    await h.theme.restore();
    assert.equal(h.workbench.writes.length, 0);
    assert.equal(h.colors.writes.length, 0);
  });
});

describe('ThemeController: sprint-end bloom (colors only, restored right after)', () => {
  it('flashes the bars, then puts the exact colors back and clears the color backup', async () => {
    const h = setup();
    await h.theme.apply('deep');
    await h.theme.bloom();
    assert.ok(h.colors.writes.some((w) => w?.['statusBar.background'] === BLOOM['statusBar.background']));
    assert.deepEqual(h.colors.value, userColors());
    assert.equal(h.store.get(THEME_BACKUP_KEY), undefined);
    assert.equal(h.workbench.values.colorTheme, 'One Dark Pro Darker', 'themes stay for the session');
  });

  it('restore during a bloom wins: colors and themes back, no late re-apply', async () => {
    const h = setup({ bloomMs: 30 });
    await h.theme.apply('deep');
    const bloom = h.theme.bloom();
    await new Promise((r) => setTimeout(r, 5));
    await h.theme.restore();
    await bloom;
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(h.colors.value, userColors());
    assert.deepEqual(h.workbench.values, { colorTheme: 'One Dark Pro', iconTheme: 'material-icon-theme' });
    assert.equal(h.theme.isDirty(), false);
  });

  it('a crash during the bloom is recovered next activation', async () => {
    const h = setup({ bloomMs: 50 });
    await h.theme.apply('deep');
    void h.theme.bloom();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(h.colors.value?.['statusBar.background'], BLOOM['statusBar.background']);
    await h.make().restore(); // "crash": a new controller with the same store
    assert.deepEqual(h.colors.value, userColors());
    assert.deepEqual(h.workbench.values, { colorTheme: 'One Dark Pro', iconTheme: 'material-icon-theme' });
  });

  it('a user without colorCustomizations gets the setting removed again', async () => {
    const h = setup({ colors: undefined });
    await h.theme.apply('deep');
    await h.theme.bloom();
    assert.equal(h.colors.value, undefined);
  });

  it('a v0.2 tint left behind (dirty backup with the old keys) is restored exactly', async () => {
    const h = setup({ colors: { 'editor.background': '#1A1F27', 'sideBar.background': '#161A21', 'statusBar.background': '#2F3A4A' } });
    const legacy: ThemeBackup = {
      dirty: true,
      hadSetting: true,
      original: { 'statusBar.background': '#123456' },
      absent: ['editor.background', 'sideBar.background']
    };
    await h.store.update(THEME_BACKUP_KEY, legacy);
    assert.equal(h.theme.isDirty(), true);
    await h.theme.restore();
    assert.deepEqual(h.colors.value, { 'statusBar.background': '#123456' });
    assert.equal(h.theme.isDirty(), false);
  });
});

describe('pure merge/restore', () => {
  it('backs up only the bloom keys by default; restores exact values and removes absent keys', () => {
    const original = userColors();
    const backup = captureBackup(original);
    assert.deepEqual([...Object.keys(backup.original), ...backup.absent].sort(), [...BLOOM_KEYS].sort());
    const restored = restoreColors(mergePalette(original, BLOOM), backup);
    assert.deepEqual(restored, original);
  });

  it('setting absent before → removed again; empty object stays empty; mid-session keys kept', () => {
    assert.equal(restoreColors(mergePalette(undefined, BLOOM), captureBackup(undefined)), undefined);
    assert.deepEqual(restoreColors(mergePalette({}, BLOOM), captureBackup({})), {});
    const backup = captureBackup(userColors());
    const during = { ...mergePalette(userColors(), BLOOM), 'editor.lineHighlightBackground': '#222222' };
    const restored = restoreColors(during, backup) as Colors;
    assert.equal(restored['editor.lineHighlightBackground'], '#222222');
    assert.equal(restored['statusBar.background'], '#123456');
  });
});
