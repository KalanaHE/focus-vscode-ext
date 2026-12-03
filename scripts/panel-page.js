// Builds a standalone HTML page of the real Focus panel (out/player.js markup + media/player.js),
// with a fake VS Code API and One Dark Pro-like theme colours. Used by the screenshot and audio
// probe scripts; not part of the extension.
const Module = require('module');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return { Uri: { joinPath: (u, ...p) => path.join(u, ...p) } };
  return load.call(this, request, ...rest);
};
const { PlayerViewProvider } = require(path.join(root, 'out', 'player.js'));
const profile = require(path.join(root, 'out', 'profile.js'));

const VARS = {
  'font-family': '-apple-system, BlinkMacSystemFont, sans-serif', 'font-size': '13px', foreground: '#cccccc',
  descriptionForeground: '#9da5b4', 'progressBar-background': '#3d7ac9', 'button-foreground': '#ffffff',
  'button-background': '#3572b8', 'button-secondaryForeground': '#d7dae0', 'button-secondaryBackground': '#353a45',
  'button-secondaryHoverBackground': '#3e4452', 'textLink-foreground': '#4d9bf0', focusBorder: '#3e4452',
  'editorWidget-background': '#2c313a', 'editor-font-family': 'Menlo, monospace', 'editorWarning-foreground': '#d8a85a',
  'sideBarSectionHeader-border': '#30343d', 'widget-border': '#3e4452', 'input-background': '#1b1d23'
};

/** A panel state like the extension sends. */
function state(over = {}) {
  const setup = over.setup || { talk: 'no', energy: 'ok', sound: 'auto' };
  const plan = profile.planSound(setup, new Date(2026, 11, 2, 14, 0));
  const sound = { kind: plan.kind, name: plan.name, why: plan.why, auto: plan.auto };
  if (plan.source) sound.source = plan.source;
  return {
    on: false, setup, sound,
    autoName: profile.planSound({ ...setup, sound: 'auto' }, new Date(2026, 11, 2, 14, 0)).name,
    sounds: profile.SOUNDS.map((id) => ({ id, name: profile.SOUND_NAME[id] })),
    parked: [], showTip: false, loudness: false, volume: 0.35, maxVolume: 0.5,
    ...over
  };
}

/** @param {object} panelState @param {string} [extraScript] run after the state arrives */
function page(panelState, extraScript = '') {
  const html = new PlayerViewProvider(root).html({ cspSource: 'x', asWebviewUri: () => 'PLAYER' });
  const css = ':root{' + Object.entries(VARS).map(([k, v]) => `--vscode-${k}:${v}`).join(';') + '}html,body{background:#21252b}' +
    'body{width:340px;margin:0 0 0 80px;overflow:hidden}';
  const fake = 'window.sent=[];window.acquireVsCodeApi=()=>({postMessage(m){window.sent.push(m)},getState(){return null},setState(){}});';
  // The recorded sounds, so the pictures show the "Real recording" label (URLs are not loaded here).
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'media', 'sounds', 'manifest.json'), 'utf8'));
  const map = Object.fromEntries(Object.entries(manifest).map(([k, r]) => [k, { url: `sounds/${r.file}`, loop: r.loop }]));
  const feed = `window.dispatchEvent(new MessageEvent('message',{data:{type:'recordings',map:${JSON.stringify(map)}}}));` +
    `window.dispatchEvent(new MessageEvent('message',{data:{type:'session',state:${JSON.stringify(panelState)}}}));`;
  return html
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
    .replace('</head>', `<style>${css}</style></head>`)
    .replace(/<script nonce="[^"]+" src="PLAYER"><\/script>/, () =>
      `<script>${fake}</script><script>${fs.readFileSync(path.join(root, 'media', 'player.js'), 'utf8')}</script>` +
      `<script>${feed}${extraScript}</script>`);
}

module.exports = { page, state, root };
