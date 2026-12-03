/**
 * "Focus" webview view in the activity bar, kept alive when hidden (`retainContextWhenHidden` is
 * set at registration), so switching or closing the side bar keeps the sound playing. The webview
 * runs the sound engine (media/player.js); this side owns state and user-facing hints. Source
 * links only ever open URLs from the source table (`focus.openSource` validates the id).
 */
import * as fs from 'fs';
import * as vscode from 'vscode';
import { isSourceId, readSetup } from './profile';
import type { PanelState, PlayerPort, PlayRequest } from './session';

/** Panel buttons map to these extension commands. */
const PANEL_COMMANDS: Record<string, string> = {
  toggle: 'focus.toggle',
  dismissTip: 'focus.dismissTip',
  chooseFile: 'focus.chooseSoundFile',
  howPicks: 'focus.howPicks',
  loudnessDone: 'focus.loudnessDone'
};

type AudioState = 'running' | 'blocked' | 'stopped';

/** One entry of media/sounds/manifest.json (written by scripts/make-sounds.py). */
interface Recording {
  file: string;
  /** Seamless loop length in seconds (the file may carry a few ms of codec padding after it). */
  loop: number;
}

const STATE_TIMEOUT_MS = 2500;
const MAX_CUSTOM_BYTES = 80 * 1024 * 1024;
const READY_TIMEOUT_MS = 4000;

function nonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}

export class PlayerViewProvider implements vscode.WebviewViewProvider, PlayerPort, vscode.Disposable {
  static readonly viewId = 'focus.player';

  private view: vscode.WebviewView | undefined;
  private ready = false;
  private readyWaiters: Array<() => void> = [];
  private stateWaiter: ((s: AudioState | undefined) => void) | undefined;
  private lastPlay: Record<string, unknown> | undefined;
  private active = false;
  private playToken = 0;
  private blockedHinted = false;
  private viewDisposables: vscode.Disposable[] = [];
  private session: PanelState | undefined;
  private sessionJson = '';
  /** The panel gained or lost keyboard focus. */
  onPanelFocus: ((focused: boolean) => void) | undefined;
  /** Diagnostics for the Focus output channel. */
  log: ((line: string) => void) | undefined;

  private readonly recordings: Record<string, Recording>;
  /** One-shot clips (the breath sounds): name -> file in media/sounds. */
  private readonly clips: Record<string, string> = {};

  constructor(private readonly extensionUri: vscode.Uri) {
    this.recordings = {};
    try {
      const file = vscode.Uri.joinPath(extensionUri, 'media', 'sounds', 'manifest.json').fsPath;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Recording>;
      for (const [kind, r] of Object.entries(parsed)) {
        if (r && typeof r.file === 'string' && /^[a-z]+\.mp3$/.test(r.file) && typeof r.loop === 'number') this.recordings[kind] = r;
      }
    } catch {
      // No manifest: the recorded sounds report that they are missing; nothing is generated instead.
    }
    try {
      const file = vscode.Uri.joinPath(extensionUri, 'media', 'sounds', 'clips.json').fsPath;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, { file?: unknown }>;
      for (const [name, c] of Object.entries(parsed)) {
        if (c && typeof c.file === 'string' && /^[a-z-]+\.mp3$/.test(c.file)) this.clips[name] = c.file;
      }
    } catch {
      // No clips: the breathing guide runs without breath sounds.
    }
  }

