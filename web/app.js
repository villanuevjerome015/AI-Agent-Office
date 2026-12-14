import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const TOKEN = window.OFFICE_TOKEN;
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtN = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(Math.round(n || 0));
const fmtT = s => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
const ago = ts => { if (!ts) return 'never'; const d = Date.now() / 1000 - ts; return d < 60 ? 'just now' : d < 3600 ? Math.floor(d / 60) + ' min ago' : d < 86400 ? Math.floor(d / 3600) + ' h ago' : Math.floor(d / 86400) + ' d ago'; };

// ------------------------------------------------------------------ the team
const AGENTS = {
  scout:       { name: 'Scout',          role: 'Finds source videos on YouTube',            color: '#3fae8c', pos: [-11, -5.6], skin: '#f1c7a5', hair: '#4a2f1f', acc: 'cap' },
  highlighter: { name: 'Highlighter',    role: 'Picks the timestamps worth clipping',       color: '#e8a028', pos: [-5.5, -5.6], skin: '#c99272', hair: '#1f1a17', acc: 'glasses' },
  editor:      { name: 'Editor',         role: 'Renders 9:16 shorts with subtitles',        color: '#5b7fe0', pos: [0, -5.6],   skin: '#f3d2b6', hair: '#c77b3a', acc: 'headphones', dual: true },
  captioner:   { name: 'Caption Master', role: 'Writes captions and picks hashtags',        color: '#d9548c', pos: [-2.5, 1.8], skin: '#8d5a3f', hair: '#2a1b14', acc: 'beret' },
  uploader:    { name: 'Uploader',       role: 'Asks you: post now or schedule',            color: '#f0643f', pos: [-8.8, 1.8], skin: '#e7b894', hair: '#5d3a22', acc: 'headset' },
  boss:        { name: 'Boss',           role: 'Tracks results and coaches the team',       color: '#3d3a4b', pos: [9.8, -4.2], skin: '#eac09c', hair: '#2b2b2b', acc: 'tie', big: true },
};
const STAGE_AGENT = { scout: 'scout', highlights: 'highlighter', edit: 'editor', caption: 'captioner', upload: 'uploader', live: 'boss' };
const AGENT_STAGE = Object.fromEntries(Object.entries(STAGE_AGENT).map(([s, a]) => [a, s]));
const IDLE_YAW = -2.356;   // faces the camera when not working

// ------------------------------------------------------------------ api + state
async function api(path, body = {}) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': TOKEN }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: 'The office server did not answer.' }));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j;
}
let S = null;
let cur = null;
try { cur = localStorage.getItem('office'); } catch (_) { }
let view = { kind: 'team' };
const office = () => S?.offices.find(o => o.id === cur);
const jobsOf = () => (S?.jobs || []).filter(j => j.office === cur);
const rtOf = a => (S?.runtime?.[cur] || {})[a] || {};

function toast(msg, err = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = msg;
  $('#toasts').append(t);
  setTimeout(() => t.remove(), err ? 7000 : 5000);
}
async function act(fn) { try { return await fn(); } catch (e) { toast(e.message, true); } }

// ------------------------------------------------------------------ scene
const canvas = $('#scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#efe7dc');
const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 200);
camera.position.set(24, 22, 24);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 0, 0);
controls.enableDamping = true;
controls.minPolarAngle = 0.55; controls.maxPolarAngle = 1.15;
controls.minAzimuthAngle = 0.15; controls.maxAzimuthAngle = 1.45;
controls.minZoom = 0.6; controls.maxZoom = 2.6;
controls.screenSpacePanning = true;

function resize() {
  const w = innerWidth, h = innerHeight, a = w / h, v = 13.5;
  renderer.setSize(w, h, false);
  // centre the office in the space left of the side panel and below the top bar
  const panelW = Math.min(410, w * 0.4), dx = (panelW / 2) / w * 2 * v * a, dy = 32 / h * 2 * v;
  camera.left = -v * a + dx; camera.right = v * a + dx; camera.top = v + dy; camera.bottom = -v + dy;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

scene.add(new THREE.HemisphereLight('#fff6ea', '#b9a48c', 1.25));
const sun = new THREE.DirectionalLight('#fff1dc', 2.2);
sun.position.set(14, 26, 10);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -22, right: 22, top: 18, bottom: -18, near: 1, far: 70 });
sun.shadow.bias = -0.0005;
scene.add(sun);

const mats = {};
const M = (c, o = {}) => mats[c + JSON.stringify(o)] ||= new THREE.MeshStandardMaterial({ color: c, roughness: .82, metalness: 0, ...o });
function box(w, h, d, c, x = 0, y = 0, z = 0, parent = scene, r = 0.06) {
  const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2.1, h / 2.1, d / 2.1)), typeof c === 'string' ? M(c) : c);
  m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; parent.add(m); return m;
}
function mesh(geo, c, x = 0, y = 0, z = 0, parent = scene) {
  const m = new THREE.Mesh(geo, typeof c === 'string' ? M(c) : c);
  m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m;
}
function canvasPlane(w, h, pw, ph) {
  const cv = document.createElement('canvas'); cv.width = pw; cv.height = ph;
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
  return { mesh: m, cv, ctx: cv.getContext('2d'), tex };
}

// ---- room
box(30, 0.4, 20, '#e6d2b8', 0, -0.2, 0, scene, 0.15);
for (let i = -14; i <= 14; i += 1.6) box(0.03, 0.01, 19.6, '#d8c2a6', i, 0.005, 0, scene, 0.005);   // floor planks
box(30.4, 6.4, 0.4, '#f7efe5', 0, 3.2, -10.2);
box(0.4, 6.4, 20.4, '#f1e6d8', -15.2, 3.2, 0);
box(30.4, 0.3, 0.1, '#cdb79c', 0, 0.15, -9.95, scene, 0.02);
box(0.1, 0.3, 20, '#cdb79c', -14.95, 0.15, 0, scene, 0.02);
const glassM = new THREE.MeshStandardMaterial({ color: '#cfeefa', emissive: '#bfe6ff', emissiveIntensity: .35, roughness: .1 });
for (const x of [-11.5, -4, 2.5]) { box(4.2, 2.8, 0.2, '#ffffff', x, 3.5, -9.98, scene, 0.05); box(3.8, 2.4, 0.05, glassM, x, 3.5, -9.86, scene, 0.02); box(0.08, 2.4, 0.08, '#ffffff', x, 3.5, -9.82, scene, 0.02); }
box(0.2, 2.8, 4, '#ffffff', -14.98, 3.5, 4.5, scene, 0.05); box(0.05, 2.4, 3.6, glassM, -14.86, 3.5, 4.5, scene, 0.02);
box(13.5, 0.05, 6.2, '#cfe3d6', -5.5, 0.025, -4.9, scene, 0.02);    // back-row rug
box(11, 0.05, 5.4, '#f6cdb3', -5.6, 0.025, 2.6, scene, 0.02);       // front-row rug

