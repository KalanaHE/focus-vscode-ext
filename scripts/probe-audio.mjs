// Plays every sound in a real headless Chrome (audio in real time, via the DevTools protocol) and
// reports how long each one takes to start, the loop length of each recording, and any fallbacks
// or page errors. Serves the project on 127.0.0.1 so the recordings in media/sounds can load.
// Usage: npm run build && node scripts/probe-audio.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { page, state } = require('./panel-page.js');
const { SOUNDS } = require('../out/profile.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-probe-'));
const kinds = SOUNDS.filter((k) => k !== 'focusMusic');
const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'media', 'sounds', 'manifest.json'), 'utf8'));
const recordings = Object.fromEntries(Object.entries(manifest).map(([k, r]) => [k, { url: `http://127.0.0.1:8765/media/sounds/${r.file}`, loop: r.loop }]));
const run = `window.errs=[];window.addEventListener('error',e=>window.errs.push(String(e.message)));
(async()=>{const out={};const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
for(const k of ${JSON.stringify(kinds)}){const n=window.sent.length;const t0=performance.now();
const rec=${JSON.stringify(recordings)}[k];
window.dispatchEvent(new MessageEvent('message',{data:{type:'play',kind:k,depth:0,rateHz:0,bpm:0,name:k,gain:0.3,maxVolume:0.5,audible:true,fadeIn:0.1,recording:rec}}));
const prev=window.__focusEngine.steady()&&window.__focusEngine.steady().src.buffer;const until=performance.now()+8000;while((!window.__focusEngine.steady()||window.__focusEngine.steady().src.buffer===prev)&&performance.now()<until)await sleep(5);const b=window.__focusEngine.steady().src.buffer;
out[k]={ms:Math.round(performance.now()-t0),seconds:+(b.length/b.sampleRate).toFixed(3),channels:b.numberOfChannels,recorded:window.sent.slice(n).some(m=>m.type==='log'&&String(m.text).startsWith('playing the '+k+' recording'))};await sleep(30);}
window.logs=window.sent.filter(m=>m.type==='log').map(m=>m.text);
window.result=out;})();`;
// Served from the project root (same origin as the recordings); removed again at the end.
const file = path.join(root, '.probe.html');
fs.writeFileSync(file, page(state(), run));
const server = spawn('python3', ['-m', 'http.server', '8765', '--bind', '127.0.0.1', '--directory', root], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 800));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', '--disable-gpu', '--autoplay-policy=no-user-gesture-required', '--remote-debugging-port=9333', `--user-data-dir=${path.join(tmp, 'profile')}`, 'about:blank']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 40 && !ws; i++) {
  await sleep(250);
  try {
    const target = (await (await fetch('http://127.0.0.1:9333/json/list')).json()).find((t) => t.type === 'page');
    if (target) ws = new WebSocket(target.webSocketDebuggerUrl);
  } catch {}
}
await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
const pending = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); });
const call = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await call('Page.navigate', { url: 'http://127.0.0.1:8765/.probe.html' });
let result;
for (let i = 0; i < 120 && !result; i++) {
  await sleep(500);
  const r = await call('Runtime.evaluate', { expression: 'JSON.stringify({result:window.result,errs:window.errs,logs:window.logs})', returnByValue: true });
  const v = JSON.parse(r.result?.result?.value || '{}');
  if (v.result || (v.errs && v.errs.length)) result = v;
}
console.log(JSON.stringify(result, null, 1));
ws.close();
chrome.kill();
server.kill();
fs.rmSync(file, { force: true });
await sleep(500); // let Chrome release its profile folder
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