  dispose(): void {
    this.viewDisposables.forEach((d) => d.dispose());
    this.viewDisposables = [];
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.dispose();
    this.view = view;
    this.ready = false;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')]
    };
    view.webview.html = this.html(view.webview);
    this.viewDisposables.push(
      view.webview.onDidReceiveMessage((m) => this.onMessage(m)),
      view.onDidDispose(() => {
        if (this.view !== view) return;
        this.view = undefined;
        this.ready = false;
        this.dispose();
      })
    );
  }

  // ------------------------------------------------------------- PlayerPort

  async play(req: PlayRequest): Promise<void> {
    const token = ++this.playToken;
    this.active = true;
    this.blockedHinted = false;
    this.lastPlay = {
      type: 'play',
      kind: req.kind,
      depth: req.depth,
      rateHz: req.rateHz,
      bpm: req.bpm,
      music: req.music,
      name: req.name,
      source: req.source,
      gain: Math.min(req.gain, req.maxVolume),
      maxVolume: req.maxVolume,
      audible: req.audible,
      fadeIn: req.fadeInSeconds
    };
    if (req.kind === 'custom') {
      // The user's own file: read here and sent as bytes, so it never leaves their computer.
      try {
        if (!req.file) throw new Error('no file chosen');
        const stat = await fs.promises.stat(req.file);
        if (stat.size > MAX_CUSTOM_BYTES) throw new Error('file is larger than 80 MB');
        const data = await fs.promises.readFile(req.file);
        if (token !== this.playToken) return;
        this.lastPlay.custom = { key: `${req.file}:${stat.size}:${stat.mtimeMs}`, data: new Uint8Array(data) };
      } catch (err) {
        this.log?.(`my sound file could not be read: ${String(err)}`);
      }
    }
    this.log?.(`play: ${req.name}${req.audible ? '' : ' (muted: VS Code is not in front)'}`);
    const state = this.waitForState(STATE_TIMEOUT_MS);
    if (this.view && this.ready) this.sendPlay();
    else await this.ensureView(); // the 'ready' handler sends the play message
    const result = await state;
    // Only a real 'blocked' report; a timeout is not proof of blocked autoplay.
    if (this.active && token === this.playToken && result === 'blocked') this.handleBlocked();
  }

  setAudible(on: boolean, fadeSeconds: number): void {
    if (this.lastPlay) this.lastPlay.audible = on;
    this.log?.(on ? 'sound back' : 'sound faded: VS Code is not in front');
    this.post({ type: 'audible', on, seconds: fadeSeconds });
  }

  setGain(gain: number, maxVolume: number): void {
    const capped = Math.min(gain, maxVolume);
    if (this.lastPlay) {
      this.lastPlay.gain = capped;
      this.lastPlay.maxVolume = maxVolume;
    }
    this.post({ type: 'gain', gain: capped, maxVolume });
  }

  showSession(state: PanelState): void {
    this.session = state;
    const json = JSON.stringify(state);
    if (json === this.sessionJson) return;
    this.sessionJson = json;
    this.post({ type: 'session', state });
  }

  stop(fadeSeconds: number): void {
    this.active = false;
    this.lastPlay = undefined;
    this.stateWaiter?.(undefined);
    this.post({ type: 'stop', seconds: fadeSeconds });
  }

  /** Reveal the player view. */
  async reveal(preserveFocus = true): Promise<void> {
    if (this.view) this.view.show(preserveFocus);
    else await vscode.commands.executeCommand(`${PlayerViewProvider.viewId}.focus`, { preserveFocus });
  }

  // ------------------------------------------------------------- internals

  private onMessage(m: {
    type?: string;
    state?: AudioState;
    cmd?: string;
    value?: unknown;
    id?: unknown;
    setup?: unknown;
    focused?: unknown;
    text?: unknown;
  }): void {
    switch (m?.type) {
      case 'ready':
        this.ready = true;
        this.readyWaiters.splice(0).forEach((fn) => fn());
        this.post({
          type: 'recordings',
          map: Object.fromEntries(Object.keys(this.recordings).map((k) => [k, this.recordingFor(k)])),
          clips: Object.fromEntries(
            Object.entries(this.clips).map(([name, file]) => [
              name,
              this.view!.webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'sounds', file)).toString()
            ])
          )
        });
        this.log?.(`panel ready; ${Object.keys(this.recordings).length} recordings available`);
        if (this.session) this.post({ type: 'session', state: this.session });
        if (this.active && this.lastPlay) this.sendPlay();
        break;
      case 'cmd': {
        const command = m.cmd ? PANEL_COMMANDS[m.cmd] : undefined;
        if (command) void vscode.commands.executeCommand(command);
        break;
      }
      case 'setup': {
        const setup = readSetup(m.setup);
        if (setup) void vscode.commands.executeCommand('focus.setup', setup);
        break;
      }
      case 'source':
        // Only ids from the source table; the command maps them to their URL.
        if (isSourceId(m.id)) void vscode.commands.executeCommand('focus.openSource', m.id);
        break;
      case 'volume':
        if (typeof m.value === 'number' && Number.isFinite(m.value)) {
          void vscode.workspace
            .getConfiguration('focus')
            .update('volume', Math.min(1, Math.max(0, m.value)), vscode.ConfigurationTarget.Global);
        }
        break;
      case 'panelFocus':
        this.onPanelFocus?.(m.focused === true);
        break;
      case 'log':
        this.log?.(String(m.text ?? ''));
        break;
      case 'state':
        this.log?.(`sound: ${String(m.state)}`);
        if (m.state === 'running' || m.state === 'blocked') {
          const waiter = this.stateWaiter;
          this.stateWaiter = undefined;
          if (waiter) waiter(m.state);
          else if (m.state === 'blocked' && this.active) this.handleBlocked();
        }
        break;
    }
  }

  /** Webview URL and loop length of a sound's recording, if it has one. */
  private recordingFor(kind: string): { url: string; loop: number } | undefined {
    const rec = this.recordings[kind];
    if (!rec || !this.view) return undefined;
    return { url: this.view.webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'sounds', rec.file)).toString(), loop: rec.loop };
  }

  /** The play message, with the recording's webview URL when the sound has one. */
  private sendPlay(): void {
    if (!this.lastPlay || !this.view) return;
    this.post({ ...this.lastPlay, recording: this.recordingFor(String(this.lastPlay.kind)) });
  }

  private post(message: unknown): void {
    if (this.view && this.ready) void this.view.webview.postMessage(message);
  }

  private waitForState(timeoutMs: number): Promise<AudioState | undefined> {
    this.stateWaiter?.(undefined);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.stateWaiter === done) this.stateWaiter = undefined;
        resolve(undefined);
      }, timeoutMs);
      const done = (s: AudioState | undefined) => {
        clearTimeout(timer);
        resolve(s);
      };
      this.stateWaiter = done;
    });
  }

  /** Resolve the webview once (it only exists after it has been shown), without stealing focus. */
  private async ensureView(): Promise<void> {
    if (this.view && this.ready) return;
    const ready = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, READY_TIMEOUT_MS);
      this.readyWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (!this.view) {
      await vscode.commands.executeCommand(`${PlayerViewProvider.viewId}.focus`, { preserveFocus: true });
    }
    await ready;
  }

  /** Autoplay blocked: show Start sound and point the user to it. */
  private handleBlocked(): void {
    if (this.blockedHinted) return; // once per play
    this.blockedHinted = true;
    void this.reveal(false); // focus the view so Enter/Space hits the Start sound button
    vscode.window.setStatusBarMessage('$(unmute) Focus: click Start sound in the Focus panel', 10_000);
  }

  private html(webview: vscode.Webview): string {
    const n = nonce();
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'player.js'));
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource} 'nonce-${n}'`,
      `script-src 'nonce-${n}'`,
      `connect-src ${webview.cspSource}` // the recordings in media/sounds
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Focus</title>
<style nonce="${n}">
  :root { --accent: var(--vscode-progressBar-background, var(--vscode-button-background)); }
  [hidden] { display: none !important; }
  html, body { margin: 0; padding: 0; }
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); }
  .pane { display: flex; flex-direction: column; gap: 6px; padding: 14px 16px 16px; }
  .power { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .pname { font-size: 15px; font-weight: 600; }
  .pstatus { margin-top: 2px; font-size: 12px; color: var(--vscode-descriptionForeground); }
  button.switch { position: relative; flex: 0 0 auto; width: 46px; height: 26px; padding: 0; border-radius: 13px;
                  border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.4)); background: rgba(128,128,128,.25); }
  button.switch:not([aria-checked="true"]):hover { background: rgba(128,128,128,.35); }
  button.switch .knob { position: absolute; top: 2px; left: 2px; width: 20px; height: 20px; border-radius: 50%; background: var(--vscode-foreground); transition: transform .18s ease; }
  button.switch[aria-checked="true"] { background: var(--accent); border-color: var(--accent); }
  button.switch[aria-checked="true"]:hover { background: var(--accent); }
  button.switch[aria-checked="true"] .knob { transform: translateX(20px); background: #fff; }
  @media (prefers-reduced-motion: reduce) { button.switch .knob { transition: none; } }
  .now { display: flex; flex-direction: column; gap: 4px; margin-top: 16px; }
  .sname { font-size: 20px; font-weight: 600; line-height: 1.25; }
  .sname.off { color: var(--vscode-descriptionForeground); }
  .why { font-size: 12px; color: var(--vscode-descriptionForeground); }
  .pick { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 12px; color: var(--vscode-descriptionForeground); }
  .pick select { flex: 1; min-width: 0; font: inherit; font-size: 13px; padding: 5px 6px; border-radius: 4px;
                 color: var(--vscode-dropdown-foreground, var(--vscode-foreground)); background: var(--vscode-dropdown-background, var(--vscode-input-background));
                 border: 1px solid var(--vscode-dropdown-border, var(--vscode-widget-border, rgba(128,128,128,.4))); }
  .pick select:focus { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  .vol-wrap { margin-top: 8px; }
  .source { color: var(--vscode-descriptionForeground); font-size: 12px; line-height: 1.5; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 6px; }
  .vol { display: flex; align-items: center; gap: 8px; width: 100%; color: var(--vscode-descriptionForeground); font-size: 12px; }
  .vol input { flex: 1; min-width: 60px; accent-color: var(--vscode-progressBar-background); }
  button { font: inherit; font-size: 12px; padding: 4px 12px; border-radius: 2px; cursor: pointer; border: 1px solid var(--vscode-button-border, transparent);
           color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button.primary { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  button.primary:hover { background: var(--vscode-button-hoverBackground); }
  button.link { background: none; border: none; padding: 0; color: var(--vscode-textLink-foreground); text-align: left; }
  button.link:hover { text-decoration: underline; background: none; }
  button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
  .actions .wide { flex: 1 0 100%; font-size: 14px; padding: 10px 12px; border-radius: 4px; }
  .actions .pair { flex: 1 1 calc(50% - 3px); font-size: 13px; padding: 9px 8px; border-radius: 4px; }
  .actions .half { flex: 1; font-size: 13px; padding: 9px 12px; border-radius: 4px; }
  .setup { display: flex; flex-direction: column; gap: 16px; margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--vscode-sideBarSectionHeader-border, rgba(128,128,128,.25)); }
  .group h2 { margin: 0 0 7px; font-size: 12px; font-weight: 500; color: var(--vscode-descriptionForeground); }
  .seg { display: flex; gap: 3px; padding: 3px; border-radius: 8px; background: var(--vscode-input-background, rgba(128,128,128,.12)); border: 1px solid var(--vscode-widget-border, transparent); }
  button.opt { flex: 1 1 0; min-width: 0; padding: 7px 4px; border-radius: 6px; border: none; background: transparent; color: var(--vscode-descriptionForeground);
               font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  button.opt:hover { color: var(--vscode-foreground); background: rgba(128,128,128,.14); }
  button.opt[aria-pressed="true"] { color: var(--vscode-button-foreground); background: var(--accent); font-weight: 600; }
  .hint { font-size: 11px; color: var(--vscode-descriptionForeground); line-height: 1.4; }
  .research { margin-top: -4px; }
  .research button.link { font-size: 11px; }
  .prep { display: flex; flex-direction: column; gap: 10px; margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--vscode-sideBarSectionHeader-border, rgba(128,128,128,.25)); }
  .prep h2 { margin: 0; font-size: 12px; font-weight: 500; color: var(--vscode-descriptionForeground); }
  .calmrow { display: grid; grid-template-columns: 1fr; gap: 6px; }
  .calmrow button { padding: 8px 6px; border-radius: 4px; line-height: 1.3; white-space: normal; }
  .rows { display: flex; flex-direction: column; gap: 6px; }
  button.row { display: flex; flex-direction: column; gap: 2px; text-align: left; padding: 10px 12px; border-radius: 6px; color: var(--vscode-foreground);
               background: transparent; border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.3)); }
  button.row:hover { background: rgba(128,128,128,.12); }
  button.row[aria-pressed="true"] { border-color: var(--accent); }
  button.row b { font-size: 13px; font-weight: 600; }
  button.row small { font-size: 11.5px; color: var(--vscode-descriptionForeground); }
  .pbar { height: 2px; background: rgba(128,128,128,.2); }
  .pbar span { display: block; height: 2px; width: 0; background: var(--accent); }
  .stage { width: 100%; max-width: 210px; margin: 0 auto; aspect-ratio: 1 / 1; }
  .stage svg { display: block; width: 100%; height: 100%; border-radius: 8px; }
  .ring { fill: color-mix(in srgb, var(--accent) 20%, transparent); stroke: var(--accent); stroke-width: 2; transform-box: fill-box; transform-origin: center; }
  .guide { fill: none; stroke: rgba(128,128,128,.3); stroke-width: 1; stroke-dasharray: 2 4; }
  .cue { min-height: 20px; text-align: center; font-size: 14px; line-height: 1.4; }
  .chips { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px; }
  button.chip { padding: 6px 11px; border-radius: 14px; font-size: 12px; color: var(--vscode-foreground); background: transparent;
                border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.35)); }
  button.chip:hover { border-color: var(--accent); background: transparent; }
  .src { font-size: 11.5px; line-height: 1.45; color: var(--vscode-descriptionForeground); }
  @media (prefers-reduced-motion: reduce) { .ring { transition: none !important; } }
  .anc { display: flex; flex-direction: column; gap: 4px; align-items: flex-start; margin-top: 12px; padding: 8px 10px; border-radius: 4px; font-size: 12px; line-height: 1.45;
         color: var(--vscode-descriptionForeground); background: var(--vscode-editorWidget-background, rgba(128,128,128,.1)); }
  .anc strong { color: var(--vscode-foreground); font-weight: 600; }
  .card { margin: 12px 0 0; padding: 10px 12px; border-left: 2px solid var(--vscode-progressBar-background); background: var(--vscode-editorWidget-background, transparent); font-size: 12px; }
  .card p { margin: 4px 0 8px; color: var(--vscode-descriptionForeground); line-height: 1.45; }
  .card .actions { margin-top: 0; }
  .line { padding: 10px 0 0; font-size: 12px; color: var(--vscode-descriptionForeground); display: flex; gap: 10px; align-items: center; flex-wrap: wrap; line-height: 1.45; }
  .line.warn { color: var(--vscode-editorWarning-foreground); }
</style>
</head>
<body>
  <main id="pane" class="pane">
    <section class="power">
      <div><div class="pname">Focus sound</div><div id="status" class="pstatus">Off</div></div>
      <button id="power" class="switch" role="switch" aria-checked="false" aria-label="Focus sound on or off"><span class="knob"></span></button>
    </section>
    <section id="loud" class="card" hidden>
      <strong>Set a safe volume</strong>
      <p id="loudText"></p>
      <div id="loudActions" class="actions"></div>
    </section>
    <section class="now">
      <div id="soundName" class="sname"></div>
      <div id="why" class="why"></div>
      <label class="pick"><span>Sound</span><select id="soundSelect"></select></label>
      <div id="source" class="source" hidden></div>
      <div id="vol" class="vol-wrap" hidden></div>
    </section>
    <div id="tip" class="anc" hidden><span><strong>Recommended:</strong> noise-cancelling (ANC) headphones. They remove steady background noise, and Focus covers what is left, like voices.</span><button id="tipClose" class="link">Got it</button></div>
    <div id="blocked" class="line" hidden><span>The sound is waiting for one click.</span><button id="start" class="primary">Start sound</button></div>
    <div id="note" class="line warn" hidden></div>
    <section id="setup" class="setup"></section>
    <section id="prep" class="prep"></section>
  </main>
  <script nonce="${n}" src="${script}"></script>
</body>
</html>`;
  }
}