// ---- boss office (glass room)
box(9.4, 0.06, 12.6, '#dcd0ea', 10.1, 0.03, -3.6, scene, 0.03);
const partition = new THREE.MeshStandardMaterial({ color: '#d9f1fb', transparent: true, opacity: .28, roughness: .05 });
box(0.1, 4.2, 12.4, partition, 5.3, 2.1, -3.8, scene, 0.02);
box(7, 4.2, 0.1, partition, 11.6, 2.1, 2.6, scene, 0.02);
for (const [x, z] of [[5.3, -9.9], [5.3, -3.8], [5.3, 2.4], [8.1, 2.6], [15, 2.6]]) box(0.16, 4.3, 0.16, '#5c5466', x, 2.15, z, scene, 0.03);
box(0.16, 0.16, 12.6, '#5c5466', 5.3, 4.25, -3.8, scene, 0.03);
box(7, 0.16, 0.16, '#5c5466', 11.6, 4.25, 2.6, scene, 0.03);
const bossSign = canvasPlane(2.2, 0.55, 256, 64);
bossSign.ctx.fillStyle = '#3d3a4b'; bossSign.ctx.font = '800 40px Segoe UI'; bossSign.ctx.textAlign = 'center'; bossSign.ctx.fillText('BOSS', 128, 46); bossSign.tex.needsUpdate = true;
bossSign.mesh.position.set(11.6, 3.4, 2.66); scene.add(bossSign.mesh);

// ---- wall boards (live data)
const teamBoard = canvasPlane(7, 3.4, 840, 408);
teamBoard.mesh.position.set(-14.93, 3.4, -3.6); teamBoard.mesh.rotation.y = Math.PI / 2; scene.add(teamBoard.mesh);
box(0.12, 3.6, 7.2, '#5c4a3a', -15.0, 3.4, -3.6, scene, 0.04);
const bossBoard = canvasPlane(7.4, 3.2, 888, 384);
bossBoard.mesh.position.set(10.1, 3.5, -9.93); scene.add(bossBoard.mesh);
box(7.6, 3.4, 0.12, '#3d3a4b', 10.1, 3.5, -10.0, scene, 0.04);
const sign = canvasPlane(6.5, 0.9, 780, 108);
sign.mesh.position.set(-4, 5.55, -9.95); scene.add(sign.mesh);

// ---- decor
function plant(x, z, s = 1) {
  const g = new THREE.Group(); g.position.set(x, 0, z); g.scale.setScalar(s); scene.add(g);
  mesh(new THREE.CylinderGeometry(0.42, 0.32, 0.8, 16), '#d97c5b', 0, 0.4, 0, g);
  for (const [a, b, c, r] of [[0, 1.4, 0, .55], [.3, 1.9, .1, .42], [-.25, 1.75, -.15, .4], [.05, 2.3, -.05, .32]])
    mesh(new THREE.IcosahedronGeometry(r, 0), '#5aa469', a, b, c, g);
}
plant(-14, -9, 1.1); plant(4.4, -9.2); plant(14.2, -9.2, 1.2); plant(-14, 9); plant(4.3, 8.8, .9);
// lounge
box(4.2, 0.7, 1.5, '#7a8fc9', -12.2, 0.55, 7.6, scene, 0.25); box(4.2, 1.1, 0.4, '#6c80bb', -12.2, 1.0, 8.35, scene, 0.18);
box(0.5, 0.9, 1.5, '#6c80bb', -14.2, 0.75, 7.6, scene, 0.2); box(0.5, 0.9, 1.5, '#6c80bb', -10.2, 0.75, 7.6, scene, 0.2);
box(2.2, 0.12, 1.1, '#c99a6b', -12.2, 0.55, 5.6, scene, 0.05); box(1.6, 0.5, 0.6, '#a87d55', -12.2, 0.25, 5.6, scene, 0.05);
mesh(new THREE.CylinderGeometry(0.16, 0.14, 0.3, 14), '#ffffff', -11.8, 0.76, 5.5);
// water cooler + coffee
box(0.8, 1.6, 0.8, '#e9eef2', -14.2, 0.8, -0.6, scene, 0.12);
mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.9, 16), new THREE.MeshStandardMaterial({ color: '#8fd3f4', transparent: true, opacity: .7 }), -14.2, 2.05, -0.6);
box(2.4, 1.1, 0.9, '#a87d55', 1.8, 0.55, 8.9, scene, 0.06); box(0.7, 0.8, 0.6, '#3b3b3b', 1.4, 1.5, 8.9, scene, 0.08);
mesh(new THREE.CylinderGeometry(0.13, 0.11, 0.26, 14), '#f0643f', 2.3, 1.24, 8.8);
// bookshelf
box(0.7, 3.2, 3, '#a87d55', -14.6, 1.6, 2.2, scene, 0.05);
for (let r = 0; r < 3; r++) for (let i = 0; i < 6; i++) box(0.45, 0.6 + (i % 3) * .1, 0.3, ['#e86f5a', '#5b7fe0', '#f2c14e', '#3fae8c', '#d9548c', '#7a6a5a'][(i + r) % 6], -14.5, 0.75 + r * 1.0, 1.0 + i * 0.45, scene, 0.03);
// boss office extras: sofa, trophy, plant
box(3, 0.6, 1.2, '#8a6f9e', 12.6, 0.5, 0.9, scene, 0.22); box(3, 0.9, 0.35, '#7a6190', 12.6, 0.9, 1.45, scene, 0.15);

// ------------------------------------------------------------------ stations + characters
const stations = {};
const clickables = [];

function character(a) {
  const g = new THREE.Group();
  const shirt = a.acc === 'tie' ? '#3d3a4b' : a.color;
  mesh(new THREE.CapsuleGeometry(0.36, 0.42, 6, 14), shirt, 0, 1.5, 0, g);
  for (const s of [-1, 1]) box(0.26, 0.24, 0.8, '#4b5563', s * 0.17, 0.95, -0.3, g, 0.1);   // legs (seated)
  for (const s of [-1, 1]) box(0.24, 0.6, 0.24, '#4b5563', s * 0.17, 0.5, -0.66, g, 0.1);
  const head = new THREE.Group(); head.position.set(0, 2.22, 0); g.add(head);
  mesh(new THREE.SphereGeometry(0.36, 24, 18), a.skin, 0, 0, 0, head);
  const hair = mesh(new THREE.SphereGeometry(0.38, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2.1), a.hair, 0, 0.03, 0.03, head);
  hair.scale.set(1, 0.9, 1);
  for (const s of [-1, 1]) {
    mesh(new THREE.SphereGeometry(0.05, 10, 8), '#1d1d1d', s * 0.13, 0.02, -0.33, head);
    mesh(new THREE.SphereGeometry(0.06, 10, 8), '#f4a3a3', s * 0.22, -0.09, -0.27, head);
  }
  const arms = [];
  for (const s of [-1, 1]) {
    const pivot = new THREE.Group(); pivot.position.set(s * 0.42, 1.78, 0); g.add(pivot);
    mesh(new THREE.CapsuleGeometry(0.1, 0.42, 4, 8), shirt, 0, -0.3, 0, pivot);
    mesh(new THREE.SphereGeometry(0.1, 10, 8), a.skin, 0, -0.6, 0, pivot);
    pivot.rotation.x = 1.0; arms.push(pivot);
  }
  // accessories
  if (a.acc === 'cap') {
    mesh(new THREE.SphereGeometry(0.39, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2.3), '#2f8f73', 0, 0.06, 0, head);
    box(0.5, 0.05, 0.36, '#2f8f73', 0, 0.12, -0.42, head, 0.02);
  } else if (a.acc === 'glasses') {
    for (const s of [-1, 1]) mesh(new THREE.TorusGeometry(0.09, 0.018, 8, 18), '#1d1d1d', s * 0.13, 0.02, -0.34, head);
    box(0.1, 0.02, 0.02, '#1d1d1d', 0, 0.03, -0.35, head, 0.005);
  } else if (a.acc === 'headphones') {
    mesh(new THREE.TorusGeometry(0.4, 0.04, 8, 24, Math.PI), '#2b2b2b', 0, 0.02, 0, head);
    for (const s of [-1, 1]) { const c = mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.1, 16), '#5b7fe0', s * 0.4, 0, 0, head); c.rotation.z = Math.PI / 2; }
  } else if (a.acc === 'beret') {
    const b = mesh(new THREE.SphereGeometry(0.34, 20, 10), '#b83b6e', 0.06, 0.3, 0, head); b.scale.set(1.15, 0.35, 1.1); b.rotation.z = -0.25;
  } else if (a.acc === 'headset') {
    mesh(new THREE.TorusGeometry(0.39, 0.025, 8, 24, Math.PI), '#333', 0, 0.02, 0, head);
    const boom = box(0.03, 0.03, 0.34, '#333', -0.33, -0.16, -0.18, head, 0.01); boom.rotation.y = 0.3;
    mesh(new THREE.SphereGeometry(0.045, 8, 6), '#333', -0.27, -0.17, -0.36, head);
  } else if (a.acc === 'tie') {
    box(0.12, 0.42, 0.04, '#e03a3a', 0, 1.62, -0.36, g, 0.02);
    box(0.42, 0.08, 0.06, '#ffffff', 0, 1.88, -0.3, g, 0.02);
  }
  return { g, head, arms };
}

