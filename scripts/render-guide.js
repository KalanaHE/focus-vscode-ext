// Renders the guide pictures in media/guide/ from the real panel code (headless Chrome, macOS).
// Usage: npm run build && node scripts/render-guide.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { page, state, root } = require('./panel-page');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-guide-'));
const click = (label) => `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}).click();`;
const shots = {
  '1-off': { state: state({ loudness: true }), h: 700 },
  '2-on': { state: state({ on: true, setup: { talk: 'yes', energy: 'ok', sound: 'auto' } }), h: 640 },
  '3-breathe': { state: state({ on: true, setup: { talk: 'no', energy: 'wired', sound: 'auto' } }), h: 980, js: click('Breathe') }
};
fs.mkdirSync(path.join(root, 'media', 'guide'), { recursive: true });
for (const f of fs.readdirSync(path.join(root, 'media', 'guide'))) fs.rmSync(path.join(root, 'media', 'guide', f));
for (const [name, s] of Object.entries(shots)) {
  const file = path.join(tmp, `${name}.html`);
  // Animations are frozen so the picture shows the settled layout.
  fs.writeFileSync(file, page(s.state, s.js || '').replace('</head>', '<style>*{animation:none!important;transition:none!important}</style></head>'));
  const png = path.join(tmp, `${name}.png`);
  execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2',
    `--screenshot=${png}`, `--window-size=500,${s.h}`, `file://${file}`], { stdio: 'ignore' });
  const height = execFileSync('sips', ['-g', 'pixelHeight', png]).toString().match(/pixelHeight: (\d+)/)[1];
  execFileSync('sips', ['-c', height, '680', png, '--out', path.join(root, 'media', 'guide', `${name}.png`)], { stdio: 'ignore' });
  console.log(name);
}
// One overview picture: the three states side by side on the panel background (needs ffmpeg).
const guide = (n) => path.join(root, 'media', 'guide', `${n}.png`);
const names = Object.keys(shots);
const heights = names.map((n) => Number(execFileSync('sips', ['-g', 'pixelHeight', guide(n)]).toString().match(/pixelHeight: (\d+)/)[1]));
const tall = Math.max(...heights);
const pads = names.map((_, i) => `[${i}:v]pad=680+40:${tall}+40:20:20:color=0x21252b[p${i}]`).join(';');
execFileSync('ffmpeg', ['-v', 'error', '-y', ...names.flatMap((n) => ['-i', guide(n)]),
  '-filter_complex', `${pads};${names.map((_, i) => `[p${i}]`).join('')}hstack=inputs=${names.length}`, guide('overview')]);
console.log('overview');
fs.rmSync(tmp, { recursive: true, force: true });
