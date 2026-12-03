/**
 * Wiring: registers the Focus view (activity bar), commands, status-bar chip and listeners, and
 * adapts VS Code APIs to the ports `Session` expects. All data stays local (globalState); the only
 * URLs Focus opens are the paper links from the source table, in the user's browser, on click.
 * No network calls, no telemetry.
 */
import * as vscode from 'vscode';
import { PlayerViewProvider } from './player';
import { ANC_TIP_KEY, isSourceId, readSetup, SOURCES } from './profile';
import { Session, type FocusSettings, type SessionUI } from './session';
import {
  collectInstalledThemes,
  isThemeInstalled,
  resolveModeThemes,
  ThemeController,
  type ColorSetting,
  type Colors,
  type WorkbenchSetting
} from './theme';

let session: Session | undefined;

function readSettings(): FocusSettings {
  const c = vscode.workspace.getConfiguration('focus');
  const num = (key: string, fallback: number) => {
    const v = c.get<number>(key, fallback);
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  return {
    volume: num('volume', 0.35),
    maxVolume: num('maxVolume', 0.5),
    doNotDisturb: c.get<boolean>('doNotDisturb', true),
    themeShift: c.get<boolean>('themeShift', false),
    customSound: (c.get<string>('customSound', '') ?? '').trim()
  };
}

/** User-level `workbench.colorCustomizations` only, so workspace colors are never copied up. */
const colorSetting: ColorSetting = {
  read: () =>
    vscode.workspace.getConfiguration('workbench').inspect<Colors>('colorCustomizations')?.globalValue,
  write: async (value) => {
    await vscode.workspace
      .getConfiguration('workbench')
      .update('colorCustomizations', value, vscode.ConfigurationTarget.Global);
  }
};

/** User-level `workbench.colorTheme` / `workbench.iconTheme`. */
const workbenchSetting: WorkbenchSetting = {
  read: (key) => {
    const v = vscode.workspace.getConfiguration('workbench').inspect<string>(key)?.globalValue;
    return typeof v === 'string' ? v : undefined;
  },
  write: async (key, value) => {
    await vscode.workspace.getConfiguration('workbench').update(key, value, vscode.ConfigurationTarget.Global);
  }
};

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const ownerId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const player = new PlayerViewProvider(context.extensionUri);
  const theme = new ThemeController({
    colors: colorSetting,
    workbench: workbenchSetting,
    store: context.globalState,
    env: {
      modeThemes: () => resolveModeThemes(vscode.workspace.getConfiguration('focus').get('modeThemes')),
      // Read every time: extension-pack members may finish installing after Focus starts.
      installed: (key, value) =>
        isThemeInstalled(collectInstalledThemes(vscode.extensions.all.map((e) => e.packageJSON)), key, value),
      warn: (message) => {
        // Do Not Disturb hides warning toasts, so the status bar shows it too.
        vscode.window.setStatusBarMessage(`$(warning) ${message}`, 10_000);
        void vscode.window.showWarningMessage(message);
      }
    }
  });
  const status = vscode.window.createStatusBarItem('focus.status', vscode.StatusBarAlignment.Left, 50);
  status.name = 'Focus';
  const out = vscode.window.createOutputChannel('Focus');
  const log = (line: string) => out.appendLine(`${new Date().toLocaleTimeString()}  ${line}`);
  player.log = log;
  player.onPanelFocus = (focused) => {
    log(`panel focused: ${focused}`);
    session?.setPanelFocused(focused);
  };

  const ui: SessionUI = {
    confirmTakeover: async () =>
      (await vscode.window.showWarningMessage(
        'Focus is on in another VS Code window.',
        {
          modal: true,
          detail: 'Take it over? Its themes and Do Not Disturb state are restored first, then Focus turns on here.'
        },
        'Take Over'
      )) === 'Take Over',
    render: (chip) => {
      status.text = chip.text;
      status.tooltip = chip.tooltip;
      status.command = chip.command;
      status.show();
    },
    toggleDnd: async () => {
      await vscode.commands.executeCommand('notifications.toggleDoNotDisturbMode');
    },
    notify: (kind, message) => {
      if (kind === 'error') {
        void vscode.window.showErrorMessage(message);
        return;
      }
      // Do Not Disturb hides info/warning toasts; the status bar still shows them.
      vscode.window.setStatusBarMessage(`$(${kind === 'warning' ? 'warning' : 'info'}) ${message}`, 6_000);
      if (kind === 'warning') void vscode.window.showWarningMessage(message);
      else void vscode.window.showInformationMessage(message);
    },
    windowFocused: () => vscode.window.state.focused
  };

  const s = new Session({ ui, player, theme, store: context.globalState, settings: readSettings, ownerId });
  session = s;

  context.subscriptions.push(
    status,
    player,
    out,
    vscode.window.registerWebviewViewProvider(PlayerViewProvider.viewId, player, {
      webviewOptions: { retainContextWhenHidden: true }
    }),
    vscode.commands.registerCommand('focus.toggle', () => s.toggle()),
    vscode.commands.registerCommand('focus.start', () => s.start()),
    vscode.commands.registerCommand('focus.stop', () => s.stop()),
    vscode.commands.registerCommand('focus.showPanel', () => player.reveal(false)),
    // Sent by the panel only (not in the Command Palette).
    vscode.commands.registerCommand('focus.setup', async (raw: unknown) => {
      const setup = readSetup(raw);
      if (setup) await s.change(setup);
    }),
    // The research table lives on the extension's page (README).
    vscode.commands.registerCommand('focus.howPicks', () => vscode.commands.executeCommand('extension.open', context.extension.id)),
    vscode.commands.registerCommand('focus.dismissTip', async () => {
      await context.globalState.update(ANC_TIP_KEY, true);
      s.render();
    }),
    vscode.commands.registerCommand('focus.loudnessCheck', async () => {
      if (s.offerLoudnessCheck()) await player.reveal(false);
    }),
    vscode.commands.registerCommand('focus.loudnessDone', () => s.loudnessDone()),
    vscode.commands.registerCommand('focus.chooseSoundFile', async () => {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: 'Use as My sound file',
        filters: { Audio: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'] }
      });
      if (!picked?.[0]) return;
      await vscode.workspace.getConfiguration('focus').update('customSound', picked[0].fsPath, vscode.ConfigurationTarget.Global);
      await s.change({ ...s.setup(), sound: 'custom' });
    }),
    vscode.commands.registerCommand('focus.openSource', async (id: unknown) => {
      // Only URLs from the source table are ever opened.
      if (!isSourceId(id)) return;
      await vscode.env.openExternal(vscode.Uri.parse(SOURCES[id].url));
    }),
    vscode.window.onDidChangeWindowState((e) => {
      log(`window focused: ${e.focused}`);
      s.setWindowFocused(e.focused);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('focus')) return;
      s.settingsChanged();
      if (e.affectsConfiguration('focus.modeThemes')) s.refreshTheme();
    })
  );

  s.render();
  try {
    await s.recoverOnStartup();
  } catch (err) {
    void vscode.window.showErrorMessage(`Focus could not restore settings from a previous session: ${String(err)}`);
  }
}

export function deactivate(): Promise<void> | undefined {
  return session?.shutdown();
}