function drawScreen(st, lines, color, progress = null, extra = null) {
  const { ctx, cv, tex } = st.screen;
  ctx.fillStyle = st.busy ? '#16202c' : '#262630'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = color; ctx.fillRect(0, 0, cv.width, 34);
  ctx.fillStyle = '#fff'; ctx.font = '700 20px Segoe UI'; ctx.fillText(st.a.name, 12, 24);
  ctx.fillStyle = st.busy ? '#7ef0b2' : '#9a9aa8'; ctx.beginPath(); ctx.arc(cv.width - 18, 17, 7, 0, 7); ctx.fill();
  ctx.fillStyle = '#e8e8ee'; ctx.font = '17px Segoe UI';
  let y = 62;
  for (const ln of lines) for (const w of wrap(ctx, ln, cv.width - 24).slice(0, 3)) { if (y > cv.height - 30) break; ctx.fillText(w, 12, y); y += 22; }
  if (extra) extra(ctx, cv);
  if (progress != null) {
    ctx.fillStyle = '#3a3a48'; ctx.fillRect(12, cv.height - 22, cv.width - 24, 10);
    ctx.fillStyle = color; ctx.fillRect(12, cv.height - 22, (cv.width - 24) * Math.min(1, progress / 100), 10);
  }
  tex.needsUpdate = true;
}
function wrap(ctx, text, w) {
  const out = []; let line = '';
  for (const word of String(text).split(' ')) {
    const t = line ? line + ' ' + word : word;
    if (ctx.measureText(t).width > w && line) { out.push(line); line = word; } else line = t;
  }
  if (line) out.push(line); return out;
}

for (const [key, a] of Object.entries(AGENTS)) {
  const root = new THREE.Group(); root.position.set(a.pos[0], 0, a.pos[1]); scene.add(root);
  const W = a.big ? 3.8 : 3, D = a.big ? 1.7 : 1.5;
  box(W, 0.14, D, a.big ? '#6b4b3a' : '#d2a679', 0, 1.08, 0, root, 0.05);
  for (const [x, z] of [[-W / 2 + .2, -D / 2 + .2], [W / 2 - .2, -D / 2 + .2], [-W / 2 + .2, D / 2 - .2], [W / 2 - .2, D / 2 - .2]])
    box(0.12, 1.02, 0.12, a.big ? '#4a3328' : '#9b7651', x, 0.51, z, root, 0.03);
  if (a.big) box(W - 0.3, 0.9, 0.08, '#5a3e30', 0, 0.55, -D / 2 + 0.1, root, 0.03);
  const screen = canvasPlane(1.42, 0.86, 320, 194);
  const monX = a.dual ? -0.8 : 0;
  box(0.12, 0.45, 0.12, '#333', monX, 1.38, -0.45, root, 0.03);
  box(1.56, 1.0, 0.08, '#2b2b33', monX, 1.95, -0.5, root, 0.04);
  screen.mesh.position.set(monX, 1.95, -0.455); root.add(screen.mesh);
  if (a.dual) {
    const m2 = new THREE.Group(); m2.position.set(0.85, 0, -0.35); m2.rotation.y = -0.35; root.add(m2);
    box(0.12, 0.45, 0.12, '#333', 0, 1.38, -0.1, m2, 0.03); box(1.3, 0.85, 0.08, '#2b2b33', 0, 1.9, -0.15, m2, 0.04);
    const s2 = canvasPlane(1.18, 0.72, 160, 98); s2.mesh.position.set(0, 1.9, -0.105); m2.add(s2.mesh);
    const c = s2.ctx; c.fillStyle = '#1b1b22'; c.fillRect(0, 0, 160, 98);
    for (let i = 0; i < 9; i++) { c.fillStyle = ['#5b7fe0', '#f0643f', '#3fae8c'][i % 3]; c.fillRect(8 + i * 16, 60, 12, 26); }
    c.fillStyle = '#fff'; c.fillRect(60, 8, 30, 46); s2.tex.needsUpdate = true;
  }
  box(0.95, 0.05, 0.32, '#f2f2f2', 0, 1.18, 0.15, root, 0.02);
  box(0.16, 0.05, 0.22, '#f2f2f2', 0.75, 1.18, 0.2, root, 0.03);
  mesh(new THREE.CylinderGeometry(0.1, 0.09, 0.2, 12), a.color, -1.15, 1.25, 0.3, root);
  // role props
  if (key === 'scout') { mesh(new THREE.SphereGeometry(0.28, 18, 14), '#5aa9e6', 1.1, 1.55, -0.2, root); box(0.06, 0.25, 0.06, '#a87d55', 1.1, 1.22, -0.2, root, 0.02); }
  if (key === 'highlighter') for (let i = 0; i < 3; i++) box(0.14, 0.32, 0.14, ['#f2c14e', '#ff7aa2', '#7ee0a0'][i], 1.0 + i * .18, 1.3, -0.25, root, 0.05);
  if (key === 'captioner') for (let i = 0; i < 4; i++) { const n = box(0.34, 0.02, 0.34, ['#ffe066', '#ffadad', '#a0e7e5', '#caffbf'][i], 0.9 + (i % 2) * 0.38, 1.17 + i * 0.012, -0.25 + Math.floor(i / 2) * 0.38, root, 0.01); n.rotation.y = i * .2; }
  if (key === 'uploader') { box(0.3, 0.04, 0.56, '#222', 1.0, 1.18, 0.0, root, 0.04); box(0.9, 0.22, 0.6, '#c8b6a0', -0.9, 1.25, -0.25, root, 0.03); }
  if (key === 'boss') { mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.5, 14), '#f2c14e', 1.3, 1.4, -0.3, root); mesh(new THREE.SphereGeometry(0.22, 14, 10), '#f2c14e', 1.3, 1.78, -0.3, root); }

  const chair = new THREE.Group(); chair.position.set(0, 0, 1.25); root.add(chair);
  mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.6, 8), '#444', 0, 0.35, 0, chair);
  mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.06, 5), '#444', 0, 0.06, 0, chair);
  box(0.95, 0.14, 0.9, a.big ? '#3b2d4a' : '#4b4b57', 0, 0.72, 0, chair, 0.06);
  box(0.95, 1.0, 0.14, a.big ? '#3b2d4a' : '#4b4b57', 0, 1.3, 0.45, chair, 0.06);
  const ch = character(a); chair.add(ch.g);
  root.traverse(o => { if (o.isMesh) { o.userData.agent = key; clickables.push(o); } });

  const label = document.createElement('div');
  label.className = 'agent-label';
  label.innerHTML = `<div class="bubble idle"></div><div class="name" style="background:${a.color}">${a.name}<span class="count" hidden></span></div>`;
  label.addEventListener('click', () => openAgent(key));
  $('#labels').append(label);
  stations[key] = { a, root, chair, ch, screen, label, yaw: IDLE_YAW, busy: false, sig: '', phase: Math.random() * 6 };
  stations[key].chair.rotation.y = IDLE_YAW;
}

// ---- click to open an agent
const ray = new THREE.Raycaster(); const mouse = new THREE.Vector2(); let downAt = null;
canvas.addEventListener('pointerdown', e => downAt = [e.clientX, e.clientY]);
canvas.addEventListener('pointerup', e => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  mouse.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(mouse, camera);
  const hit = ray.intersectObjects(clickables, false)[0];
  if (hit) openAgent(hit.object.userData.agent);
});
canvas.addEventListener('pointermove', e => {
  mouse.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(mouse, camera);
  canvas.style.cursor = ray.intersectObjects(clickables, false).length ? 'pointer' : 'default';
});

// ---- flying folders when work passes between desks
const flights = [];
function fly(from, to, color) {
  if (!stations[from] || !stations[to] || from === to) return;
  const m = box(0.6, 0.1, 0.44, color || '#f2c14e', 0, 0, 0, scene, 0.03);
  const p0 = stations[from].root.position.clone().add(new THREE.Vector3(0, 1.3, 0.3));
  const p1 = stations[to].root.position.clone().add(new THREE.Vector3(0, 1.3, 0.3));
  flights.push({ m, p0, p1, t: 0, dur: 1.4 + p0.distanceTo(p1) * 0.04 });
}

// ------------------------------------------------------------------ wall boards
function drawSign(o) {
  const { ctx, cv, tex } = sign;
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = o?.color || '#3d3a4b'; roundRect(ctx, 0, 0, cv.width, cv.height, 30); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = '800 54px Segoe UI'; ctx.textAlign = 'center';
  ctx.fillText((o ? o.name : 'Clip Office') + ' HQ', cv.width / 2, 72); ctx.textAlign = 'left';
  tex.needsUpdate = true;
}
function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }
function drawTeamBoard(o, jobs) {
  const { ctx, cv, tex } = teamBoard;
  ctx.fillStyle = '#fbf7f0'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#2b2622'; ctx.font = '800 38px Segoe UI'; ctx.fillText('Pipeline', 30, 56);
  ctx.font = '22px Segoe UI'; ctx.fillStyle = '#7a7068';
  ctx.fillText([o?.tiktok && 'TikTok ' + o.tiktok, o?.youtube && 'YT ' + o.youtube].filter(Boolean).join('   ·   ') || '', 220, 54);
  const cols = [['scout', 'Scouting'], ['highlights', 'Highlights'], ['edit', 'Editing'], ['caption', 'Captions'], ['upload', 'Ready'], ['live', 'Posted']];
  cols.forEach(([stg, name], i) => {
    const x = 30 + i * 133, n = jobs.filter(j => j.stage === stg && (stg === 'live' || j.status !== 'done')).length;
    const c = AGENTS[STAGE_AGENT[stg]].color;
    ctx.fillStyle = c; roundRect(ctx, x, 90, 120, 280, 18); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.92)'; roundRect(ctx, x + 6, 140, 108, 224, 14); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '700 21px Segoe UI'; ctx.textAlign = 'center'; ctx.fillText(name, x + 60, 124);
    ctx.fillStyle = '#2b2622'; ctx.font = '800 72px Segoe UI'; ctx.fillText(n, x + 60, 270); ctx.textAlign = 'left';
  });
  tex.needsUpdate = true;
}
function drawBossBoard(o) {
  const { ctx, cv, tex } = bossBoard;
  ctx.fillStyle = '#23212c'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#fff'; ctx.font = '800 34px Segoe UI'; ctx.fillText('Views · latest posts', 30, 52);
  const st = o?.boss?.stats || {}; const data = st.chart || [];
  if (!data.length) { ctx.fillStyle = '#9a9aa8'; ctx.font = '24px Segoe UI'; ctx.fillText('Click the Boss and press Refresh stats.', 30, 200); tex.needsUpdate = true; return; }
  ctx.font = '22px Segoe UI'; ctx.fillStyle = '#c9c6d6'; ctx.fillText(`avg ${fmtN(st.avg)}   ·   best ${fmtN(st.best?.views)}   ·   ${st.posts} posts`, 400, 50);
  const max = Math.max(...data.map(d => d.views), 1), bw = (cv.width - 60) / data.length;
  data.forEach((d, i) => {
    const h = Math.max(4, (cv.height - 130) * d.views / max), x = 30 + i * bw;
    ctx.fillStyle = d.views >= st.avg ? '#7ef0b2' : '#f0a36b'; roundRect(ctx, x + 6, cv.height - 40 - h, bw - 12, h, 6); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '18px Segoe UI'; ctx.textAlign = 'center'; ctx.fillText(fmtN(d.views), x + bw / 2, cv.height - 48 - h); ctx.textAlign = 'left';
  });
  const ay = cv.height - 40 - (cv.height - 130) * st.avg / max;
  ctx.strokeStyle = '#ffffff88'; ctx.setLineDash([8, 8]); ctx.beginPath(); ctx.moveTo(24, ay); ctx.lineTo(cv.width - 24, ay); ctx.stroke(); ctx.setLineDash([]);
  tex.needsUpdate = true;
}

// ------------------------------------------------------------------ per-agent status
function agentInfo(key) {
  const jobs = jobsOf(), rt = rtOf(key), stg = AGENT_STAGE[key];
  const mine = jobs.filter(j => j.stage === stg);
  const queued = mine.filter(j => j.status === 'queued').length;
  const failed = mine.filter(j => j.status === 'error').length;
  const o = office();
  let text, cls = 'idle', busy = !!rt.busy, progress = null;
  if (key === 'uploader') {
    const n = mine.filter(j => j.status === 'waiting').length;
    const pend = jobs.filter(j => Object.values(j.platforms || {}).some(p => ['handed_off', 'scheduled'].includes(p.state))).length;
    if (n) { text = `${n} ready. Post now or schedule?`; cls = 'ask'; busy = true; }
    else if (pend) { text = `${pend} handed off. Confirm when posted`; cls = ''; }
    else text = 'Nothing to post yet';
  } else if (key === 'boss') {
    const st = o?.boss?.stats || {};
    if (rt.busy) { text = rt.task; cls = ''; }
    else if (st.posts) { text = `${fmtN(st.avg)} avg views · ${(o.boss.insights || []).length} notes for the team`; cls = ''; }
    else text = 'Refresh me for insights';
  } else if (busy) {
    text = rt.task || 'Working…'; cls = '';
    if (key === 'editor' && rt.progress) { text += ` · ${Math.round(rt.progress)}%`; progress = rt.progress; }
    if (key === 'scout' || key === 'highlighter') progress = rt.progress || null;
  } else if (queued) { text = `${queued} in my queue`; cls = ''; }
  else text = { scout: 'Give me a @youtuber', highlighter: 'Waiting for videos', editor: 'Waiting for clips', captioner: 'Waiting for edits' }[key];
  if (failed) text += ` · ${failed} failed`;
  return { text, cls, busy, progress, queued: queued + (busy && key !== 'uploader' && key !== 'boss' ? 1 : 0) };
}

function updateStations() {
  for (const [key, st] of Object.entries(stations)) {
    const info = agentInfo(key);
    st.busy = info.busy && key !== 'boss' || (key === 'boss' && rtOf('boss').busy);
    st.asking = info.cls === 'ask';
    const b = st.label.querySelector('.bubble');
    b.textContent = info.text; b.className = 'bubble ' + info.cls;
    const c = st.label.querySelector('.count');
    c.hidden = !info.queued; c.textContent = info.queued;
    const sig = key + info.text + st.busy + Math.round(info.progress || 0);
    if (sig !== st.sig) {
      st.sig = sig;
      const lines = [info.text];
      let extra = null;
      if (key === 'highlighter') {
        const j = jobsOf().find(j => j.kind === 'source' && j.curve && j.status !== 'error' && j.id === rtOf(key).job) || jobsOf().filter(j => j.kind === 'source' && j.curve).at(-1);
        if (j) extra = (ctx, cv) => { ctx.strokeStyle = '#f2c14e'; ctx.lineWidth = 2; ctx.beginPath(); j.curve.forEach((v, i) => { const x = 12 + i * (cv.width - 24) / j.curve.length, y = cv.height - 32 - v * 60; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke(); };
      }
      if (key === 'boss') { const st2 = office()?.boss?.stats; if (st2?.posts) lines.push(`${st2.posts} posts tracked · best ${fmtN(st2.best?.views)}`); }
      drawScreen(st, lines, st.a.color, info.progress, extra);
    }
  }
}

// ------------------------------------------------------------------ animation loop
const tmp = new THREE.Vector3();
const clock = new THREE.Clock();
function frame() {
  const dt = Math.min(clock.getDelta(), 0.05), t = clock.elapsedTime;
  controls.update();
  for (const st of Object.values(stations)) {
    const target = st.busy && !st.asking ? 0 : IDLE_YAW;
    st.yaw += (target - st.yaw) * Math.min(1, dt * 3);
    st.chair.rotation.y = st.yaw;
    const [l, r] = st.ch.arms;
    if (st.busy && !st.asking) {
      l.rotation.x = 1.15 + Math.sin(t * 18 + st.phase) * 0.12;
      r.rotation.x = 1.15 + Math.sin(t * 18 + st.phase + 2) * 0.12;
      st.ch.head.rotation.x = 0.12 + Math.sin(t * 2 + st.phase) * 0.03;
      l.rotation.z = r.rotation.z = 0;
    } else if (st.asking) {           // waving at you
      r.rotation.x = 0.2; r.rotation.z = 2.6 + Math.sin(t * 7) * 0.35;
      l.rotation.x = 0.4; l.rotation.z = 0;
      st.ch.head.rotation.x = 0;
    } else {
      l.rotation.x = r.rotation.x = 0.5 + Math.sin(t * 1.5 + st.phase) * 0.04;
      l.rotation.z = r.rotation.z = 0;
      st.ch.head.rotation.x = Math.sin(t * 0.8 + st.phase) * 0.05;
    }
    st.ch.g.position.y = Math.sin(t * 2 + st.phase) * 0.02;
    tmp.copy(st.root.position).add(new THREE.Vector3(0, st.a.big ? 3.3 : 3.15, 1.2)).project(camera);
    st.label.style.left = ((tmp.x + 1) / 2 * innerWidth) + 'px';
    st.label.style.top = ((1 - tmp.y) / 2 * innerHeight) + 'px';
  }
  for (let i = flights.length - 1; i >= 0; i--) {
    const f = flights[i]; f.t += dt / f.dur;
    const k = Math.min(1, f.t), e = k < .5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    f.m.position.lerpVectors(f.p0, f.p1, e); f.m.position.y += Math.sin(k * Math.PI) * 3;
    f.m.rotation.y = k * 6;
    if (k >= 1) { scene.remove(f.m); flights.splice(i, 1); }
  }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ handoff detection
let prev = null;
function detectHandoffs() {
  const now = new Map(jobsOf().map(j => [j.id, j]));
  if (prev) {
    for (const [id, j] of now) {
      const p = prev.get(id);
      if (p && p.stage !== j.stage) fly(STAGE_AGENT[p.stage], STAGE_AGENT[j.stage], AGENTS[STAGE_AGENT[j.stage]].color);
      if (!p && j.kind === 'source') fly('scout', 'highlighter', AGENTS.highlighter.color);
      if (!p && j.kind === 'clip') fly('highlighter', 'editor', AGENTS.editor.color);
    }
  }
  prev = new Map([...now].map(([id, j]) => [id, { stage: j.stage }]));
}

// ------------------------------------------------------------------ UI: tabs, chips
function renderTabs() {
  $('#tabs').innerHTML = S.offices.map(o => {
    const n = S.jobs.filter(j => j.office === o.id && j.stage === 'upload' && j.status === 'waiting').length;
    return `<button class="tab ${o.id === cur ? 'active' : ''}" data-office="${esc(o.id)}"><span class="dot" style="background:${esc(o.color)}"></span>${esc(o.name)}${n ? `<span class="badge">${n}</span>` : ''}</button>`;
  }).join('');
  const o = office();
  const srcs = o?.sources || [];
  $('#chips').innerHTML = srcs.map(s => `<span class="chip" data-src="${esc(s)}">${esc(s.replace(/^https?:\/\/(www\.)?youtube\.com\//, ''))}</span>`).join('') +
    (srcs.length > 1 ? `<span class="chip all" data-all="1">Scout all saved sources</span>` : '');
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('[data-office]'); if (b) switchOffice(b.dataset.office); });
$('#chips').addEventListener('click', e => {
  const c = e.target.closest('.chip'); if (!c) return;
  if (c.dataset.all) return act(async () => { await api('/api/scout', { office: cur, sources: office().sources }); toast(`Scout is checking ${office().sources.length} sources.`); refresh(); });
  $('#cmdInput').value = c.dataset.src; $('#cmdInput').focus();
});
function switchOffice(id) {
  cur = id; try { localStorage.setItem('office', id); } catch (_) { }
  prev = null; view = { kind: 'team' }; lastPanel = '';
  update();
}
$('#command').addEventListener('submit', e => {
  e.preventDefault();
  const v = $('#cmdInput').value.trim(); if (!v || !cur) return;
  act(async () => { await api('/api/scout', { office: cur, source: v }); $('#cmdInput').value = ''; toast('Scout is on it.'); refresh(); });
});

// ------------------------------------------------------------------ UI: panel
let lastPanel = '';
function openAgent(key) { view = { kind: 'agent', agent: key }; lastPanel = ''; renderPanel(true); }
function openTeam() { view = { kind: 'team' }; lastPanel = ''; renderPanel(true); }

function stageChip(j) {
  if (j.status === 'error') return `<span class="stage error">Failed</span>`;
  if (j.status === 'working') return `<span class="stage working">${esc(AGENTS[STAGE_AGENT[j.stage]].name)} working</span>`;
  if (j.status === 'waiting') return `<span class="stage waiting">Needs you</span>`;
  if (j.status === 'queued') return `<span class="stage">Queued · ${esc(AGENTS[STAGE_AGENT[j.stage]].name)}</span>`;
  if (j.stage === 'live') {
    const st = Object.values(j.platforms || {}).map(p => p.state);
    return `<span class="stage">${st.includes('posted') ? 'Posted' : st.includes('scheduled') ? 'Scheduled' : st.includes('handed_off') ? 'In Studio' : 'Done'}</span>`;
  }
  return `<span class="stage">Done</span>`;
}
function jobCard(j, opts = {}) {
  const thumb = j.video_id ? `<div class="thumb" style="background-image:url('https://i.ytimg.com/vi/${esc(j.video_id)}/mqdefault.jpg')"></div>` : '';
  let title, meta;
  if (j.kind === 'scout') { title = 'Scout: ' + j.source; meta = j.found != null ? `${j.found} video(s) sent to Highlighter` : (j.auto ? 'auto-scout' : ''); }
  else if (j.kind === 'source') { title = j.title; meta = `${esc(j.creator || '')} · ${fmtT(j.duration)} · ${esc(j.why || '')}${j.clips != null ? ` · ${j.clips} clip(s)` : ''}`; }
  else { title = j.title; meta = `Clip ${j.clip_no} · ${fmtT(j.start)}–${fmtT(j.end)} (${Math.round(j.end - j.start)}s)` + (j.reasons?.length ? ' · ' + esc(j.reasons.join(', ')) : ''); }
  const spark = opts.spark && j.curve ? sparkSvg(j) : '';
  const bar = j.status === 'working' && j.progress ? `<div class="bar"><i style="width:${j.progress}%"></i></div>` : '';
  const log = (j.log || []).slice(-8).reverse().map(([ts, a, t]) => `<div><b>${esc(AGENTS[a]?.name || a)}</b>: ${esc(t)}</div>`).join('');
  return `<div class="job" data-id="${esc(j.id)}">
    <div class="row">${thumb}<div style="flex:1;min-width:0"><div class="t">${esc(title)}</div><div class="m">${meta}</div></div>${stageChip(j)}</div>
    ${spark}${bar}
    ${j.error ? `<div class="err">${esc(j.error)}</div>` : ''}
    <div class="acts">${j.status === 'error' ? `<button class="small primary" data-act="retry">Retry</button>` : ''}
      ${j.file ? `<button class="small ghost" data-act="reveal">Show file</button>` : ''}
      ${opts.extra || ''}
      ${j.status !== 'working' ? `<button class="small ghost danger" data-act="delete">Remove</button>` : ''}</div>
    ${log ? `<details class="log"><summary>Activity</summary>${log}</details>` : ''}
  </div>`;
}
function sparkSvg(j) {
  const n = j.curve.length, pts = j.curve.map((v, i) => `${(i / (n - 1) * 300).toFixed(1)},${(32 - v * 30).toFixed(1)}`).join(' ');
  const clips = jobsOf().filter(c => c.parent === j.id && c.kind === 'clip');
  const rects = clips.map(c => `<rect x="${c.start / j.duration * 300}" y="0" width="${Math.max(2, (c.end - c.start) / j.duration * 300)}" height="34" fill="#f0643f33"/>`).join('');
  return `<svg class="spark" viewBox="0 0 300 34" preserveAspectRatio="none">${rects}<polyline points="${pts}" fill="none" stroke="#e8a028" stroke-width="1.5"/></svg>`;
}

function approvalCard(j, o) {
  const plats = j.platforms || {};
  const sug = S.suggested?.[o.id] || '';
  const win = o.boss?.best_window;
  const sugText = win ? `Boss: your best window is ${hr(win[0])}–${hr(win[1])}.` : 'Boss: no best time yet; 7–10 PM is a common evening peak.';
  const platRows = Object.entries(plats).map(([p, s]) => {
    const name = p === 'tt' ? 'TikTok ' + (o.tiktok || '') : 'YouTube Shorts ' + (o.youtube || '');
    let body;
    if (s.state === 'waiting') body = `
      <div class="btns"><button class="primary small" data-act="now" data-p="${p}">Post now</button>
      <button class="ghost small" data-act="schedtoggle" data-p="${p}">Schedule…</button>
      <button class="ghost small" data-act="skip" data-p="${p}">Skip</button></div>
      <div class="sched" data-sched="${p}" hidden><input type="datetime-local" value="${esc(sug)}"><button class="primary small" data-act="schedule" data-p="${p}">Schedule</button></div>
      <div class="hint">${esc(sugText)}</div>`;
    else if (s.state === 'handed_off' || s.state === 'scheduled') body = `
      <div class="hint">${s.state === 'scheduled' ? `Set Studio's schedule to <b>${esc((s.when || '').replace('T', ' '))}</b>. ` : ''}Studio and the video folder are open: drag the video in, paste the caption, ${s.state === 'scheduled' ? 'schedule' : 'post'}.</div>
      <div class="btns" style="margin-top:6px"><button class="ghost small" data-act="copy" data-p="${p}">Copy caption</button><button class="ghost small" data-act="studio" data-p="${p}">Open Studio again</button><button class="ghost small" data-act="reveal">Show file</button></div>
      <div class="sched"><input type="text" placeholder="Post link (optional)" data-link="${p}"><button class="primary small" data-act="posted" data-p="${p}">Mark posted</button></div>
      <div class="hint">The Boss also finds it automatically on the next stats refresh.</div>`;
    else if (s.state === 'posted') body = `<div class="hint">Posted${s.link ? ` · <a href="${esc(s.link)}" target="_blank" rel="noopener">open</a>` : ''}${s.views != null ? ` · ${fmtN(s.views)} views` : ''}</div>`;
    else body = `<div class="hint">Skipped.</div>`;
    return `<div class="plat"><h4>${esc(name)} <span class="stage">${esc(s.state.replace('_', ' '))}</span></h4>${body}</div>`;
  }).join('');
  const waiting = Object.values(plats).some(s => s.state === 'waiting');
  return `<div class="job approve" data-id="${esc(j.id)}">
    ${j.file ? `<video src="/media/${esc(j.id)}?t=${TOKEN}" controls preload="metadata" playsinline></video>` : ''}
    <div class="t" style="margin-top:8px">Clip ${j.clip_no} · ${esc(j.title)}</div>
    <div class="m">${fmtT(j.start)}–${fmtT(j.end)} · ${Math.round(j.end - j.start)}s · hook “${esc(j.hook || '')}”</div>
    ${plats.tt ? `<label>TikTok caption<textarea data-field="caption_tt" rows="3" ${waiting ? '' : 'readonly'}>${esc(j.caption_tt || '')}</textarea></label>` : ''}
    ${plats.yt ? `<label>YouTube title<input type="text" data-field="yt_title" value="${esc(j.yt_title || '')}" ${waiting ? '' : 'readonly'}></label>
      <label>YouTube description<textarea data-field="caption_yt" rows="2" ${waiting ? '' : 'readonly'}>${esc(j.caption_yt || '')}</textarea></label>` : ''}
    ${platRows}
    <div class="acts">${waiting ? `<button class="small ghost" data-act="rerender">Re-render</button>` : ''}<button class="small ghost danger" data-act="delete">Remove</button></div>
  </div>`;
}
const hr = h => `${(h % 12) || 12} ${h % 24 < 12 ? 'AM' : 'PM'}`;

function panelHtml() {
  const o = office();
  if (!o) return [`<h2>Welcome to Clip Office</h2><p>One office per TikTok / Shorts account.</p>`,
    `<div class="empty">Create your first office to hire the team.</div><button class="primary" data-act="newoffice">+ New office</button>`];
  const jobs = jobsOf();
  if (view.kind === 'team') {
    const lanes = Object.entries(AGENTS).map(([k, a]) => {
      const stg = AGENT_STAGE[k], n = k === 'boss' ? (o.boss?.insights || []).length : jobs.filter(j => j.stage === stg && j.status !== 'done').length;
      const hot = k === 'uploader' && jobs.some(j => j.stage === 'upload' && j.status === 'waiting');
      return `<div class="lane ${hot ? 'hot' : ''}" data-agent="${k}"><b style="color:${a.color}">${n}</b><span>${a.name}${k === 'boss' ? ' notes' : ''}</span></div>`;
    }).join('');
    const waiting = jobs.filter(j => j.stage === 'upload' && j.status === 'waiting');
    const recent = jobs.slice().sort((a, b) => b.updated - a.updated).slice(0, 12);
    return [`<h2><span class="avatar" style="background:${esc(o.color)}">${esc(o.name[0])}</span>${esc(o.name)}</h2>
      <p>${[o.tiktok && 'TikTok ' + esc(o.tiktok), o.youtube && 'YouTube ' + esc(o.youtube)].filter(Boolean).join(' · ')}${o.niche ? ' · ' + esc(o.niche) : ''}</p>`,
      `<div class="lanes">${lanes}</div>
      ${waiting.length ? `<div class="section">Needs you</div><button class="primary" style="width:100%" data-agent="uploader">${waiting.length} video(s) ready: post or schedule</button>` : ''}
      ${o.notes ? `<div class="section">Office rules</div><div class="hint">${esc(o.notes)}</div>` : ''}
      <div class="section">Recent work</div>
      ${recent.length ? recent.map(j => jobCard(j)).join('') : `<div class="empty">Nothing yet. Type a @youtuber in the box at the bottom left and press Send Scout. Click any team member to see their desk.</div>`}`];
  }
  const k = view.agent, a = AGENTS[k];
  const head = `<button class="ghost small back" data-act="team">← Team</button>
    <h2><span class="avatar" style="background:${a.color}">${a.name[0]}</span>${a.name}</h2><p>${a.role}</p>`;
  const by = (filter) => jobs.filter(filter).sort((x, y) => y.updated - x.updated);
  if (k === 'scout') {
    const list = by(j => j.kind === 'scout');
    return [head, `<div class="hint">Give me a <b>@youtuber</b>, a channel or video link, or search words. For channels I pick the uploads getting more views than usual and skip videos this office already used.</div>
      <div class="section">Requests</div>${list.map(j => jobCard(j)).join('') || '<div class="empty">No requests yet.</div>'}`];
  }
  if (k === 'highlighter') {
    const list = by(j => j.kind === 'source');
    return [head, `<div class="hint">I read YouTube's “Most replayed” graph, timestamps people mention in comments, and audio spikes, then keep the strongest moments (orange bands).</div>
      <div class="section">Source videos</div>${list.map(j => jobCard(j, { spark: true })).join('') || '<div class="empty">Waiting for Scout.</div>'}`];
  }
  if (k === 'editor') {
    const list = by(j => j.kind === 'clip' && (j.stage === 'edit' || j.file)).slice(0, 30);
    const s = o.settings;
    return [head, `<div class="hint">1080×1920 · ${esc(s.framing)} · ${s.captions ? 'subtitles' : 'no subtitles'} · ${s.headline ? 'headline' : 'no headline'} · ${s.watermark ? 'watermark' : 'no watermark'}. Change in Settings.</div>
      <div class="section">Clips</div>${list.map(j => jobCard(j, { extra: j.file && j.stage !== 'edit' ? `<button class="small ghost" data-act="rerender">Re-render</button>` : '' })).join('') || '<div class="empty">Waiting for the Highlighter.</div>'}`];
  }
  if (k === 'captioner') {
    const list = by(j => j.kind === 'clip' && (j.stage === 'caption' || j.caption_tt)).slice(0, 30);
    const b = o.boss || {};
    return [head, `<div class="hint">Core tags: ${esc(o.hashtags || '(none set)')}. ${b.top_tags?.length ? 'Boss says these work: ' + esc(b.top_tags.join(' ')) + '. ' : ''}${b.hook_rank?.length ? 'Best hook style: “' + esc(b.hook_rank[0]) + '”.' : ''}</div>
      <div class="section">Captions</div>${list.map(j => `<div class="job" data-id="${esc(j.id)}"><div class="t">Clip ${j.clip_no} · ${esc(j.title)}</div>${j.caption_tt ? `<div class="m" style="color:var(--ink);margin-top:6px">${esc(j.caption_tt)}</div>` : ''}${j.yt_title ? `<div class="m">YT: ${esc(j.yt_title)}</div>` : ''}<div style="margin-top:6px">${stageChip(j)}</div></div>`).join('') || '<div class="empty">Waiting for the Editor.</div>'}`];
  }
  if (k === 'uploader') {
    const waiting = by(j => j.stage === 'upload' && j.status === 'waiting');
    const pending = by(j => j.stage === 'live' && Object.values(j.platforms || {}).some(p => ['handed_off', 'scheduled'].includes(p.state)));
    const posted = by(j => j.stage === 'live' && !pending.includes(j)).slice(0, 10);
    return [head, `<div class="hint"><b>Post now</b> copies the caption, opens ${esc(o.name)}'s own Studio login, and shows the video file to drag in. <b>Schedule</b> does the same and tells you the time to set in Studio's scheduler.</div>
      <div class="section">Ready for you (${waiting.length})</div>${waiting.map(j => approvalCard(j, o)).join('') || '<div class="empty">Nothing waiting.</div>'}
      ${pending.length ? `<div class="section">Handed off, confirm when live</div>${pending.map(j => approvalCard(j, o)).join('')}` : ''}
      ${posted.length ? `<div class="section">Done</div>${posted.map(j => approvalCard(j, o)).join('')}` : ''}`];
  }
  if (k === 'boss') {
    const b = o.boss || {}, st = b.stats || {}, busy = rtOf('boss').busy;
    const ins = (b.insights || []).map(i => `<div class="insight ${esc(i.kind)}"><span class="who" style="background:${AGENTS[i.agent]?.color || '#555'}">${esc(AGENTS[i.agent]?.name || i.agent)}</span><span>${esc(i.text)}</span></div>`).join('');
    const posts = [...(b.posts?.tt || []).map(p => ({ ...p, plat: 'TT' })), ...(b.posts?.yt || []).map(p => ({ ...p, plat: 'YT' }))].sort((x, y) => y.views - x.views).slice(0, 12);
    return [head, `<button class="primary" data-act="bossrefresh" ${busy ? 'disabled' : ''}>${busy ? 'Reading stats…' : 'Refresh stats'}</button>
      <span class="hint">Last checked ${ago(b.refreshed)} · auto every 3 h</span>
      ${(b.errors || []).map(e => `<div class="err" style="color:var(--bad);font-size:12px;margin-top:6px">${esc(e)}</div>`).join('')}
      ${st.posts ? `<div class="section">Numbers</div><div class="stats"><div class="stat"><b>${st.posts}</b><span>posts</span></div><div class="stat"><b>${fmtN(st.avg)}</b><span>avg views</span></div><div class="stat"><b>${fmtN(st.median)}</b><span>median</span></div></div>` : ''}
      <div class="section">Coaching notes</div>${ins || '<div class="empty">Press Refresh stats. I read your public TikTok and Shorts numbers, no login needed.</div>'}
      ${posts.length ? `<div class="section">Top posts</div><table class="posts">${posts.map(p => `<tr><td>${p.plat}</td><td><a href="${esc(p.url)}" target="_blank" rel="noopener">${esc((p.title || '').slice(0, 60))}</a></td><td>${fmtN(p.views)}</td></tr>`).join('')}</table>` : ''}`];
  }
  return ['', ''];
}

function renderPanel(force = false) {
  const body = $('#panelBody');
  if (!force && body.contains(document.activeElement) && document.activeElement.matches('input,textarea,select')) return;
  if (!force && body.querySelector('video') && [...body.querySelectorAll('video')].some(v => !v.paused)) return;
  const [h, b] = panelHtml();
  const sig = h + b;
  if (sig === lastPanel) return;
  lastPanel = sig;
  const scroll = body.scrollTop;
  $('#panelHead').innerHTML = h; body.innerHTML = b;
  if (!force) body.scrollTop = scroll;
}

// panel actions
document.addEventListener('click', e => {
  const btn = e.target.closest('[data-act],[data-agent]');
  if (!btn || !btn.closest('#panel')) return;
  if (btn.dataset.agent && !btn.dataset.act) return openAgent(btn.dataset.agent);
  const a = btn.dataset.act, card = btn.closest('[data-id]'), id = card?.dataset.id, p = btn.dataset.p;
  const job = S.jobs.find(j => j.id === id);
  if (a === 'team') return openTeam();
  if (a === 'newoffice') return openForm(null);
  if (a === 'bossrefresh') return act(async () => { await api('/api/boss/refresh', { office: cur }); toast('Boss is reading your latest numbers…'); refresh(); });
  if (a === 'retry') return act(async () => { await api('/api/job', { id, action: 'retry' }); refresh(); });
  if (a === 'delete') { if (confirm('Remove this from the office? (Video files on disk are kept.)')) act(async () => { await api('/api/job', { id, action: 'delete' }); refresh(); }); return; }
  if (a === 'rerender') return act(async () => { await api('/api/job', { id, action: 'rerender' }); toast('Sent back to the Editor.'); refresh(); });
  if (a === 'reveal') return act(() => api('/api/reveal', { id }));
  if (a === 'studio') return act(() => api('/api/studio', { id, platform: p }));
  if (a === 'copy') return copyCaption(job, p).then(() => toast('Caption copied.'));
  if (a === 'schedtoggle') { const s = card.querySelector(`[data-sched="${p}"]`); s.hidden = !s.hidden; return; }
  if (a === 'skip') return act(async () => { await api('/api/upload', { id, platform: p, mode: 'skip' }); refresh(); });
  if (a === 'now' || a === 'schedule') return act(async () => {
    await saveFields(card);
    const when = a === 'schedule' ? card.querySelector(`[data-sched="${p}"] input`).value : '';
    await api('/api/upload', { id, platform: p, mode: a, when });
    const fresh = await api('/api/state'); S = fresh;
    await copyCaption(S.jobs.find(j => j.id === id), p);
    toast(a === 'now' ? 'Caption copied. Studio and the video folder are open: drag the video in, paste, Post.'
      : `Caption copied. In Studio, turn on Schedule and set ${when.replace('T', ' ')}.`);
    update();
  });
  if (a === 'posted') return act(async () => { const link = card.querySelector(`[data-link="${p}"]`)?.value || ''; await api('/api/posted', { id, platform: p, link }); toast('Nice. The Boss will track it.'); refresh(); });
});
document.addEventListener('change', e => {
  const f = e.target.closest('[data-field]'); if (!f) return;
  const card = f.closest('[data-id]');
  act(() => saveFields(card));
});
async function saveFields(card) {
  const body = { id: card.dataset.id, action: 'update' };
  card.querySelectorAll('[data-field]').forEach(f => body[f.dataset.field] = f.value);
  if (Object.keys(body).length > 2) await api('/api/job', body);
}
async function copyCaption(j, p) {
  if (!j) return;
  const text = p === 'yt' ? `${j.yt_title || ''}\n\n${j.caption_yt || ''}` : (j.caption_tt || '');
  try { await navigator.clipboard.writeText(text); } catch (_) { toast('Could not copy automatically. Select the caption and press Ctrl+C.', true); }
}

// ------------------------------------------------------------------ office settings form
const form = $('#officeForm');
let editing = null;
function openForm(o) {
  editing = o;
  $('#formTitle').textContent = o ? `${o.name} settings` : 'New office';
  $('#deleteOffice').hidden = !o;
  const s = o?.settings || { videos_per_scout: 2, clips_per_video: 3, min_len: 30, max_len: 60, framing: 'Blurred background', captions: true, headline: true, watermark: true, auto_scout_hours: 0 };
  form.framing.innerHTML = (S?.framings || ['Blurred background']).map(f => `<option>${esc(f)}</option>`).join('');
  form.name.value = o?.name || ''; form.color.value = o?.color || '#ff6b4a';
  form.tiktok.value = o?.tiktok || ''; form.youtube.value = o?.youtube || '';
  form.niche.value = o?.niche || ''; form.hashtags.value = o?.hashtags || '';
  form.sources.value = (o?.sources || []).join('\n'); form.notes.value = o?.notes || '';
  for (const k of ['videos_per_scout', 'clips_per_video', 'min_len', 'max_len', 'auto_scout_hours']) form[k].value = s[k];
  form.framing.value = s.framing;
  for (const k of ['captions', 'headline', 'watermark']) form[k].checked = !!s[k];
  $('#modal').hidden = false; form.name.focus();
}
$('#cancelForm').onclick = () => $('#modal').hidden = true;
$('#settingsBtn').onclick = () => openForm(office());
$('#newOffice').onclick = () => openForm(null);
$('#folderBtn').onclick = () => cur && act(() => api('/api/folder', { office: cur }));
$('#deleteOffice').onclick = () => {
  if (!editing || !confirm(`Delete the ${editing.name} office and its job list? Video files on disk are kept.`)) return;
  act(async () => { await api('/api/office/delete', { office: editing.id }); $('#modal').hidden = true; cur = null; refresh(); });
};
form.addEventListener('submit', e => {
  e.preventDefault();
  const settings = {};
  for (const k of ['videos_per_scout', 'clips_per_video', 'min_len', 'max_len', 'auto_scout_hours']) settings[k] = Number(form[k].value);
  settings.framing = form.framing.value;
  for (const k of ['captions', 'headline', 'watermark']) settings[k] = form[k].checked;
  act(async () => {
    const r = await api('/api/office/save', {
      id: editing?.id, name: form.name.value, color: form.color.value, tiktok: form.tiktok.value, youtube: form.youtube.value,
      niche: form.niche.value, hashtags: form.hashtags.value, sources: form.sources.value, notes: form.notes.value, settings,
    });
    $('#modal').hidden = true; toast(editing ? 'Saved.' : 'Office opened. Say hi to the team!');
    await refresh(); switchOffice(r.id);
  });
});

// ------------------------------------------------------------------ main loop
function update() {
  if (!S) return;
  if (!office() && S.offices.length) cur = S.offices[0].id;
  renderTabs();
  drawSign(office()); drawTeamBoard(office(), jobsOf()); drawBossBoard(office());
  detectHandoffs(); updateStations(); renderPanel();
}
async function refresh() {
  try { S = await api('/api/state'); update(); $('#loading').hidden = true; }
  catch (e) { $('#loading').textContent = 'Clip Office server is not running. Start it from the desktop shortcut.'; $('#loading').hidden = false; }
}
await refresh();
if (S && !S.offices.length) openForm(null);
setInterval(refresh, 1500);
frame();
