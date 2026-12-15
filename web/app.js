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
  splitter:    { name: 'Splitter',       role: 'Cuts whole episodes into TikTok-length parts', color: '#8a63d2', pos: [-2.4, -5.6], skin: '#d9a77f', hair: '#6b4a2e', acc: 'headset', room: 'highlighter' },
  editor:      { name: 'Editor',         role: 'Renders 9:16 shorts with subtitles',        color: '#5b7fe0', pos: [0, -5.6],   skin: '#f3d2b6', hair: '#c77b3a', acc: 'headphones', dual: true },
  captioner:   { name: 'Caption Master', role: 'Writes captions and picks hashtags',        color: '#d9548c', pos: [-2.5, 1.8], skin: '#8d5a3f', hair: '#2a1b14', acc: 'beret' },
  uploader:    { name: 'Uploader',       role: 'Asks you: post now or schedule',            color: '#f0643f', pos: [-8.8, 1.8], skin: '#e7b894', hair: '#5d3a22', acc: 'headset' },
  boss:        { name: 'Boss',           role: 'Tracks results and coaches the team',       color: '#3d3a4b', pos: [9.8, -4.2], skin: '#eac09c', hair: '#2b2b2b', acc: 'tie', big: true },
};
const STAGE_AGENT = { scout: 'scout', highlights: 'highlighter', split: 'splitter', edit: 'editor', caption: 'captioner', upload: 'uploader', live: 'boss' };
const AGENT_STAGE = Object.fromEntries(Object.entries(STAGE_AGENT).map(([s, a]) => [a, s]));
const IDLE_YAW = -2.356;   // faces the camera when not working

// ---- the Research office: same building and desks, a different team with a different job
const RTEAM = {
  scout:       { id: 'yt',         name: 'Shorts Scout',     role: 'Scans YouTube Shorts for what is blowing up this week',  color: '#e5483b' },
  highlighter: { id: 'tt',         name: 'TikTok Watcher',   role: "Reads TikTok's public trend charts (no login needed)",    color: '#16b8be' },
  splitter:    { id: 'digger',     name: 'Source Digger',    role: 'Finds long YouTube videos a new office could clip',        color: '#8a63d2' },
  editor:      { id: 'analyst',    name: 'Analyst',          role: 'Scores topics: views per day, engagement, small channels breaking out', color: '#5b7fe0' },
  captioner:   { id: 'strategist', name: 'Strategist',       role: 'Turns the trends into office ideas (with Claude)',         color: '#d9548c' },
  boss:        { id: 'lead',       name: 'Head of Research', role: 'Files the report and sends tips to every office',          color: '#3d3a4b' },
};
const RBY = Object.fromEntries(Object.entries(RTEAM).map(([k, r]) => [r.id, k]));
const RROOMS = { scout: 'Shorts Scout', highlighter: 'TikTok · Sources', editor: 'Analyst', captioner: 'Strategist', uploader: 'Archive', meeting: 'Trends', boss: 'Head of Research', lounge: 'Lounge' };
const isRes = (o = office()) => o?.kind === 'research';
const A = k => isRes() && RTEAM[k] ? { ...AGENTS[k], ...RTEAM[k] } : AGENTS[k];
const whoName = id => isRes() ? (RTEAM[RBY[id]]?.name || id) : (AGENTS[id]?.name || id);
const whoColor = id => isRes() ? (RTEAM[RBY[id]]?.color || '#aaa') : (AGENTS[id]?.color || '#aaa');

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
scene.background = new THREE.Color('#9cc9f5');
const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 300);   // overview (isometric)
camera.position.set(25, 24, 27);
const controls = new OrbitControls(camera, canvas);
controls.target.set(-1, 0, 1);
controls.enableDamping = true;
controls.minPolarAngle = 0.45; controls.maxPolarAngle = 1.15;
controls.minAzimuthAngle = -0.2; controls.maxAzimuthAngle = 1.6;
controls.minZoom = 0.6; controls.maxZoom = 3.2;
controls.screenSpacePanning = true;
const pcam = new THREE.PerspectiveCamera(55, 1, 0.1, 300);                  // Boss mode (third person)
let activeCam = camera;

function resize() {
  const w = innerWidth, h = innerHeight, a = w / h, v = 17.5;
  renderer.setSize(w, h, false);
  // centre the office in the space left of the side panel and below the top bar
  const panelW = Math.min(410, w * 0.4), dx = (panelW / 2) / w * 2 * v * a, dy = 32 / h * 2 * v;
  camera.left = -v * a + dx; camera.right = v * a + dx; camera.top = v + dy; camera.bottom = -v + dy;
  camera.updateProjectionMatrix();
  pcam.aspect = a; pcam.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

const hemi = new THREE.HemisphereLight('#fff6ea', '#b9a48c', 1.25);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff1dc', 2.2);
sun.position.set(14, 26, 10);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -27, right: 27, top: 22, bottom: -22, near: 1, far: 100 });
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
const lerpAngle = (a, b, k) => { const d = ((b - a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI; return a + d * k; };

// ---- things the Boss can't walk through (x0, x1, z0, z1)
const solids = [];
const solid = (x0, x1, z0, z1) => solids.push([Math.min(x0, x1), Math.max(x0, x1), Math.min(z0, z1), Math.max(z0, z1)]);
const solidBox = (x, z, w, d) => solid(x - w / 2, x + w / 2, z - d / 2, z + d / 2);
const blocked = (x, z, r = 0.3) => solids.some(([x0, x1, z0, z1]) => x > x0 - r && x < x1 + r && z > z0 - r && z < z1 + r);

// ------------------------------------------------------------------ floor plan
// Building x -16..16, z -10..10. A corridor (z -2..2) runs between two rows of glass rooms.
const CW = 2;
const ROOMS = {
  scout:       { cx: -12, cz: -6, door: -12, title: 'Scout' },
  highlighter: { cx: -4,  cz: -6, door: -4,  title: 'Highlighter · Splitter' },
  editor:      { cx: 4,   cz: -6, door: 4,   title: 'Editor' },
  boss:        { cx: 12,  cz: -6, door: 10,  title: 'Boss' },
  lounge:      { cx: -12, cz: 6,  door: -12, title: 'Lounge' },
  captioner:   { cx: -4,  cz: 6,  door: -4,  title: 'Caption Master' },
  uploader:    { cx: 4,   cz: 6,  door: 4,   title: 'Uploader' },
  meeting:     { cx: 12,  cz: 6,  door: 9.6, title: 'Pipeline' },
};
const ROWS = { top: ['scout', 'highlighter', 'editor', 'boss'], bottom: ['lounge', 'captioner', 'uploader', 'meeting'] };
const roomAt = (x, z) => Math.abs(z) < CW ? 'corridor'
  : ROWS[z < 0 ? 'top' : 'bottom'][x < -8 ? 0 : x < 0 ? 1 : x < 8 ? 2 : 3];
const doorIn = (r, lane = 0) => new THREE.Vector3(ROOMS[r].door + lane * 0.22, 0, ROOMS[r].cz < 0 ? -CW - 0.9 : CW + 0.9);
const doorOut = (r, lane = 0) => new THREE.Vector3(ROOMS[r].door + lane * 0.22, 0, lane * 0.3);

const ground = mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: '#e4e8ee', roughness: 1 }), 0, -0.42, 0);
ground.rotation.x = -Math.PI / 2; ground.castShadow = false;
box(32.4, 0.4, 20.4, '#d9c3a5', 0, -0.2, 0, scene, 0.1);
for (let x = -15.2; x <= 15.3; x += 1.6) box(0.03, 0.01, 20, '#cdb698', x, 0.005, 0, scene, 0.005);   // planks
box(32, 0.03, 3.9, '#c9c1b6', 0, 0.015, 0, scene, 0.01);                                              // corridor runner
const TINT = { lounge: '#eadcc6', boss: '#ddd3ea', meeting: '#d6dde8' };
for (const [k, R] of Object.entries(ROOMS)) {
  const c = TINT[k] || '#' + new THREE.Color(AGENTS[k].color).lerp(new THREE.Color('#ffffff'), 0.7).getHexString();
  box(7.3, 0.04, 7.3, c, R.cx, 0.03, R.cz, scene, 0.02);
}

// outer walls: tall at the back and left, low at the front and right so the camera sees in
box(32.4, 4.6, 0.4, '#f3ece3', 0, 2.3, -10.2); solid(-16.4, 16.4, -10.4, -10);
box(0.4, 4.6, 20.4, '#ebe2d6', -16.2, 2.3, 0); solid(-16.4, -16, -10.4, 10.4);
box(32.4, 0.6, 0.3, '#e2d8cb', 0, 0.3, 10.15); solid(-16.4, 16.4, 10, 10.4);
box(0.3, 0.6, 20.4, '#e2d8cb', 16.15, 0.3, 0); solid(16, 16.4, -10.4, 10.4);
const glassM = new THREE.MeshStandardMaterial({ color: '#cfeefa', emissive: '#bfe6ff', emissiveIntensity: .35, roughness: .1 });
for (const x of [-12, -4, 4]) {
  box(4.2, 2.2, 0.2, '#ffffff', x, 2.4, -9.98, scene, 0.05); box(3.8, 1.8, 0.05, glassM, x, 2.4, -9.86, scene, 0.02);
  box(0.08, 1.8, 0.08, '#ffffff', x, 2.4, -9.82, scene, 0.02);
}
box(0.2, 2.2, 4.2, '#ffffff', -15.98, 2.4, 6, scene, 0.05); box(0.05, 1.8, 3.8, glassM, -15.86, 2.4, 6, scene, 0.02);

// glass partitions with dark frames; every room opens onto the corridor through a door gap
const glassWallM = new THREE.MeshStandardMaterial({ color: '#d9f1fb', transparent: true, opacity: .22, roughness: .05, depthWrite: false });
function glassWall(x0, z0, x1, z1) {
  const L = Math.hypot(x1 - x0, z1 - z0); if (L < 0.05) return;
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, alongX = Math.abs(x1 - x0) > Math.abs(z1 - z0);
  const g = box(alongX ? L : 0.08, 2.2, alongX ? 0.08 : L, glassWallM, cx, 1.1, cz, scene, 0.02); g.castShadow = false;
  box(alongX ? L : 0.12, 0.12, alongX ? 0.12 : L, '#4f5663', cx, 2.22, cz, scene, 0.03);
  box(alongX ? L : 0.12, 0.1, alongX ? 0.12 : L, '#4f5663', cx, 0.05, cz, scene, 0.02);
  for (const [x, z] of [[x0, z0], [x1, z1]]) box(0.14, 2.3, 0.14, '#4f5663', x, 1.15, z, scene, 0.03);
  solid(x0 - 0.1, x1 + 0.1, z0 - 0.1, z1 + 0.1);
}
for (const x of [-8, 0, 8]) { glassWall(x, -10, x, -CW); glassWall(x, CW, x, 10); }
for (const R of Object.values(ROOMS)) {
  const z = R.cz < 0 ? -CW : CW;
  glassWall(R.cx - 4, z, R.door - 0.9, z); glassWall(R.door + 0.9, z, R.cx + 4, z);
}

// room names painted on the corridor floor
function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }
const roomSigns = {};
function drawRoomTitle(k, title) {
  const { ctx, cv, tex } = roomSigns[k];
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = 'rgba(255,255,255,.93)'; roundRect(ctx, 4, 4, cv.width - 8, cv.height - 8, 44); ctx.fill();
  ctx.fillStyle = '#3b3f49'; ctx.font = `800 ${title.length > 14 ? 42 : 50}px Segoe UI`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(title.toUpperCase(), cv.width / 2, cv.height / 2 + 3); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; tex.needsUpdate = true;
}
for (const [k, R] of Object.entries(ROOMS)) {
  const p = canvasPlane(2.6, 0.52, 520, 104); roomSigns[k] = p; drawRoomTitle(k, R.title);
  p.mesh.rotation.x = -Math.PI / 2; p.mesh.position.set(R.door, 0.04, R.cz < 0 ? -1.2 : 1.2); scene.add(p.mesh);
}

// ---- wall boards (live data)
const sign = canvasPlane(6.5, 0.9, 780, 108);
sign.mesh.position.set(-8, 4.0, -9.97); scene.add(sign.mesh);
const bossBoard = canvasPlane(6.2, 2.68, 888, 384);
bossBoard.mesh.position.set(12, 2.95, -9.92); scene.add(bossBoard.mesh);
box(6.4, 2.88, 0.12, '#2d2b38', 12, 2.95, -9.99, scene, 0.04);
const teamBoard = canvasPlane(5.2, 2.52, 840, 408);
teamBoard.mesh.position.set(13.1, 1.75, 2.2); scene.add(teamBoard.mesh);
box(5.4, 2.7, 0.12, '#2d2b38', 13.1, 1.75, 2.12, scene, 0.04);

// ------------------------------------------------------------------ furniture
const SEAT_Y = 0.46, DESK_Y = 0.95;
const lamps = [];
function chair(parent, x, z, rotY, c) {
  const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = rotY; parent.add(g);
  mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.36, 8), '#444', 0, 0.2, 0, g);
  mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.05, 5), '#444', 0, 0.03, 0, g);
  box(0.78, 0.12, 0.72, c, 0, SEAT_Y - 0.06, 0, g, 0.05);
  box(0.78, 0.8, 0.12, c, 0, 0.92, 0.38, g, 0.05);
  return g;
}
function plant(x, z, s = 1) {
  const g = new THREE.Group(); g.position.set(x, 0, z); g.scale.setScalar(s); scene.add(g);
  mesh(new THREE.CylinderGeometry(0.42, 0.32, 0.8, 16), '#d97c5b', 0, 0.4, 0, g);
  for (const [a, b, c, r] of [[0, 1.4, 0, .55], [.3, 1.9, .1, .42], [-.25, 1.75, -.15, .4], [.05, 2.3, -.05, .32]])
    mesh(new THREE.IcosahedronGeometry(r, 0), '#5aa469', a, b, c, g);
  solidBox(x, z, 0.8 * s, 0.8 * s);
}
// a desk with monitor, keyboard, lamp and chair. facing 'n': you sit looking at the back wall; 's': at the front
function desk(key, x, z, facing, o = {}) {
  const root = new THREE.Group(); root.position.set(x, 0, z); root.rotation.y = facing === 'n' ? 0 : Math.PI; scene.add(root);
  const W = o.W || 2.4, D = 1.3, wood = o.dark ? '#6b4b3a' : '#d2a679', legC = o.dark ? '#4a3328' : '#9b7651';
  box(W, 0.1, D, wood, 0, DESK_Y - 0.05, 0, root, 0.04);
  for (const [lx, lz] of [[-W / 2 + .15, -D / 2 + .15], [W / 2 - .15, -D / 2 + .15], [-W / 2 + .15, D / 2 - .15], [W / 2 - .15, D / 2 - .15]])
    box(0.1, DESK_Y - 0.1, 0.1, legC, lx, (DESK_Y - 0.1) / 2, lz, root, 0.03);
  if (o.dark) box(W - 0.3, 0.75, 0.08, '#5a3e30', 0, 0.45, -D / 2 + 0.1, root, 0.03);
  const monX = o.dual ? -0.5 : 0;
  box(0.1, 0.32, 0.1, '#333', monX, DESK_Y + 0.16, -0.42, root, 0.03);
  box(1.5, 0.95, 0.07, '#2b2b33', monX, DESK_Y + 0.75, -0.46, root, 0.04);
  const screen = canvasPlane(1.38, 0.84, 320, 194);
  screen.mesh.position.set(monX, DESK_Y + 0.75, -0.42); root.add(screen.mesh);
  if (o.dual) {
    const m2 = new THREE.Group(); m2.position.set(0.85, 0, -0.3); m2.rotation.y = -0.35; root.add(m2);
    box(0.1, 0.32, 0.1, '#333', 0, DESK_Y + 0.16, -0.1, m2, 0.03); box(1.2, 0.8, 0.07, '#2b2b33', 0, DESK_Y + 0.7, -0.15, m2, 0.04);
    const s2 = canvasPlane(1.08, 0.66, 160, 98); s2.mesh.position.set(0, DESK_Y + 0.7, -0.11); m2.add(s2.mesh);
    const c = s2.ctx; c.fillStyle = '#1b1b22'; c.fillRect(0, 0, 160, 98);
    for (let i = 0; i < 9; i++) { c.fillStyle = ['#5b7fe0', '#f0643f', '#3fae8c'][i % 3]; c.fillRect(8 + i * 16, 60, 12, 26); }
    c.fillStyle = '#fff'; c.fillRect(60, 8, 30, 46); s2.tex.needsUpdate = true;
  }
  box(0.9, 0.04, 0.3, '#f2f2f2', 0, DESK_Y + 0.02, 0.28, root, 0.02);
  box(0.14, 0.04, 0.2, '#f2f2f2', 0.65, DESK_Y + 0.02, 0.3, root, 0.03);
  // desk lamp: glows and lights the desk after dark
  const lx = -W / 2 + 0.3;
  mesh(new THREE.CylinderGeometry(0.15, 0.17, 0.04, 14), '#333', lx, DESK_Y + 0.02, -0.4, root);
  mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.6, 8), '#333', lx, DESK_Y + 0.32, -0.4, root);
  mesh(new THREE.ConeGeometry(0.2, 0.22, 16, 1, true), M('#3b3f49', { side: THREE.DoubleSide }), lx, DESK_Y + 0.68, -0.4, root);
  const bulbM = new THREE.MeshStandardMaterial({ color: '#fff3d6', emissive: '#ffd58a', emissiveIntensity: 0.1 });
  mesh(new THREE.SphereGeometry(0.08, 12, 8), bulbM, lx, DESK_Y + 0.6, -0.4, root);
  const light = new THREE.PointLight('#ffd9a0', 0, 7, 1.6); light.position.set(lx, DESK_Y + 0.55, -0.2); root.add(light);
  lamps.push({ bulbM, light });
  chair(root, 0, 1.0, 0, o.dark ? '#3b2d4a' : '#4b4b57');
  solidBox(x, z, W, D);
  const sgn = facing === 'n' ? 1 : -1;
  return { root, screen, center: new THREE.Vector3(x, 0, z), sit: new THREE.Vector3(x, 0, z + sgn * 1.0),
           stand: new THREE.Vector3(x, 0, z + sgn * 1.8), sitYaw: facing === 'n' ? 0 : Math.PI };
}

// lounge: two sofas, a coffee table, bookshelf and water cooler
box(1.1, 0.45, 3.8, '#7a8fc9', -15.05, 0.23, 5.7, scene, 0.2); box(0.38, 1.0, 3.8, '#6c80bb', -15.65, 0.6, 5.7, scene, 0.16);
for (const z of [3.6, 7.8]) box(1.4, 0.7, 0.35, '#6c80bb', -15.2, 0.35, z, scene, 0.14);
solid(-16, -14.45, 3.4, 8);
box(3.0, 0.45, 1.1, '#7a8fc9', -11.8, 0.23, 9.15, scene, 0.2); box(3.0, 1.0, 0.38, '#6c80bb', -11.8, 0.6, 9.75, scene, 0.16);
solid(-13.3, -10.3, 8.6, 10);
box(1.2, 0.1, 1.0, '#c99a6b', -13.2, 0.5, 6.2, scene, 0.05); box(0.9, 0.45, 0.7, '#a87d55', -13.2, 0.23, 6.2, scene, 0.05);
mesh(new THREE.CylinderGeometry(0.12, 0.1, 0.22, 14), '#ffffff', -12.95, 0.66, 6.1);
solidBox(-13.2, 6.2, 1.2, 1.0);
box(2.2, 2.6, 0.5, '#a87d55', -9.5, 1.3, 2.5, scene, 0.05); solidBox(-9.5, 2.5, 2.2, 0.5);
for (let r = 0; r < 3; r++) for (let i = 0; i < 5; i++)
  box(0.3, 0.5 + (i % 3) * .08, 0.36, ['#e86f5a', '#5b7fe0', '#f2c14e', '#3fae8c', '#d9548c', '#7a6a5a'][(i + r) % 6], -10.35 + i * 0.4, 0.6 + r * 0.8, 2.78, scene, 0.03);
box(0.7, 1.5, 0.7, '#e9eef2', -8.7, 0.75, 9.3, scene, 0.12); solidBox(-8.7, 9.3, 0.7, 0.7);
mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.8, 16), new THREE.MeshStandardMaterial({ color: '#8fd3f4', transparent: true, opacity: .7 }), -8.7, 1.9, 9.3);
for (const [x, z, c] of [[-10, 5.2, '#f2c14e'], [-9.4, 6.6, '#d9548c']]) { const b = mesh(new THREE.SphereGeometry(0.5, 18, 12), c, x, 0.32, z); b.scale.set(1, 0.65, 1); solidBox(x, z, 0.9, 0.9); }
const LOUNGE = [[-14.75, 4.5, -Math.PI / 2], [-14.75, 5.7, -Math.PI / 2], [-14.75, 6.9, -Math.PI / 2], [-12.5, 8.85, 0], [-11.1, 8.85, 0], [-10, 5.2, -2.356], [-9.4, 6.6, -2.356],
  [-13.2, 4.9, Math.PI], [-12.2, 7.3, Math.PI / 2], [-11.6, 4.6, -2.356]];   // the last three stand around the coffee table

// pipeline room: meeting table under the live board
box(3.8, 0.1, 1.8, '#a87d55', 12.6, 0.85, 6.9, scene, 0.05);
for (const [x, z] of [[10.9, 6.2], [14.3, 6.2], [10.9, 7.6], [14.3, 7.6]]) box(0.1, 0.8, 0.1, '#7a5a3e', x, 0.4, z, scene, 0.03);
solidBox(12.6, 6.9, 3.8, 1.8);
for (const x of [11.4, 12.6, 13.8]) { chair(scene, x, 5.6, 0, '#566070'); chair(scene, x, 8.2, Math.PI, '#566070'); }
// boss office extras: sofa, filing cabinet
box(1.1, 0.45, 2.6, '#8a6f9e', 15.2, 0.23, -4.2, scene, 0.2); box(0.38, 1.0, 2.6, '#7a6190', 15.75, 0.6, -4.2, scene, 0.15); solid(14.6, 16, -5.5, -2.9);
box(0.9, 1.4, 0.7, '#6d6f7a', 9.0, 0.7, -9.4, scene, 0.05); solidBox(9.0, -9.4, 0.9, 0.7);
// plants and the coffee corner
for (const [x, z, s] of [[-15.2, -9.2, 1.1], [-0.7, -9.2, 1], [7.3, -9.2, 1], [-7.3, 9.2, 1], [0.7, 9.2, 1], [15.2, 9.2, 1.1], [-15.3, -1.3, 0.8], [-7.3, -2.8, 0.7]]) plant(x, z, s);
box(1.6, 1.0, 0.7, '#a87d55', 15.4, 0.5, 1.4, scene, 0.05); box(0.6, 0.7, 0.5, '#3b3b3b', 15.4, 1.35, 1.4, scene, 0.08); solidBox(15.4, 1.4, 1.6, 0.7);
mesh(new THREE.CylinderGeometry(0.12, 0.1, 0.24, 14), '#f0643f', 15.0, 1.12, 1.3);

// ------------------------------------------------------------------ characters
function character(a) {
  const g = new THREE.Group(), body = new THREE.Group(); g.add(body);
  const suit = a.acc === 'tie', shirt = suit ? '#2d2b38' : a.color, pants = suit ? '#2d2b38' : '#46505e';
  const shirts = [mesh(new THREE.CapsuleGeometry(0.34, 0.42, 6, 14), shirt, 0, 1.3, 0, body)];
  const legs = [];
  for (const s of [-1, 1]) {
    const hip = new THREE.Group(); hip.position.set(s * 0.16, 0.9, 0); body.add(hip);
    box(0.25, 0.48, 0.27, pants, 0, -0.22, 0, hip, 0.08);
    const knee = new THREE.Group(); knee.position.set(0, -0.45, 0); hip.add(knee);
    box(0.22, 0.4, 0.24, pants, 0, -0.2, 0, knee, 0.08);
    box(0.24, 0.1, 0.34, '#24272d', 0, -0.4, -0.05, knee, 0.04);
    legs.push({ hip, knee });
  }
  const head = new THREE.Group(); head.position.set(0, 2.15, 0); body.add(head);
  mesh(new THREE.SphereGeometry(0.36, 24, 18), a.skin, 0, 0, 0, head);
  const hair = mesh(new THREE.SphereGeometry(0.38, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2.1), a.hair, 0, 0.03, 0.03, head);
  hair.scale.set(1, 0.9, 1);
  for (const s of [-1, 1]) {
    mesh(new THREE.SphereGeometry(0.05, 10, 8), '#1d1d1d', s * 0.13, 0.02, -0.33, head);
    mesh(new THREE.SphereGeometry(0.06, 10, 8), '#f4a3a3', s * 0.22, -0.09, -0.27, head);
  }
  const arms = [];
  for (const s of [-1, 1]) {
    const pivot = new THREE.Group(); pivot.position.set(s * 0.43, 1.68, 0); body.add(pivot);
    shirts.push(mesh(new THREE.CapsuleGeometry(0.1, 0.42, 4, 8), shirt, 0, -0.3, 0, pivot));
    mesh(new THREE.SphereGeometry(0.1, 10, 8), a.skin, 0, -0.6, 0, pivot);
    arms.push(pivot);
  }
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
  } else if (suit) {
    box(0.12, 0.42, 0.04, '#e03a3a', 0, 1.45, -0.34, body, 0.02);
    box(0.42, 0.08, 0.06, '#ffffff', 0, 1.74, -0.28, body, 0.02);
  }
  g.traverse(m => { if (m.isMesh) m.userData.agent = a.key; });
  return { g, body, head, arms, legs, shirts };
}

// sit / stand / walk, plus what the arms do: type, wave or rest
function pose(ch, mode, t, ph, arms) {
  const [L, R] = ch.legs, [la, ra] = ch.arms;
  if (mode === 'walk') {
    const s = Math.sin(t * 9 + ph);
    ch.body.position.y = Math.abs(Math.cos(t * 9 + ph)) * 0.05;
    L.hip.rotation.x = s * 0.6; R.hip.rotation.x = -s * 0.6;
    L.knee.rotation.x = -Math.max(0, -s) * 0.8; R.knee.rotation.x = -Math.max(0, s) * 0.8;
    la.rotation.x = -s * 0.5; ra.rotation.x = s * 0.5; la.rotation.z = ra.rotation.z = 0;
    ch.head.rotation.x = 0;
    return;
  }
  const sit = mode === 'sit';
  ch.body.position.y = sit ? SEAT_Y + 0.04 - 0.9 : Math.sin(t * 2 + ph) * 0.01;
  L.hip.rotation.x = R.hip.rotation.x = sit ? Math.PI / 2 : 0;
  L.knee.rotation.x = R.knee.rotation.x = sit ? -Math.PI / 2 : 0;
  if (arms === 'type') {
    la.rotation.x = 1.15 + Math.sin(t * 18 + ph) * 0.12; ra.rotation.x = 1.15 + Math.sin(t * 18 + ph + 2) * 0.12;
    la.rotation.z = ra.rotation.z = 0; ch.head.rotation.x = 0.12 + Math.sin(t * 2 + ph) * 0.03;
  } else if (arms === 'wave') {
    ra.rotation.x = 0.2; ra.rotation.z = 2.6 + Math.sin(t * 7) * 0.35; la.rotation.x = 0.1; la.rotation.z = 0;
    ch.head.rotation.x = 0;
  } else {
    la.rotation.x = ra.rotation.x = (sit ? 0.5 : 0.06) + Math.sin(t * 1.5 + ph) * 0.04;
    la.rotation.z = ra.rotation.z = 0; ch.head.rotation.x = Math.sin(t * 0.8 + ph) * 0.05;
  }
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

// ------------------------------------------------------------------ the team in their rooms
// Two desks in every work room. Each agent takes a desk in its own room (AGENTS[k].room, else the
// room with its name); a new agent with no room gets the first free desk anywhere. Desks nobody
// uses stand ready with a "Free desk" screen, so adding a bot to AGENTS is all it takes.
const DESK_SLOTS = [
  ['scout', 'n', -13.6, -7.3], ['scout', 'n', -10.4, -7.3],
  ['highlighter', 'n', -5.6, -7.3], ['highlighter', 'n', -2.4, -7.3],
  ['editor', 'n', 2.4, -7.3], ['editor', 'n', 5.6, -7.3],
  ['captioner', 's', -5.6, 7.3], ['captioner', 's', -2.4, 7.3],
  ['uploader', 's', 2.4, 7.3], ['uploader', 's', 5.6, 7.3],
];
const DESK_OPTS = { editor: { dual: true } };
const DESKS = { boss: ['n', 12, -7.6, { W: 3.0, dark: true }] };
{
  const free = DESK_SLOTS.slice();
  const take = i => { const [room, f, x, z] = free.splice(i, 1)[0]; return { room, d: [f, x, z] }; };
  const keys = Object.keys(AGENTS).filter(k => k !== 'boss');
  for (const pass of [0, 1]) for (const k of keys) {        // pass 0: own room; pass 1: anywhere left
    if (DESKS[k]) continue;
    const want = AGENTS[k].room || (ROOMS[k] ? k : null);
    const i = pass === 0 ? free.findIndex(sl => sl[0] === want) : 0;
    if (i < 0 || !free.length) continue;
    const t = take(i); AGENTS[k].room = t.room; DESKS[k] = [...t.d, DESK_OPTS[k]];
  }
  window.__freeDesks = free;
}
const stations = {};
const clickables = [];
let seatNo = 0;
for (const [key, a] of Object.entries(AGENTS)) {
  a.key = key;
  const [facing, x, z, o] = DESKS[key];
  const d = desk(key, x, z, facing, o), R = d.root;
  // role props on the desk
  if (key === 'scout') { mesh(new THREE.SphereGeometry(0.26, 18, 14), '#5aa9e6', 0.8, DESK_Y + 0.38, -0.25, R); box(0.06, 0.16, 0.06, '#a87d55', 0.8, DESK_Y + 0.08, -0.25, R, 0.02); }
  if (key === 'highlighter') for (let i = 0; i < 3; i++) box(0.12, 0.3, 0.12, ['#f2c14e', '#ff7aa2', '#7ee0a0'][i], 0.7 + i * .17, DESK_Y + 0.15, -0.3, R, 0.05);
  if (key === 'captioner') for (let i = 0; i < 4; i++) { const n = box(0.32, 0.02, 0.32, ['#ffe066', '#ffadad', '#a0e7e5', '#caffbf'][i], 0.65 + (i % 2) * 0.36, DESK_Y + 0.01 + i * 0.01, -0.3 + Math.floor(i / 2) * 0.36, R, 0.01); n.rotation.y = i * .2; }
  if (key === 'splitter') for (let i = 0; i < 3; i++) { const r = mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.05, 18), '#2b2b33', 0.8, DESK_Y + 0.03 + i * 0.06, -0.25, R); mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.06, 10), '#c9b8f0', 0, 0, 0, r); }
  if (key === 'uploader') box(0.28, 0.04, 0.5, '#222', 0.8, DESK_Y + 0.02, -0.1, R, 0.04);
  if (key === 'boss') { mesh(new THREE.CylinderGeometry(0.14, 0.18, 0.4, 14), '#f2c14e', 1.1, DESK_Y + 0.2, -0.35, R); mesh(new THREE.SphereGeometry(0.2, 14, 10), '#f2c14e', 1.1, DESK_Y + 0.52, -0.35, R); }
  R.traverse(m => { if (m.isMesh) { m.userData.agent = key; clickables.push(m); } });
  const ch = character(a); scene.add(ch.g);
  ch.g.traverse(m => { if (m.isMesh) clickables.push(m); });
  const label = document.createElement('div');
  label.className = 'agent-label';
  label.innerHTML = `<div class="bubble idle"></div><div class="name" style="background:${a.color}"><span class="nm">${a.name}</span><span class="count" hidden></span><span class="errn" hidden></span></div>`;
  label.addEventListener('click', () => openAgent(key));
  $('#labels').append(label);
  stations[key] = { a, key, ...d, ch, label, busy: false, asking: false, sig: '', phase: Math.random() * 6,
                    lane: key === 'boss' ? 0 : seatNo - 2, seat: key === 'boss' ? null : LOUNGE[seatNo % LOUNGE.length],
                    pos: ch.g.position, yaw: 0, path: [], mode: 'stand', at: null, want: null, end: null, idleSince: -99 };
  if (key !== 'boss') seatNo++;
}
// spare desks, ready for new agents
for (const [room, f, x, z] of window.__freeDesks) {
  const d = desk(null, x, z, f);
  drawScreen({ screen: d.screen, a: { name: 'Free desk' } }, ['Ready for a new agent'], '#6b7280');
}
// the trash can by the Uploader: posted videos go here, then get deleted to free space
const BIN = { g: new THREE.Group(), balls: [], pos: new THREE.Vector3(4.0, 0, 9.35), n: -1 };
{
  const g = BIN.g; g.position.copy(BIN.pos); scene.add(g);
  const can = mesh(new THREE.CylinderGeometry(0.42, 0.34, 0.95, 22, 1, true), '#9aa8b8', 0, 0.475, 0, g);
  can.material = M('#9aa8b8', { side: THREE.DoubleSide, metalness: .3, roughness: .5 });
  mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.03, 22), '#55606c', 0, 0.02, 0, g);
  mesh(new THREE.TorusGeometry(0.42, 0.03, 8, 26), '#8d9aa8', 0, 0.95, 0, g).rotation.x = Math.PI / 2;
  for (let i = 0; i < 8; i++) {
    const b = mesh(new THREE.IcosahedronGeometry(0.13, 0), i % 3 ? '#f4efe6' : '#dfe8f2', Math.cos(i * 2.4) * 0.17 * (i % 4 ? 1 : 0.3), 0.2 + Math.floor(i / 3) * 0.2, Math.sin(i * 2.4) * 0.17 * (i % 4 ? 1 : 0.3), g);
    b.rotation.set(i, i * 2, i * 3); b.visible = false; BIN.balls.push(b);
  }
  g.traverse(m => { if (m.isMesh) { m.userData.trash = true; clickables.push(m); } });
  solidBox(4.0, 9.35, 0.9, 0.9);
  BIN.label = document.createElement('div'); BIN.label.className = 'agent-label bin-label';
  BIN.label.innerHTML = '<div class="name" style="background:#6f7d8c"><span class="nm">Trash</span><span class="count" hidden></span></div>';
  BIN.label.addEventListener('click', () => openTrash());
  $('#labels').append(BIN.label);
}
function updateBin() {
  const res = isRes(), t = S?.trash?.[cur] || { count: 0 };
  BIN.g.visible = !res; BIN.label.style.display = res ? 'none' : '';
  const n = Math.min(t.count, 8);
  if (n !== BIN.n) { BIN.n = n; BIN.balls.forEach((b, i) => b.visible = i < n); }
  const c = BIN.label.querySelector('.count'); c.hidden = !t.count; c.textContent = t.count;
  BIN.label.title = t.count ? `${t.count} video(s), ${t.size}` : 'Empty';
}

// the uploader's parcel stack
for (let i = 0; i < 3; i++) box(0.8, 0.5, 0.6, i === 1 ? '#bba58c' : '#c8b6a0', 6.9, 0.25 + i * 0.5, 9.2, scene, 0.03);
solidBox(6.9, 9.2, 0.8, 0.6);

// ---- where each agent wants to be, and how to get there
function wantOf(st) {
  if (st.key === 'boss' || (st.busy && !st.asking)) return 'desk';
  if (st.asking) return 'stand';
  return performance.now() / 1000 - st.idleSince > 6 ? 'lounge' : (st.want || 'lounge');
}
function spot(st, w) {
  const room = st.a.room || st.key;
  if (w === 'desk') return { room, pts: [st.stand, st.sit], yaw: st.sitYaw, mode: 'sit' };
  if (w === 'stand') return { room, pts: [st.stand], yaw: IDLE_YAW, mode: 'stand' };
  const [x, z, yaw] = st.seat; return { room: 'lounge', pts: [new THREE.Vector3(x, 0, z)], yaw, mode: 'sit' };
}
function route(st, w) {
  const sp = spot(st, w), r = roomAt(st.pos.x, st.pos.z), pts = [];
  if (st.at === 'desk') pts.push(st.stand.clone());                 // get up from the chair first
  if (r !== sp.room) {
    if (r !== 'corridor') pts.push(doorIn(r, st.lane), doorOut(r, st.lane));
    pts.push(doorOut(sp.room, st.lane), doorIn(sp.room, st.lane));
  }
  return { pts: pts.concat(sp.pts.map(p => p.clone())), end: sp };
}
function think(st, dt) {
  const w = wantOf(st);
  if (!st.at && !st.path.length && !st.end) {                       // first frame: just be there
    const sp = spot(st, w); st.pos.copy(sp.pts.at(-1)); st.yaw = sp.yaw; st.mode = sp.mode;
    st.at = st.want = w; st.end = sp;
  } else if (w !== st.want) {
    st.want = w; const r = route(st, w); st.path = r.pts; st.end = r.end; st.mode = 'walk'; st.at = null;
  }
  let targetYaw = st.end.yaw;
  if (st.path.length) {
    const p = st.path[0], dx = p.x - st.pos.x, dz = p.z - st.pos.z, dist = Math.hypot(dx, dz), step = 3 * dt;
    if (dist > 0.001) targetYaw = Math.atan2(-dx, -dz);
    if (dist <= step) {
      st.pos.x = p.x; st.pos.z = p.z; st.path.shift();
      if (!st.path.length) { st.mode = st.end.mode; st.at = st.want; }
    } else { st.pos.x += dx / dist * step; st.pos.z += dz / dist * step; }
  }
  st.yaw = lerpAngle(st.yaw, targetYaw, Math.min(1, dt * 8));
  st.ch.g.rotation.y = st.yaw;
}

// ---- click an agent or their desk to open them
const ray = new THREE.Raycaster(); const mouse = new THREE.Vector2(); let downAt = null;
canvas.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY]; if (B.on) B.drag = [e.clientX, e.clientY]; });
addEventListener('pointerup', () => { B.drag = null; });
canvas.addEventListener('pointerup', e => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  mouse.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(mouse, activeCam);
  const hit = ray.intersectObjects(clickables, false).find(h => h.object.visible && (h.object.userData.trash ? BIN.g.visible : h.object.userData.agent && !stations[h.object.userData.agent]?.hidden));
  if (hit) hit.object.userData.trash ? openTrash() : openAgent(hit.object.userData.agent);
});
canvas.addEventListener('pointermove', e => {
  if (B.on && B.drag) {
    B.camYaw -= (e.clientX - B.drag[0]) * 0.006;
    B.pitch = Math.min(1.25, Math.max(0.1, B.pitch + (e.clientY - B.drag[1]) * 0.004));
    B.drag = [e.clientX, e.clientY]; return;
  }
  mouse.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(mouse, activeCam);
  canvas.style.cursor = ray.intersectObjects(clickables, false).length ? 'pointer' : B.on ? 'grab' : 'default';
});
canvas.addEventListener('wheel', e => { if (B.on) B.dist = Math.min(12, Math.max(2.5, B.dist + e.deltaY * 0.01)); }, { passive: true });

// ---- flying folders when work passes between agents
const flights = [];
function fly(from, to, color) {
  if (!stations[from] || !stations[to] || from === to) return;
  const m = box(0.6, 0.1, 0.44, color || '#f2c14e', 0, 0, 0, scene, 0.03);
  const p0 = stations[from].pos.clone().add(new THREE.Vector3(0, 1.4, 0));
  const p1 = stations[to].pos.clone().add(new THREE.Vector3(0, 1.4, 0));
  flights.push({ m, p0, p1, t: 0, dur: 1.4 + p0.distanceTo(p1) * 0.04 });
}

// ------------------------------------------------------------------ Boss mode: walk the office yourself
const B = { on: false, ch: null, label: null, pos: new THREE.Vector3(), yaw: 0, camYaw: 0.35, pitch: 0.7, dist: 6, keys: new Set(), near: null, drag: null };
function enterBoss() {
  if (B.on) return;
  if (!B.ch) {
    B.ch = character({ key: 'you', color: '#2d2b38', skin: '#eac09c', hair: '#2b2b2b', acc: 'tie' }); scene.add(B.ch.g);
    B.label = document.createElement('div'); B.label.className = 'agent-label';
    B.label.innerHTML = '<div class="name you">Boss · you</div>'; $('#labels').append(B.label);
  }
  B.on = true; B.ch.g.visible = true; B.label.hidden = false;
  B.pos.copy(stations.boss.stand); B.yaw = Math.PI; B.camYaw = 0.35; B.pitch = 0.7; B.dist = 6;
  stations.boss.ch.g.visible = false; stations.boss.label.hidden = true;
  activeCam = pcam; controls.enabled = false;
  document.body.classList.add('bossmode'); lastPanel = ''; renderPanel(true);
}
function exitBoss() {
  if (!B.on) return;
  B.on = false; B.ch.g.visible = false; B.label.hidden = true; B.keys.clear();
  stations.boss.ch.g.visible = true; stations.boss.label.hidden = false;
  activeCam = camera; controls.enabled = true; $('#prompt').hidden = true;
  document.body.classList.remove('bossmode'); lastPanel = ''; renderPanel(true);
}
function bossStep(dt, t) {
  const k = B.keys, fx = -Math.sin(B.camYaw), fz = -Math.cos(B.camYaw);
  let mx = 0, mz = 0;
  if (k.has('w') || k.has('arrowup')) { mx += fx; mz += fz; }
  if (k.has('s') || k.has('arrowdown')) { mx -= fx; mz -= fz; }
  if (k.has('d') || k.has('arrowright')) { mx += -fz; mz += fx; }
  if (k.has('a') || k.has('arrowleft')) { mx -= -fz; mz -= fx; }
  const len = Math.hypot(mx, mz), run = k.has('shift');
  if (len > 0) {
    const sp = (run ? 6 : 3.2) * dt; mx = mx / len * sp; mz = mz / len * sp;
    if (!blocked(B.pos.x + mx, B.pos.z)) B.pos.x += mx;
    if (!blocked(B.pos.x, B.pos.z + mz)) B.pos.z += mz;
    B.yaw = lerpAngle(B.yaw, Math.atan2(-mx, -mz), Math.min(1, dt * 12));
  }
  B.ch.g.position.copy(B.pos); B.ch.g.rotation.y = B.yaw;
  pose(B.ch, len > 0 ? 'walk' : 'stand', run ? t * 1.5 : t, 0, 'idle');
  const flat = Math.cos(B.pitch) * B.dist;
  pcam.position.set(B.pos.x + Math.sin(B.camYaw) * flat, 1.5 + Math.sin(B.pitch) * B.dist, B.pos.z + Math.cos(B.camYaw) * flat);
  pcam.lookAt(B.pos.x, 1.5, B.pos.z);
  pcam.updateMatrixWorld();
  // whose monitor is in reach?
  let best = null, bd = 2.4;
  for (const st of Object.values(stations)) {
    if (st.hidden) continue;
    for (const p of st.key === 'boss' ? [st.center] : [st.center, st.pos]) {
      const d = Math.hypot(p.x - B.pos.x, p.z - B.pos.z); if (d < bd) { bd = d; best = st.key; }
    }
  }
  if (best !== B.near) {
    B.near = best; const pr = $('#prompt');
    pr.hidden = !best;
    if (best) pr.innerHTML = `<kbd>E</kbd> Open ${esc(A(best).name)}'s monitor`;
  }
  placeLabel(B.label, B.pos, 2.8);
}
addEventListener('keydown', e => {
  if (e.target.closest?.('input,textarea,select') || !$('#modal').hidden) return;
  const k = e.key.toLowerCase();
  if (k === 'escape') { if (termAgent) closeTerminal(); else exitBoss(); return; }
  if (k === 'b' && !e.repeat) { B.on ? exitBoss() : enterBoss(); return; }
  if (!B.on) return;
  if (k === 'e' && B.near) { openTerminal(B.near); return; }
  if (['w', 'a', 's', 'd', 'shift', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) { B.keys.add(k); e.preventDefault(); }
});
addEventListener('keyup', e => { B.keys.delete(e.key.toLowerCase()); if (e.key === 'Shift') B.keys.delete('shift'); });
addEventListener('blur', () => B.keys.clear());

// ------------------------------------------------------------------ day and night
let skyMode = 'auto';
try { skyMode = localStorage.getItem('sky') || 'auto'; } catch (_) { }
const C = (c) => new THREE.Color(c);
const SKY = { night: C('#0c1426'), dusk: C('#f2a16e'), day: C('#9cc9f5') };
function skyHour() {
  if (skyMode === 'day') return 13;
  if (skyMode === 'night') return 22;
  const d = new Date(); return d.getHours() + d.getMinutes() / 60;
}
function applySky() {
  // sun up 6:00-18:00 by the PC clock; day = 0 (night) .. 1 (full day)
  const h = skyHour(), elev = Math.sin((h - 6) / 12 * Math.PI);
  const day = THREE.MathUtils.clamp(elev * 2 + 0.25, 0, 1);
  const dusk = THREE.MathUtils.clamp(1 - Math.abs(elev) * 3.5, 0, 1) * (elev > -0.3 ? 1 : 0);
  scene.background.copy(SKY.night).lerp(SKY.day, day).lerp(SKY.dusk, dusk * 0.55);
  ground.material.color.copy(C('#27303f')).lerp(C('#e4e8ee'), day);
  const az = THREE.MathUtils.clamp((h - 6) / 12, 0, 1) * Math.PI;
  sun.position.set(Math.cos(az) * 26, 6 + 22 * Math.max(0.25, elev), 12);
  sun.intensity = 2.3 * day;
  sun.color.copy(C('#fff1dc')).lerp(C('#ffb27a'), dusk);
  hemi.intensity = 0.75 + 0.55 * day;
  hemi.color.copy(C('#7d8fc0')).lerp(C('#fff6ea'), day);
  glassM.emissive.copy(C('#1a2540')).lerp(C('#bfe6ff'), day);
  for (const l of lamps) { l.light.intensity = 6 * (1 - day); l.bulbM.emissiveIntensity = 0.1 + 2.4 * (1 - day); }
  renderer.toneMappingExposure = 0.95 + 0.15 * day;
}
function skyText() {
  if (skyMode === 'day') return 'Always daytime';
  if (skyMode === 'night') return 'Always night, desk lamps on';
  const d = new Date();
  return `Follows your PC clock · now ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}
function setSky(m) { skyMode = m; try { localStorage.setItem('sky', m); } catch (_) { } applySky(); lastPanel = ''; renderPanel(true); }
applySky(); setInterval(applySky, 30000);

// ------------------------------------------------------------------ wall boards
function drawSign(o) {
  const { ctx, cv, tex } = sign;
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = o?.color || '#3d3a4b'; roundRect(ctx, 0, 0, cv.width, cv.height, 30); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = '800 54px Segoe UI'; ctx.textAlign = 'center';
  ctx.fillText((o ? o.name : 'Clip Office') + (isRes(o) ? ' · Research' : ' HQ'), cv.width / 2, 72); ctx.textAlign = 'left';
  tex.needsUpdate = true;
}
function drawTrendBoard() {
  const { ctx, cv, tex } = teamBoard, rep = repOf();
  ctx.fillStyle = '#fbf7f0'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#2b2622'; ctx.font = '800 38px Segoe UI'; ctx.fillText('Trending this week', 30, 56);
  const ts = (rep?.topics || []).slice(0, 7);
  if (!ts.length) { ctx.font = '24px Segoe UI'; ctx.fillStyle = '#7a7068'; ctx.fillText('Waiting for the first report…', 30, 200); tex.needsUpdate = true; return; }
  ts.forEach((t, i) => {
    const y = 84 + i * 45, w = (cv.width - 380) * t.score / 100;
    ctx.fillStyle = '#2b2622'; ctx.font = '600 25px Segoe UI'; ctx.fillText(t.name.slice(0, 17), 30, y + 28);
    ctx.fillStyle = ['#e5483b', '#f28b70', '#f2c14e', '#3fae8c', '#5b7fe0', '#8a63d2', '#d9548c'][i]; roundRect(ctx, 270, y + 8, Math.max(8, w), 28, 8); ctx.fill();
    ctx.fillStyle = '#2b2622'; ctx.font = '700 22px Segoe UI';
    ctx.fillText(t.score + (t.delta ? (t.delta > 0 ? ' ▲' : ' ▼') + Math.abs(t.delta) : ''), 282 + w, y + 30);
  });
  tex.needsUpdate = true;
}
function drawIdeasBoard() {
  const { ctx, cv, tex } = bossBoard, rep = repOf();
  ctx.fillStyle = '#23212c'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#fff'; ctx.font = '800 34px Segoe UI'; ctx.fillText('Ideas for new offices', 30, 52);
  const ideas = (rep?.ideas || []).slice(0, 5);
  if (!ideas.length) { ctx.fillStyle = '#9a9aa8'; ctx.font = '24px Segoe UI'; ctx.fillText('The team is working on the first report.', 30, 200); tex.needsUpdate = true; return; }
  ideas.forEach((i, n) => {
    const y = 80 + n * 58;
    ctx.fillStyle = n ? '#3a3748' : '#f2c14e'; roundRect(ctx, 30, y, 70, 44, 12); ctx.fill();
    ctx.fillStyle = n ? '#fff' : '#23212c'; ctx.font = '800 26px Segoe UI'; ctx.textAlign = 'center'; ctx.fillText(i.score, 65, y + 32); ctx.textAlign = 'left';
    ctx.fillStyle = '#fff'; ctx.font = '700 28px Segoe UI'; ctx.fillText(i.name.slice(0, 32), 120, y + 32);
  });
  tex.needsUpdate = true;
}
function drawTeamBoard(o, jobs) {
  if (isRes(o)) return drawTrendBoard();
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
  if (isRes(o)) return drawIdeasBoard();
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

// ------------------------------------------------------------------ team swap (clip office <-> research office)
let teamKind = 'clip';
function applyTeam() {
  const kind = isRes() ? 'research' : 'clip';
  if (kind === teamKind) return;
  teamKind = kind;
  for (const [k, st] of Object.entries(stations)) {
    const a = A(k), hide = kind === 'research' && !RTEAM[k];
    st.hidden = hide; st.ch.g.visible = !hide; st.label.style.display = hide ? 'none' : '';
    st.label.querySelector('.nm').textContent = a.name;
    st.label.querySelector('.name').style.background = a.color;
    if (a.acc !== 'tie') for (const m of st.ch.shirts) m.material = M(a.color);
    st.sig = '';
    if (hide) drawScreen({ screen: st.screen, a: { name: 'Free desk' } }, ['Ready for a new agent'], '#6b7280');
  }
  for (const [k, R] of Object.entries(ROOMS)) drawRoomTitle(k, kind === 'research' ? RROOMS[k] || R.title : R.title);
}

// ---- research reports (loaded when the office's report version changes)
const REPORTS = {};
async function loadReport(o) {
  const v = o.rstate?.version || 0, c = REPORTS[o.id];
  if (c && (c.v === v || c.loading)) return;
  REPORTS[o.id] = { ...(c || {}), loading: true };
  try { const r = await api('/api/research/report', { office: o.id }); REPORTS[o.id] = { v, rep: r.report }; lastPanel = ''; update(); }
  catch (_) { REPORTS[o.id] = { ...(c || {}), loading: false }; }
}
const repOf = () => REPORTS[cur]?.rep;
function nextRun(o) {
  const r = o.research || {};
  if (!r.auto) return 'runs when you ask';
  const today = new Date().toLocaleDateString('en-CA');          // YYYY-MM-DD, like the server
  return `next ${o.rstate?.last_day === today ? 'tomorrow' : 'today'} ${hr(r.run_hour)}`;
}
const RIDLE = { scout: 'Waiting for the next run', highlighter: 'Waiting for the next run', splitter: 'Waiting for the Analyst', editor: 'Waiting for data', captioner: 'Waiting for the Analyst' };
function resInfo(key) {
  const o = office(), r = RTEAM[key], none = { text: '', cls: 'idle', busy: false, progress: null, queued: 0 };
  if (!r) return none;
  const rt = rtOf(r.id), rs = o.rstate || {}, rep = repOf();
  if (rt.busy) return { text: rt.task || 'Working…', cls: '', busy: true, progress: rt.progress || null, queued: 0 };
  if (key === 'boss') {
    const running = rtOf('_run').running;
    const text = running ? 'Research run in progress' : rs.status === 'error' ? 'Last run failed. Open me to see why'
      : rs.last_run ? `Report ${ago(rs.last_run)} · ${nextRun(o)}` : 'No report yet. Run research now?';
    return { ...none, text, cls: !running && rs.status === 'error' ? 'ask' : '' };
  }
  if (rep && !rtOf('_run').running) {
    const t = { scout: rep.shorts?.length && `${rep.shorts.length} hot Shorts logged`, highlighter: rep.tiktok?.ok ? `${rep.tiktok.hashtags.length} TikTok hashtags logged` : 'TikTok page unreadable last run',
                splitter: `${Object.values(rep.sources || {}).flat().length} source creators found`, editor: rep.topics?.[0] && `Hottest: ${rep.topics[0].name} (${rep.topics[0].score})`,
                captioner: rep.ideas?.length && `${rep.ideas.length} office ideas ready` }[key];
    if (t) return { ...none, text: t };
  }
  return { ...none, text: RIDLE[key] };
}

// ------------------------------------------------------------------ per-agent status
function agentInfo(key) {
  if (isRes()) return resInfo(key);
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
    if (key === 'scout' || key === 'highlighter' || key === 'splitter') progress = rt.progress || null;
  } else if (queued) { text = `${queued} in my queue`; cls = ''; }
  else text = { scout: 'Give me a @youtuber', highlighter: 'Waiting for videos', splitter: 'Waiting for episodes', editor: 'Waiting for clips', captioner: 'Waiting for edits' }[key];
  if (failed) text += ` · ${failed} failed`;
  return { text, cls, busy, progress, queued: queued + (busy && key !== 'uploader' && key !== 'boss' ? 1 : 0) };
}

function updateStations() {
  for (const [key, st] of Object.entries(stations)) {
    if (st.hidden) continue;
    const info = agentInfo(key);
    const wasActive = st.busy || st.asking;
    st.busy = isRes() ? info.busy : info.busy && key !== 'boss' || (key === 'boss' && rtOf('boss').busy);
    st.asking = info.cls === 'ask';
    if (wasActive && !st.busy && !st.asking) st.idleSince = performance.now() / 1000;   // lounge in a few seconds
    const failed = isRes() ? +(key === 'boss' && office().rstate?.status === 'error')
      : jobsOf().filter(j => j.stage === AGENT_STAGE[key] && j.status === 'error').length;
    const en = st.label.querySelector('.errn'); en.hidden = !failed; en.textContent = '!' + (failed > 1 ? failed : '');
    const b = st.label.querySelector('.bubble');
    b.textContent = info.text; b.className = 'bubble ' + info.cls;
    const c = st.label.querySelector('.count');
    c.hidden = !info.queued; c.textContent = info.queued;
    const sig = key + info.text + st.busy + Math.round(info.progress || 0);
    if (sig !== st.sig) {
      st.sig = sig;
      const lines = [info.text];
      let extra = null;
      if (key === 'highlighter' || key === 'splitter') {
        const mineSrc = j => j.kind === 'source' && j.curve && (j.mode === 'parts') === (key === 'splitter');
        const j = jobsOf().find(j => mineSrc(j) && j.status !== 'error' && j.id === rtOf(key).job) || jobsOf().filter(mineSrc).at(-1);
        if (j) extra = (ctx, cv) => { ctx.strokeStyle = '#f2c14e'; ctx.lineWidth = 2; ctx.beginPath(); j.curve.forEach((v, i) => { const x = 12 + i * (cv.width - 24) / j.curve.length, y = cv.height - 32 - v * 60; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke(); };
      }
      if (key === 'boss' && !isRes()) { const st2 = office()?.boss?.stats; if (st2?.posts) lines.push(`${st2.posts} posts tracked · best ${fmtN(st2.best?.views)}`); }
      if (isRes()) {
        const rep = repOf();
        if (rep && !st.busy) {
          if (key === 'scout' && rep.shorts?.[0]) lines.push(`Top: ${rep.shorts[0].title}`);
          if (key === 'highlighter') lines.push((rep.tiktok?.hashtags || []).slice(0, 6).map(h => '#' + h.name).join(' '));
          if (key === 'captioner' && rep.ideas?.[0]) lines.push(`#1 idea: ${rep.ideas[0].name}`);
          if (key === 'editor') extra = (ctx, cv) => (rep.topics || []).slice(0, 6).forEach((t, i) => {
            ctx.fillStyle = ['#e5483b', '#f28b70', '#f2c14e', '#3fae8c', '#5b7fe0', '#8a63d2'][i];
            ctx.fillRect(14 + i * 50, cv.height - 18 - t.score * 0.7, 38, t.score * 0.7);
          });
        }
      }
      drawScreen({ screen: st.screen, busy: st.busy, a: A(key) }, lines, A(key).color, info.progress, extra);
    }
  }
}

// ------------------------------------------------------------------ animation loop
const tmp = new THREE.Vector3();
const clock = new THREE.Clock();
function placeLabel(el, pos, h) {
  tmp.set(pos.x, h, pos.z).project(activeCam);
  const off = Math.abs(tmp.z) > 1 || (B.on && tmp.distanceTo(new THREE.Vector3()) > 1.6);
  el.style.visibility = off ? 'hidden' : '';
  el._x = (tmp.x + 1) / 2 * innerWidth; el._y = (1 - tmp.y) / 2 * innerHeight;
  el.style.left = el._x + 'px'; el.style.top = el._y + 'px';
}
// name tags that land on top of each other (e.g. everyone on the lounge sofa) stack upwards
function unstackLabels(els) {
  const done = [];
  for (const el of els.filter(e => e.style.visibility !== 'hidden').sort((a, b) => b._y - a._y)) {
    let y = el._y;
    for (let moved = true; moved;) {
      moved = false;
      for (const o of done) if (Math.abs(o._x - el._x) < 120 && Math.abs(o._fy - y) < 22) { y = o._fy - 22; moved = true; }
    }
    el._fy = y; el.style.top = y + 'px'; done.push(el);
  }
}
function frame() {
  const dt = Math.min(clock.getDelta(), 0.2), t = clock.elapsedTime;   // real time, even on a slow PC
  if (B.on) bossStep(dt, t); else controls.update();
  for (const st of Object.values(stations)) {
    think(st, dt);
    const atDesk = st.mode === 'sit' && st.at === 'desk';
    pose(st.ch, st.mode, t, st.phase, atDesk && st.busy && !st.asking ? 'type' : st.asking && st.mode !== 'walk' ? 'wave' : 'idle');
    st.label.classList.toggle('lounging', st.at === 'lounge' || st.want === 'lounge');
    if (!(B.on && st.key === 'boss')) placeLabel(st.label, st.pos, st.mode === 'sit' ? 2.75 : 3.15);
  }
  placeLabel(BIN.label, BIN.pos, 1.5);
  unstackLabels(Object.values(stations).filter(st => st.label.classList.contains('lounging')).map(st => st.label));
  for (let i = flights.length - 1; i >= 0; i--) {
    const f = flights[i]; f.t += dt / f.dur;
    const k = Math.min(1, f.t), e = k < .5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    f.m.position.lerpVectors(f.p0, f.p1, e); f.m.position.y += Math.sin(k * Math.PI) * 3;
    f.m.rotation.y = k * 6;
    if (k >= 1) { scene.remove(f.m); flights.splice(i, 1); }
  }
  renderer.render(scene, activeCam);
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ agent terminal (Boss mode: E at a desk)
let termAgent = null, termSig = '';
const clockTime = ts => new Date(ts * 1000).toLocaleTimeString([], { hour12: false });
function openTerminal(k) { termAgent = k; termSig = ''; $('#terminal').hidden = false; renderTerminal(); }
function closeTerminal() { termAgent = null; $('#terminal').hidden = true; }
function agentPlace(k) {
  const st = stations[k];
  if (st.mode === 'walk') return st.want === 'lounge' ? 'walking to the lounge' : 'walking to desk';
  if (st.at === 'lounge') return 'in the lounge';
  return st.busy ? 'working' : st.asking ? 'waiting for you' : 'at desk';
}
function renderTerminal() {
  if (!termAgent) return;
  const k = termAgent, a = A(k), rt = rtOf(isRes() ? RTEAM[k]?.id : k), info = agentInfo(k);
  const lines = [];
  if (isRes()) { for (const [ts, who, text] of office()?.rstate?.log || []) if (who === RTEAM[k]?.id) lines.push([ts, text]); }
  else for (const j of jobsOf()) for (const [ts, who, text] of j.log || []) if (who === k) lines.push([ts, text]);
  lines.sort((x, y) => x[0] - y[0]);
  if (k === 'boss' && !isRes()) for (const i of office()?.boss?.insights || []) lines.push([0, `note for ${AGENTS[i.agent]?.name || i.agent}: ${i.text}`]);
  const failed = jobsOf().filter(j => j.stage === AGENT_STAGE[k] && j.status === 'error').length;
  const status = `state: <b>${esc(agentPlace(k))}</b>&nbsp;&nbsp; task: <b>${esc(rt.task || info.text)}</b>&nbsp;&nbsp; queue: <b>${info.queued}</b>&nbsp;&nbsp; failed: <b class="${failed ? 'bad' : ''}">${failed}</b>`;
  const body = lines.slice(-80).map(([ts, t]) => `<div class="ln ${/^Problem/.test(t) ? 'bad' : /Rendered|ready|Found|Sent to|posted|handled/i.test(t) ? 'good' : ''}"><span class="ts">${ts ? clockTime(ts) : '--:--:--'}</span>${esc(t)}</div>`).join('')
    || '<div class="ln dim">No activity in this office yet.</div>';
  const sig = k + status + body;
  if (sig === termSig) return;
  termSig = sig;
  const el = $('#termBody'), atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  $('#termHead').style.background = a.color;
  $('#termTitle').textContent = `${a.name} — terminal`;
  $('#termStatus').innerHTML = status;
  el.innerHTML = body + '<div class="ln cursor">▌</div>';
  if (atEnd || !el.dataset.seen) { el.scrollTop = el.scrollHeight; el.dataset.seen = '1'; }
}
$('#termClose').onclick = closeTerminal;
$('#bossExit').onclick = exitBoss;

// ------------------------------------------------------------------ handoff detection
let prev = null, prevStep = null;
function detectHandoffs() {
  if (isRes()) {
    const step = rtOf('_run').step || null;
    if (prevStep && step && step !== prevStep) fly(RBY[prevStep], RBY[step], whoColor(step));
    prevStep = step; return;
  }
  const now = new Map(jobsOf().map(j => [j.id, j]));
  if (prev) {
    for (const [id, j] of now) {
      const p = prev.get(id);
      if (p && p.stage !== j.stage) fly(STAGE_AGENT[p.stage], STAGE_AGENT[j.stage], AGENTS[STAGE_AGENT[j.stage]].color);
      if (!p && j.kind === 'source') { const to = STAGE_AGENT[j.stage] === 'splitter' ? 'splitter' : 'highlighter'; fly('scout', to, AGENTS[to].color); }
      if (!p && j.kind === 'clip') fly(j.part_of ? 'splitter' : 'highlighter', 'editor', AGENTS.editor.color);
    }
  }
  prev = new Map([...now].map(([id, j]) => [id, { stage: j.stage }]));
}

// ------------------------------------------------------------------ UI: tabs, chips
const setHtml = (el, h) => { if (el._h !== h) { el._h = h; el.innerHTML = h; } };   // keeps clicks from landing on replaced buttons
function renderTabs() {
  setHtml($('#tabs'), S.offices.map(o => {
    const n = S.jobs.filter(j => j.office === o.id && j.stage === 'upload' && j.status === 'waiting').length;
    return `<button class="tab ${o.id === cur ? 'active' : ''}" data-office="${esc(o.id)}"><span class="dot" style="background:${esc(o.color)}"></span>${isRes(o) ? '🔎 ' : ''}${esc(o.name)}${n ? `<span class="badge">${n}</span>` : ''}</button>`;
  }).join(''));
  const o = office();
  const res = isRes(o), srcs = res ? (o.research?.topics || []).slice(0, 14) : o?.sources || [];
  setHtml($('#chips'), srcs.map(s => `<span class="chip" data-src="${esc(s)}">${esc(s.replace(/^https?:\/\/(www\.)?youtube\.com\//, ''))}</span>`).join('') +
    (srcs.length > 1 && !res ? `<span class="chip all" data-all="1">Scout all saved sources</span>` : ''));
  $('.cmd-label').innerHTML = res ? 'Ask the <b>Research team</b> to dig into one topic' : 'Tell <b>Scout</b> where to look';
  $('#cmdInput').placeholder = res ? 'A topic, e.g. golf, kpop, f1, true crime podcasts' : '@youtuber, a channel or video link, or search words';
  $('#command button[type=submit]').textContent = res ? 'Research it' : 'Send Scout';
  $('#folderBtn').hidden = res;
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('[data-office]'); if (b) switchOffice(b.dataset.office); });
$('#chips').addEventListener('click', e => {
  const c = e.target.closest('.chip'); if (!c) return;
  if (c.dataset.all) return act(async () => { await api('/api/scout', { office: cur, sources: office().sources }); toast(`Scout is checking ${office().sources.length} sources.`); refresh(); });
  $('#cmdInput').value = c.dataset.src; $('#cmdInput').focus();
});
function switchOffice(id) {
  cur = id; try { localStorage.setItem('office', id); } catch (_) { }
  prev = null; prevStep = null; view = { kind: 'team' }; lastPanel = '';
  for (const st of Object.values(stations)) Object.assign(st, { at: null, want: null, end: null, path: [], busy: false, asking: false, idleSince: -99 });
  closeTerminal();
  if (!$('#chat').hidden) renderChat();
  update(); renderPanel(true);
}
$('#command').addEventListener('submit', e => {
  e.preventDefault();
  const v = $('#cmdInput').value.trim(); if (!v || !cur) return;
  if (isRes()) return act(async () => { await api('/api/research/run', { office: cur, focus: v }); $('#cmdInput').value = ''; toast(`The Research team is digging into “${v}”.`); refresh(); });
  act(async () => { await api('/api/scout', { office: cur, source: v }); $('#cmdInput').value = ''; toast('Scout is on it.'); refresh(); });
});

// ------------------------------------------------------------------ UI: panel
let lastPanel = '';
function openAgent(key) { view = { kind: 'agent', agent: key }; lastPanel = ''; renderPanel(true); }
function openTeam() { view = { kind: 'team' }; lastPanel = ''; renderPanel(true); }
function openTrash() { if (isRes()) return; view = { kind: 'trash' }; lastPanel = ''; renderPanel(true); }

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
const clipName = j => j.part_of ? `Part ${j.clip_no}/${j.part_of}` : `Clip ${j.clip_no}`;
const isPartsSrc = j => j.stage === 'split' || (j.stage !== 'highlights' && j.mode === 'parts');
function jobCard(j, opts = {}) {
  const thumb = j.video_id ? `<div class="thumb" style="background-image:url('https://i.ytimg.com/vi/${esc(j.video_id)}/mqdefault.jpg')"></div>` : '';
  let title, meta;
  if (j.kind === 'scout') { title = 'Scout: ' + j.source; meta = j.found != null ? `${j.found} video(s) sent to ${j.sent_to === 'splitter' ? 'Splitter' : 'Highlighter'}` : (j.auto ? 'auto-scout' : ''); }
  else if (j.kind === 'source') { title = j.title; meta = `${esc(j.creator || '')} · ${fmtT(j.duration)} · ${esc(j.why || '')}${j.clips != null ? ` · ${j.clips} ${j.mode === 'parts' ? 'part' : 'clip'}(s)` : ''}`; }
  else { title = j.title; meta = `${clipName(j)} · ${fmtT(j.start)}–${fmtT(j.end)} (${Math.round(j.end - j.start)}s)` + (j.reasons?.length ? ' · ' + esc(j.reasons.join(', ')) : ''); }
  const spark = opts.spark && j.curve ? sparkSvg(j) : '';
  const bar = j.status === 'working' && j.progress ? `<div class="bar"><i style="width:${j.progress}%"></i></div>` : '';
  const log = (j.log || []).slice(-8).reverse().map(([ts, a, t]) => `<div><b>${esc(AGENTS[a]?.name || a)}</b>: ${esc(t)}</div>`).join('');
  return `<div class="job" data-id="${esc(j.id)}">
    <div class="row">${thumb}<div style="flex:1;min-width:0"><div class="t">${esc(title)}</div><div class="m">${meta}</div></div>${stageChip(j)}</div>
    ${spark}${bar}
    ${j.error ? `<div class="err">${esc(j.error)}</div>` : ''}
    <div class="acts">${j.status === 'error' ? `<button class="small primary" data-act="retry">Retry</button>` : ''}
      ${j.file ? `<button class="small ghost" data-act="reveal">Show file</button>` : binNote(j)}
      ${opts.extra || ''}
      ${j.status !== 'working' ? `<button class="small ghost danger" data-act="delete">Remove</button>` : ''}</div>
    ${log ? `<details class="log"><summary>Activity</summary>${log}</details>` : ''}
  </div>`;
}
function sparkSvg(j) {
  const n = j.curve.length, pts = j.curve.map((v, i) => `${(i / (n - 1) * 300).toFixed(1)},${(32 - v * 30).toFixed(1)}`).join(' ');
  const clips = jobsOf().filter(c => c.parent === j.id && c.kind === 'clip');
  const dur = j.duration || Math.max(1, ...clips.map(c => c.end));
  // highlights: orange bands; parts: alternating purple blocks covering the whole video
  const rects = clips.map(c => `<rect x="${c.start / dur * 300}" y="0" width="${Math.max(2, (c.end - c.start) / dur * 300 - (c.part_of ? 1 : 0))}" height="34" fill="${c.part_of ? (c.clip_no % 2 ? '#8a63d244' : '#8a63d222') : '#f0643f33'}"/>`).join('');
  return `<svg class="spark" viewBox="0 0 300 34" preserveAspectRatio="none">${rects}<polyline points="${pts}" fill="none" stroke="#e8a028" stroke-width="1.5"/></svg>`;
}

const binNote = j => j.trash ? `<span class="hint">${j.trash.deleted ? 'Video file deleted to free space.' : 'Video file is in the <a href="#" data-act="trash">trash can</a>.'}</span>` : '';
// newest first, but the parts of one video stay together in order: Part 1, Part 2, Part 3
function seriesOrder(list) {
  const rank = new Map();
  list.forEach((j, i) => { const k = j.part_of ? j.parent : j.id; if (!rank.has(k)) rank.set(k, i); });
  const key = j => rank.get(j.part_of ? j.parent : j.id);
  return list.slice().sort((a, b) => key(a) - key(b) || (a.clip_no || 0) - (b.clip_no || 0));
}
function coverBox(j) {
  const txt = j.cover_text || j.headline || '';
  return `<div class="coverbox">
    ${j.cover ? `<img src="/cover/${esc(j.id)}?t=${TOKEN}&v=${j.cover_v || 0}" alt="cover">` : `<div class="nocover">No cover yet</div>`}
    <div class="cv"><label>Cover text<input type="text" data-cover maxlength="90" value="${esc(txt)}"></label>
      <div class="btns"><button class="small primary" data-act="cover">${j.cover ? 'Update cover' : 'Make cover'}</button>
      ${j.cover ? '<button class="small ghost" data-act="coverreveal">Show cover file</button>' : ''}</div>
      <div class="hint">TikTok: <b>Edit cover → Upload</b>, pick <b>“… (cover).jpg”</b> next to the video.${j.part_of ? ' The part tag is added for you.' : ''} Use <b>|</b> for a line break.</div></div>
  </div>`;
}
function approvalCard(j, o) {
  const plats = j.platforms || {};
  const sug = S.suggested?.[o.id] || '';
  const win = o.boss?.best_window;
  const sugText = win ? `Boss: your best window is ${hr(win[0])}–${hr(win[1])}.` : 'Boss: no best time yet; 7–10 PM is a common evening peak.';
  const platRows = Object.entries(plats).map(([p, s]) => {
    const name = p === 'tt' ? 'TikTok ' + (o.tiktok || '') : 'YouTube Shorts ' + (o.youtube || '');
    let body;
    const ps = S.part_slots?.[j.id]?.[p];
    if (s.state === 'waiting') body = `
      <div class="btns"><button class="primary small" data-act="now" data-p="${p}">Post now</button>
      <button class="ghost small" data-act="schedtoggle" data-p="${p}">Schedule…</button>
      <button class="ghost small" data-act="skip" data-p="${p}">Skip</button></div>
      <div class="sched" data-sched="${p}" ${ps ? '' : 'hidden'}><input type="datetime-local" value="${esc(ps ? ps[0] : sug)}"><button class="primary small" data-act="schedule" data-p="${p}">Schedule</button></div>
      <div class="hint">${ps ? `Suggested: <b>${esc(niceWhen(ps[0]))}</b> · ${esc(ps[1])} Change the gap in Settings.` : esc(sugText)}</div>`;
    else if (s.state === 'handed_off' || s.state === 'scheduled') body = `
      <div class="hint">${s.state === 'scheduled' ? `Set Studio's schedule to <b>${esc((s.when || '').replace('T', ' '))}</b>. ` : ''}Studio and the video folder are open: drag the video in, paste the caption, ${s.state === 'scheduled' ? 'schedule' : 'post'}.</div>
      <div class="btns" style="margin-top:6px"><button class="ghost small" data-act="copy" data-p="${p}">Copy caption</button><button class="ghost small" data-act="studio" data-p="${p}">Open Studio again</button>${j.file ? '<button class="ghost small" data-act="reveal">Show file</button>' : ''}</div>
      <div class="sched"><input type="text" placeholder="Post link (optional)" data-link="${p}"><button class="primary small" data-act="posted" data-p="${p}">Mark posted</button></div>
      <div class="hint">The Boss also finds it automatically on the next stats refresh.</div>`;
    else if (s.state === 'posted') body = `<div class="hint">Posted${s.link ? ` · <a href="${esc(s.link)}" target="_blank" rel="noopener">open</a>` : ''}${s.views != null ? ` · ${fmtN(s.views)} views` : ''}</div>`;
    else body = `<div class="hint">Skipped.</div>`;
    return `<div class="plat"><h4>${esc(name)} <span class="stage">${esc(s.state.replace('_', ' '))}</span></h4>${body}</div>`;
  }).join('');
  const waiting = Object.values(plats).some(s => s.state === 'waiting');
  const out = Object.values(plats).some(s => ['waiting', 'handed_off', 'scheduled'].includes(s.state));
  return `<div class="job approve" data-id="${esc(j.id)}">
    ${j.file ? `<video src="/media/${esc(j.id)}?t=${TOKEN}" controls preload="metadata" playsinline></video>` : binNote(j)}
    <div class="t" style="margin-top:8px">${clipName(j)} · ${esc(j.title)}</div>
    <div class="m">${fmtT(j.start)}–${fmtT(j.end)} · ${Math.round(j.end - j.start)}s · hook “${esc(j.hook || '')}”</div>
    ${plats.tt ? `<label>TikTok caption<textarea data-field="caption_tt" rows="3" ${waiting ? '' : 'readonly'}>${esc(j.caption_tt || '')}</textarea></label>` : ''}
    ${plats.yt ? `<label>YouTube title<input type="text" data-field="yt_title" value="${esc(j.yt_title || '')}" ${waiting ? '' : 'readonly'}></label>
      <label>YouTube description<textarea data-field="caption_yt" rows="2" ${waiting ? '' : 'readonly'}>${esc(j.caption_yt || '')}</textarea></label>` : ''}
    ${j.file && out ? coverBox(j) : ''}
    ${platRows}
    <div class="acts">${waiting ? `<button class="small ghost" data-act="rerender">Re-render</button>` : ''}<button class="small ghost danger" data-act="delete">Remove</button></div>
  </div>`;
}
const hr = h => `${(h % 12) || 12} ${h % 24 < 12 ? 'AM' : 'PM'}`;
const niceWhen = w => { const d = new Date(w); return d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }); };

function panelHtml() {
  const o = office();
  if (!o) return [`<h2>Welcome to Clip Office</h2><p>One office per TikTok / Shorts account.</p>`,
    `<div class="empty">Create your first office to hire the team.</div><button class="primary" data-act="newoffice">+ New office</button>`];
  if (isRes(o)) return researchPanel(o);
  const jobs = jobsOf();
  if (view.kind === 'trash') return trashPanel(o, jobs);
  if (view.kind === 'team') {
    const rows = Object.entries(AGENTS).map(([k, a]) => {
      const info = agentInfo(k), failed = jobs.filter(j => j.stage === AGENT_STAGE[k] && j.status === 'error').length;
      const place = agentPlace(k);
      const pill = info.cls === 'ask' ? ['ask', 'needs you'] : k === 'boss' ? (rtOf('boss').busy ? ['work', 'reading stats'] : ['idle', 'in office'])
        : stations[k].busy ? ['work', 'working'] : ['idle', place];
      return `<div class="agent-row ${failed ? 'has-err' : ''}" data-agent="${k}"><i style="background:${a.color}"></i>
        <div class="who"><b>${a.name}${failed ? `<span class="errn">${failed}</span>` : ''}</b><small>${esc(info.text)}</small></div>
        <span class="pill ${pill[0]}">${esc(pill[1])}</span></div>`;
    }).join('');
    const waiting = jobs.filter(j => j.stage === 'upload' && j.status === 'waiting');
    const recent = jobs.slice().sort((a, b) => b.updated - a.updated).slice(0, 12);
    const events = jobs.flatMap(j => (j.log || []).map(l => l)).sort((x, y) => y[0] - x[0]).slice(0, 10);
    return [`<h2><span class="avatar" style="background:${esc(o.color)}">${esc(o.name[0])}</span>${esc(o.name)}</h2>
      <p>${[o.tiktok && 'TikTok ' + esc(o.tiktok), o.youtube && 'YouTube ' + esc(o.youtube)].filter(Boolean).join(' · ')}${o.niche ? ' · ' + esc(o.niche) : ''}</p>`,
      `<button class="bossbtn ${B.on ? 'on' : ''}" data-act="bossmode">${B.on ? 'Leave Boss mode' : 'Boss mode: walk the office'} <kbd>B</kbd></button>
      ${waiting.length ? `<button class="primary" style="width:100%;margin-top:8px" data-agent="uploader">${waiting.length} video(s) ready: post or schedule</button>` : ''}
      <div class="sky"><div class="seg">${['auto', 'day', 'night'].map(m => `<button data-act="sky" data-sky="${m}" class="${skyMode === m ? 'on' : ''}">${m[0].toUpperCase() + m.slice(1)}</button>`).join('')}</div>
        <div class="skyinfo">${esc(skyText())}</div></div>
      <div class="section">Team</div>${rows}
      ${o.notes ? `<div class="section">Office rules</div><div class="hint">${esc(o.notes)}</div>` : ''}
      ${researchTips(o)}
      ${trashLine(o)}
      <div class="section">Events</div>
      ${events.length ? `<div class="events">${events.map(([ts, who, t]) => `<div class="ev"><span class="ts">${clockTime(ts)}</span><b style="color:${AGENTS[who]?.color || '#aaa'}">${esc(AGENTS[who]?.name || who)}</b> ${esc(t)}</div>`).join('')}</div>` : '<div class="empty">Quiet so far.</div>'}
      <div class="section">Recent work</div>
      ${recent.length ? recent.map(j => jobCard(j)).join('') : `<div class="empty">Nothing yet. Type a @youtuber in the box at the bottom left and press Send Scout. Click any team member to see their desk.</div>`}`];
  }
  const k = view.agent, a = AGENTS[k];
  const head = `<div class="headrow"><button class="ghost small back" data-act="team">← Team</button><button class="ghost small" data-act="term" data-a="${k}">Terminal</button></div>
    <h2><span class="avatar" style="background:${a.color}">${a.name[0]}</span>${a.name}</h2><p>${a.role}</p>`;
  const by = (filter) => jobs.filter(filter).sort((x, y) => y.updated - x.updated);
  if (k === 'scout') {
    const list = by(j => j.kind === 'scout');
    return [head, `<div class="hint">Give me a <b>@youtuber</b>, a channel or video link, or search words. For channels I pick the newest uploads (or the ones beating their usual views, if you choose that in Settings) and skip videos this office already used.</div>
      <div class="hint">Picking: <b>${o.settings.scout_pick === 'top' ? 'uploads beating the usual views' : 'latest uploads first'}</b> (change in Settings).</div>
      <div class="section">Requests</div>${list.map(j => jobCard(j)).join('') || '<div class="empty">No requests yet.</div>'}`];
  }
  const sendBtn = (j, to, txt) => !['queued', 'working'].includes(j.status) ? `<button class="small ghost" data-act="send" data-to="${to}">${txt}</button>` : '';
  if (k === 'highlighter') {
    const list = by(j => j.kind === 'source' && !isPartsSrc(j));
    return [head, `<div class="hint">I read YouTube's “Most replayed” graph, timestamps people mention in comments, and audio spikes, then keep the strongest moments (orange bands).</div>
      ${o.settings.mode === 'parts' ? '<div class="hint">This office is in <b>parts</b> mode: Scout sends videos to the Splitter. Change in Settings.</div>' : ''}
      <div class="section">Source videos</div>${list.map(j => jobCard(j, { spark: true, extra: sendBtn(j, 'split', 'Post whole video in parts') })).join('') || '<div class="empty">Waiting for Scout.</div>'}`];
  }
  if (k === 'splitter') {
    const list = by(j => j.kind === 'source' && isPartsSrc(j));
    const pl = o.settings.part_len || 600;
    return [head, `<div class="hint">I post the <b>whole video</b>, in order, as parts of up to <b>${fmtT(pl)}</b> each. I cut at pauses in speech so no part stops mid-sentence, and each part gets a “Part 2 of 5” tag on screen and in the caption.</div>
      <div class="hint">${o.settings.mode === 'parts' ? 'Scout sends every new video to me.' : 'This office is in <b>highlights</b> mode. Switch Mode to “Full episodes in parts” in Settings, or send one video here from the Highlighter.'} Part length: change in Settings.</div>
      <div class="section">Episodes</div>${list.map(j => jobCard(j, { spark: true, extra: sendBtn(j, 'highlights', 'Find highlights instead') })).join('') || '<div class="empty">No episodes yet.</div>'}`];
  }
  if (k === 'editor') {
    const list = by(j => j.kind === 'clip' && (j.stage === 'edit' || j.file)).slice(0, 30);
    const s = o.settings;
    return [head, `<div class="hint">1080×1920 · ${esc(s.framing)} · ${s.captions ? 'subtitles' : 'no subtitles'} · ${s.headline ? 'headline' : 'no headline'} · ${s.watermark ? 'watermark' : 'no watermark'}${s.cta ? ` · end text “${esc(s.cta)}”` : ''}. Change in Settings.</div>
      <div class="section">Clips</div>${list.map(j => jobCard(j, { extra: j.file && j.stage !== 'edit' ? `<button class="small ghost" data-act="rerender">Re-render</button>` : '' })).join('') || '<div class="empty">Waiting for the Highlighter.</div>'}`];
  }
  if (k === 'captioner') {
    const list = by(j => j.kind === 'clip' && (j.stage === 'caption' || j.caption_tt)).slice(0, 30);
    const b = o.boss || {};
    return [head, `<div class="hint">Core tags: ${esc(o.hashtags || '(none set)')}. ${b.top_tags?.length ? 'Boss says these work: ' + esc(b.top_tags.join(' ')) + '. ' : ''}${b.hook_rank?.length ? 'Best hook style: “' + esc(b.hook_rank[0]) + '”.' : ''}</div>
      <div class="section">Captions</div>${list.map(j => `<div class="job" data-id="${esc(j.id)}"><div class="t">${clipName(j)} · ${esc(j.title)}</div>${j.caption_tt ? `<div class="m" style="color:var(--ink);margin-top:6px">${esc(j.caption_tt)}</div>` : ''}${j.yt_title ? `<div class="m">YT: ${esc(j.yt_title)}</div>` : ''}<div style="margin-top:6px">${stageChip(j)}</div></div>`).join('') || '<div class="empty">Waiting for the Editor.</div>'}`];
  }
  if (k === 'uploader') {
    const waiting = seriesOrder(by(j => j.stage === 'upload' && j.status === 'waiting'));
    const pending = by(j => j.stage === 'live' && Object.values(j.platforms || {}).some(p => ['handed_off', 'scheduled'].includes(p.state)));
    const posted = by(j => j.stage === 'live' && !pending.includes(j)).slice(0, 10);
    return [head, `${loginBox(o)}${trashLine(o)}<div class="hint"><b>Post now</b> copies the caption, opens ${esc(o.name)}'s own browser window on Studio, and shows the video file to drag in. <b>Schedule</b> does the same and tells you the time to set in Studio's scheduler.</div>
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

// ---- Trash can
const TRASH_TXT = { 0: 'deleted right away', 1: 'kept 1 day', 3: 'kept 3 days', 7: 'kept 7 days', 14: 'kept 14 days', 30: 'kept 30 days' };
function trashLine(o) {
  const t = S.trash?.[o.id] || { count: 0, size: '0 MB', freed: 0 };
  const on = o.settings.auto_trash !== false;
  return `<button class="ghost trashbtn" data-act="trash">🗑 Trash can: ${t.count ? `${t.count} video(s), ${esc(t.size)}` : 'empty'}${t.freed ? ` · ${esc(t.freed_text)} freed` : ''}${on ? '' : ' · auto-bin off'}</button>`;
}
const left = sec => sec <= 0 ? 'any minute' : sec < 3600 ? `${Math.ceil(sec / 60)} min` : sec < 86400 ? `${Math.round(sec / 3600)} h` : `${Math.round(sec / 86400)} day(s)`;
function trashPanel(o, jobs) {
  const t = S.trash?.[o.id] || { count: 0, size: '0 MB', freed: 0, freed_text: '0 MB' };
  const s = o.settings, days = s.trash_days ?? 3, on = s.auto_trash !== false;
  const inBin = jobs.filter(j => j.trash && !j.trash.deleted).sort((a, b) => b.trash.ts - a.trash.ts);
  const gone = jobs.filter(j => j.trash?.deleted).length;
  const bin = jobs.filter(j => j.stage === 'live' && j.file && Object.values(j.platforms || {}).some(p => p.state === 'posted'));
  const head = `<div class="headrow"><button class="ghost small back" data-act="team">← Team</button></div>
    <h2><span class="avatar" style="background:#6f7d8c">🗑</span>Trash can</h2><p>Frees disk space for new videos</p>`;
  const row = j => `<div class="job" data-id="${esc(j.id)}"><div class="t">${clipName(j)} · ${esc(j.title)}</div>
    <div class="m">${esc(j.trash.size_text || '')} · binned ${ago(j.trash.ts)} · ${esc(j.trash.why || '')} · deleted for good in ${left(j.trash.ts + days * 86400 - Date.now() / 1000)}</div>
    <div class="acts"><button class="small ghost" data-act="trashrestore">Restore</button></div></div>`;
  return [head, `<div class="hint">${on ? `When a clip is posted on every platform you picked (skipped ones don't count), it moves here by itself: from <b>Mark posted</b> or when the Boss spots it live. ${days ? `Files are <b>${TRASH_TXT[days] || `kept ${days} days`}</b> so you can restore them, then deleted for good.` : 'Files are <b>deleted right away</b> (no restore).'}` : 'Auto-bin is <b>off</b> for this office: posted videos stay on disk. Turn it on in Settings.'} Change in Settings.</div>
    <div class="stats"><div class="stat"><b>${t.count}</b><span>in trash</span></div><div class="stat"><b>${esc(t.size)}</b><span>taking space</span></div><div class="stat"><b>${esc(t.freed_text)}</b><span>freed so far</span></div></div>
    ${t.count ? `<button class="primary danger" style="width:100%;margin-top:10px" data-act="trashempty">Empty trash now (${esc(t.size)})</button>` : ''}
    <div class="section">In the trash (${inBin.length})</div>${inBin.map(row).join('') || '<div class="empty">Nothing here. Posted videos land here automatically.</div>'}
    ${bin.length ? `<div class="section">Posted, still on disk (${bin.length})</div>${bin.map(j => `<div class="job" data-id="${esc(j.id)}"><div class="t">${clipName(j)} · ${esc(j.title)}</div><div class="m">${Object.entries(j.platforms || {}).map(([p, x]) => `${p === 'tt' ? 'TikTok' : 'YouTube'}: ${esc(x.state.replace('_', ' '))}`).join(' · ')}${j.keep ? ' · kept (restored)' : ''}</div><div class="acts"><button class="small ghost" data-act="trashnow">Move to trash</button></div></div>`).join('')}` : ''}
    ${gone ? `<div class="hint" style="margin-top:10px">${gone} video file(s) already deleted for good. Their captions and stats stay in the office.</div>` : ''}`];
}

// ---- Research office panel
const shortRow = v => `<a class="short" href="https://www.youtube.com/shorts/${esc(v.id)}" target="_blank" rel="noopener">
  <span class="thumb" style="background-image:url('https://i.ytimg.com/vi/${esc(v.id)}/mqdefault.jpg')"></span>
  <span class="st"><b>${esc(v.title)}</b><small>${esc(v.channel)} · ${fmtN(v.views)} views · ${fmtN(v.vpd)}/day${v.subs ? ' · ' + fmtN(v.subs) + ' subs' : ''}</small></span></a>`;
const ideaCard = (i, n, key = n) => `<div class="idea">
  <div class="ihead"><span class="score ${n ? '' : 'top'}">${i.score}</span><b>${esc(i.name)}</b></div>
  <div class="m">${esc(i.niche)} · ${i.mode === 'parts' ? 'full episodes in parts' : 'highlights'}${i.clip_length ? ' · ' + esc(i.clip_length) : ''}</div>
  <div class="why">${esc(i.why)}</div>
  ${i.evidence ? `<div class="hint">📊 ${esc(i.evidence)}</div>` : ''}
  ${i.hook ? `<div class="hint">🎣 ${esc(i.hook)}</div>` : ''}
  ${i.sources?.length ? `<div class="hint">🎬 Sources to clip: ${i.sources.map(esc).join(', ')}</div>` : ''}
  ${i.hashtags ? `<div class="hint">${esc(i.hashtags)}</div>` : ''}
  ${i.risk ? `<div class="hint warn">⚠ ${esc(i.risk)}</div>` : ''}
  <div class="acts"><button class="small primary" data-act="ideaoffice" data-n="${key}">Open this as a new office</button></div></div>`;
const topicRow = t => `<details class="topic" data-k="t:${esc(t.name)}"><summary><span class="score">${t.score}</span><b>${esc(t.name)}</b>
  ${t.delta ? `<span class="delta ${t.delta > 0 ? 'up' : 'down'}">${t.delta > 0 ? '▲' : '▼'}${Math.abs(t.delta)}</span>` : ''}
  <small>${fmtN(t.heat)}/day${t.eng != null ? ' · ' + (t.eng * 100).toFixed(1) + '% eng' : ''}${t.breakouts ? ' · ' + t.breakouts + ' breakout' + (t.breakouts > 1 ? 's' : '') : ''}${t.tiktok?.length ? ' · TikTok #' + esc(t.tiktok[0]) : ''}</small></summary>
  ${(t.examples || []).map(shortRow).join('')}${t.words?.length ? `<div class="hint">Hot words: ${t.words.map(esc).join(', ')}</div>` : ''}</details>`;
function tiktokHtml(rep) {
  const tk = rep.tiktok || {};
  if (!tk.ok) return `<div class="hint warn">${esc(tk.note || 'No TikTok data this run.')}</div>`;
  return `<div class="tags">${(tk.hashtags || []).slice(0, 24).map(h => `<span class="tag ${h.new ? 'new' : ''}" title="${h.posts ? fmtN(h.posts) + ' posts' : ''}${h.industry ? ' · ' + esc(h.industry) : ''}">#${esc(h.name)}${h.new ? ' <i>new</i>' : h.rank_diff > 0 ? ' <i>▲' + h.rank_diff + '</i>' : ''}</span>`).join('')}</div>
    ${tk.songs?.length ? `<div class="hint">🎵 Trending sounds: ${tk.songs.slice(0, 8).map(x => esc(x.name + (x.author ? ' – ' + x.author : ''))).join(' · ')}</div>` : ''}
    ${tk.creators?.length ? `<div class="hint">⭐ Rising creators: ${tk.creators.slice(0, 8).map(x => esc(x.name)).join(', ')}</div>` : ''}`;
}
function tipsHtml(rep) {
  const offs = Object.entries(rep.offices || {});
  return offs.length ? offs.map(([, t]) => `<div class="section">${esc(t.name)}</div>${(t.tips || []).map(x => `<div class="insight"><span>${esc(x)}</span></div>`).join('') || '<div class="empty">No tips this time.</div>'}`).join('')
    : '<div class="empty">No clip offices to advise yet.</div>';
}
function sourcesHtml(rep) {
  return Object.entries(rep.sources || {}).map(([t, cs]) => `<div class="section">${esc(t)}</div>` + (cs.length ? cs.map(c => `<div class="hint"><b>${esc(c.name)}</b> ${esc(c.ref)} · ${fmtN(c.views)} views on ${c.videos} long video(s) this month<br><small>${esc(c.example)}</small></div>`).join('') : '<div class="empty">None found.</div>')).join('');
}
function researchPanel(o) {
  const rep = repOf(), rs = o.rstate || {}, cfg = o.research || {}, run = rtOf('_run');
  const head = `<h2><span class="avatar" style="background:${esc(o.color)}">🔎</span>${esc(o.name)}</h2>
    <p>Research office · ${esc(S.countries?.[cfg.country] || cfg.country || '')} · ${cfg.auto ? 'every day at ' + hr(cfg.run_hour) : 'runs when you ask'}</p>`;
  const logs = rs.log || [];
  const ev = l => `<div class="ev"><span class="ts">${clockTime(l[0])}</span><b style="color:${l[1] === 'lead' ? '#b9b2d6' : whoColor(l[1])}">${esc(whoName(l[1]))}</b> ${esc(l[2])}</div>`;
  if (view.kind === 'agent') {
    const k = view.agent, a = A(k), r = RTEAM[k];
    if (!r) { view = { kind: 'team' }; return researchPanel(o); }
    const mine = logs.filter(l => l[1] === r.id).slice(-15).reverse();
    let body = '';
    if (!rep) body = '<div class="empty">No report yet.</div>';
    else if (k === 'scout') body = `<div class="section">Top Shorts this week</div>${(rep.shorts || []).slice(0, 15).map(shortRow).join('')}`;
    else if (k === 'highlighter') body = `<div class="section">TikTok trending · ${esc(S.countries?.[rep.country] || rep.country)}</div>${tiktokHtml(rep)}`;
    else if (k === 'splitter') body = sourcesHtml(rep);
    else if (k === 'editor') body = `<div class="section">Topic scores</div><div class="hint">Score = views per day (40%), engagement (20%), small channels breaking out (20%), clip channels winning (10%), also trending on TikTok (10%).</div>${(rep.topics || []).map(topicRow).join('')}`;
    else if (k === 'captioner') body = `<div class="section">Office ideas</div>${(rep.ideas || []).map((i, n) => ideaCard(i, n)).join('')}`;
    else body = `<div class="section">Tips sent to your offices</div>${tipsHtml(rep)}`;
    return [`<div class="headrow"><button class="ghost small back" data-act="team">← Team</button><button class="ghost small" data-act="term" data-a="${k}">Terminal</button></div>
      <h2><span class="avatar" style="background:${a.color}">${a.name[0]}</span>${a.name}</h2><p>${esc(a.role)}</p>`,
      body + `<div class="section">My log</div>${mine.length ? `<div class="events">${mine.map(ev).join('')}</div>` : '<div class="empty">Nothing yet.</div>'}`];
  }
  const rows = Object.keys(RTEAM).map(k => {
    const a = A(k), info = agentInfo(k), pill = stations[k].busy ? ['work', 'working'] : info.cls === 'ask' ? ['ask', 'needs you'] : ['idle', agentPlace(k)];
    return `<div class="agent-row" data-agent="${k}"><i style="background:${a.color}"></i><div class="who"><b>${a.name}</b><small>${esc(info.text)}</small></div><span class="pill ${pill[0]}">${esc(pill[1])}</span></div>`;
  }).join('');
  const by = rep ? (rep.by === 'builtin' ? `built-in rules${rep.why ? ' (' + esc(rep.why) + ')' : ''}` : 'Claude') : '';
  return [head, `<button class="primary" style="width:100%" data-act="resrun" ${run.running ? 'disabled' : ''}>${run.running ? `Researching… (${esc(whoName(run.step))})` : 'Run research now'}</button>
    <div class="hint">${run.running && rs.focus ? `Digging into <b>${esc(rs.focus)}</b>… ` : ''}${rs.last_run ? `Last report ${ago(rs.last_run)} · ideas by ${by}` : 'No full report yet. A full run takes a few minutes.'}</div>
    ${(rs.errors || []).map(e => `<div class="hint warn">⚠ ${esc(e)}</div>`).join('')}
    <div class="section">Team</div>${rows}
    ${rep?.deep?.length ? `<div class="section">Deep dives</div>${rep.deep.map((d, n) => `<details class="topic deep" data-k="d:${esc(d.topic)}"><summary><b>🔍 ${esc(d.topic)}</b><small>${ago(d.ts)} · ${(d.ideas || []).length} idea(s)${d.topics?.[0] ? ' · score ' + d.topics[0].score : ''}</small></summary>
      ${d.summary ? `<div class="summary">${esc(d.summary)}</div>` : ''}${(d.ideas || []).map((i, m) => ideaCard(i, m, `d${n}.${m}`)).join('')}${(d.topics || []).map(topicRow).join('')}</details>`).join('')}` : ''}
    ${rep?.ts ? `${rep.summary ? `<div class="section">This week</div><div class="summary">${esc(rep.summary)}</div>` : ''}
      <div class="section">Ideas for new offices</div>${(rep.ideas || []).map((i, n) => ideaCard(i, n)).join('') || '<div class="empty">No ideas this run.</div>'}
      <div class="section">Hot topics</div>${(rep.topics || []).map(topicRow).join('')}
      <div class="section">TikTok trending · ${esc(S.countries?.[rep.country] || rep.country)}</div>${tiktokHtml(rep)}
      <div class="section">Top Shorts this week</div>${(rep.shorts || []).slice(0, 8).map(shortRow).join('')}
      <div class="section">Tips sent to your offices</div>${tipsHtml(rep)}` : ''}
    <div class="section">Events</div>${logs.length ? `<div class="events">${logs.slice(-12).reverse().map(ev).join('')}</div>` : '<div class="empty">Quiet so far.</div>'}`];
}
// tips the Research office left for a clip office
function researchTips(o) {
  const t = S.research_tips?.[o.id];
  if (!t || (!t.tips?.length && !t.sources?.length)) return '';
  const have = new Set((o.sources || []).map(s => s.toLowerCase()));
  return `<div class="section">From ${esc(t.from)} · ${ago(t.ts)}</div>
    ${(t.tips || []).map(x => `<div class="insight"><span class="who" style="background:#e5483b">Research</span><span>${esc(x)}</span></div>`).join('')}
    ${t.sources?.length ? `<div class="hint">Long-form creators doing well in your niche this month:</div>${t.sources.map(c => `<div class="srcrow"><span><b>${esc(c.name)}</b> <small>${esc(c.ref)} · ${fmtN(c.views)} views</small></span>${have.has(c.ref.toLowerCase()) ? '<small>added ✓</small>' : `<button class="small ghost" data-act="addsrc" data-src="${esc(c.ref)}">Add as source</button>`}</div>`).join('')}` : ''}`;
}

// each office has its own browser window that stays logged in; show whether it is
function loginBox(o) {
  const st = (S.logins || {})[o.id] || {};
  const rows = [['tt', 'TikTok', o.tiktok], ['yt', 'YouTube', o.youtube]].filter(r => r[2]);
  if (!rows.length) return '';
  return `<div class="section">Accounts</div><div class="logins">${rows.map(([p, label, h]) => {
    const v = st[p];
    const [cls, txt] = v === true ? ['ok', 'Logged in'] : v === false ? ['no', 'Not logged in'] : ['wait', 'Window open, close it to check'];
    return `<div class="login-row"><span class="dot ${cls}"></span><span class="who">${label} <b>@${esc(String(h).replace(/^@/, ''))}</b></span><span class="state ${cls}">${txt}</span>
      <button class="${v === false ? 'primary' : 'ghost'} small" data-act="login" data-p="${p}">${v === true ? 'Open' : 'Log in'}</button></div>`;
  }).join('')}</div>
  <div class="hint">Log in once per office. ${esc(o.name)}'s window remembers it, even after you restart Clip Office or your PC.</div>`;
}

let panelPress = false;                    // don't swap buttons out from under a click
$('#panel').addEventListener('pointerdown', () => { panelPress = true; });
addEventListener('pointerup', () => setTimeout(() => { panelPress = false; }, 50));
function renderPanel(force = false) {
  const body = $('#panelBody');
  if (!force && panelPress) return;
  if (!force && body.contains(document.activeElement) && document.activeElement.matches('input,textarea,select')) return;
  if (!force && body.querySelector('video') && [...body.querySelectorAll('video')].some(v => !v.paused)) return;
  const [h, b] = panelHtml();
  const sig = h + b;
  if (sig === lastPanel) return;
  lastPanel = sig;
  const scroll = body.scrollTop, open = [...body.querySelectorAll('details[data-k][open]')].map(d => d.dataset.k);
  $('#panelHead').innerHTML = h; body.innerHTML = b;
  for (const d of body.querySelectorAll('details[data-k]')) if (open.includes(d.dataset.k)) d.open = true;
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
  if (a === 'trash') return openTrash();
  if (a === 'trashempty') { if (confirm('Delete every video in the trash for good? This frees the space now and cannot be undone.')) act(async () => { const r = await api('/api/trash/empty', { office: cur }); toast(`Trash emptied: ${r.freed} freed.`); refresh(); }); return; }
  if (a === 'trashrestore') return act(async () => { await api('/api/trash/restore', { id }); toast('Restored to its folder. It will not be binned again automatically.'); refresh(); });
  if (a === 'trashnow') return act(async () => { await api('/api/trash/now', { id }); toast('Moved to the trash can.'); refresh(); });
  if (a === 'term') return openTerminal(btn.dataset.a);
  if (a === 'bossmode') return B.on ? exitBoss() : enterBoss();
  if (a === 'sky') return setSky(btn.dataset.sky);
  if (a === 'newoffice') return openForm(null);
  if (a === 'resrun') return act(async () => { await api('/api/research/run', { office: cur }); toast('The Research team is on it. A full run takes a few minutes.'); refresh(); });
  if (a === 'addsrc') return act(async () => { await api('/api/office/add_source', { office: cur, source: btn.dataset.src }); toast('Added to saved sources. Click its chip to send Scout.'); refresh(); });
  if (a === 'ideaoffice') {
    const key = btn.dataset.n, rep = repOf(), d = /^d(\d+)\.(\d+)$/.exec(key);
    const i = d ? rep?.deep?.[+d[1]]?.ideas?.[+d[2]] : rep?.ideas?.[+key]; if (!i) return;
    const m = /(\d+)\s*[-–to]+\s*(\d+)/.exec(i.clip_length || '');
    return openForm(null, { kind: 'clip', name: i.name, niche: i.niche, hashtags: i.hashtags, sources: i.sources, mode: i.mode,
      min_len: m ? +m[1] : null, max_len: m ? +m[2] : null,
      notes: [i.hook && 'Hook: ' + i.hook, i.risk && 'Watch out: ' + i.risk].filter(Boolean).join('\n') });
  }
  if (a === 'bossrefresh') return act(async () => { await api('/api/boss/refresh', { office: cur }); toast('Boss is reading your latest numbers…'); refresh(); });
  if (a === 'retry') return act(async () => { await api('/api/job', { id, action: 'retry' }); refresh(); });
  if (a === 'delete') { if (confirm('Remove this from the office? (Video files on disk are kept.)')) act(async () => { await api('/api/job', { id, action: 'delete' }); refresh(); }); return; }
  if (a === 'send') return act(async () => { await api('/api/job', { id, action: btn.dataset.to }); toast(btn.dataset.to === 'split' ? 'Sent to the Splitter.' : 'Sent to the Highlighter.'); refresh(); });
  if (a === 'rerender') return act(async () => { await api('/api/job', { id, action: 'rerender' }); toast('Sent back to the Editor.'); refresh(); });
  if (a === 'reveal') return act(() => api('/api/reveal', { id }));
  if (a === 'cover') return act(async () => { await api('/api/cover', { id, text: card.querySelector('[data-cover]').value }); toast('Cover ready.'); lastPanel = ''; await refresh(); });
  if (a === 'coverreveal') return act(() => api('/api/cover/reveal', { id }));
  if (a === 'studio') return act(() => api('/api/studio', { id, platform: p }));
  if (a === 'login') return act(async () => { await api('/api/login', { office: cur, platform: p }); toast(`Log in inside ${S.offices.find(x => x.id === cur)?.name || 'the office'}'s window. You only need to do this once.`); });
  if (a === 'copy') return copyCaption(job, p).then(() => toast('Caption copied.'));
  if (a === 'schedtoggle') { const s = card.querySelector(`[data-sched="${p}"]`); s.hidden = !s.hidden; return; }
  if (a === 'skip') return act(async () => { await api('/api/upload', { id, platform: p, mode: 'skip' }); refresh(); });
  if (a === 'now' || a === 'schedule') return act(async () => {
    await saveFields(card);
    const when = a === 'schedule' ? card.querySelector(`[data-sched="${p}"] input`).value : '';
    const first = ((S.logins || {})[cur] || {})[p] === false ? 'First time: log in once in the window that opens (it stays logged in). ' : '';
    await api('/api/upload', { id, platform: p, mode: a, when });
    const fresh = await api('/api/state'); S = fresh;
    await copyCaption(S.jobs.find(j => j.id === id), p);
    toast(first + (a === 'now' ? 'Caption copied. Studio and the video folder are open: drag the video in, paste, Post.'
      : `Caption copied. In Studio, turn on Schedule and set ${when.replace('T', ' ')}.`));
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
function openForm(o, pre = null) {
  editing = o;
  const kind = o ? (o.kind || 'clip') : (pre?.kind || 'clip');
  form.kind.value = kind; form.dataset.kind = kind; $('#kindRow').hidden = !!o || !!pre;
  $('#formTitle').textContent = o ? `${o.name} settings` : pre ? 'New office from a Research idea' : 'New office';
  $('#deleteOffice').hidden = !o;
  const s = o?.settings || { mode: 'highlights', part_len: 600, scout_pick: 'latest', videos_per_scout: 2, clips_per_video: 3, min_len: 15, max_len: 60, framing: 'Blurred background', captions: true, headline: true, watermark: true, auto_scout_hours: 0 };
  form.framing.innerHTML = (S?.framings || ['Blurred background']).map(f => `<option>${esc(f)}</option>`).join('');
  form.name.value = o?.name || ''; form.color.value = o?.color || '#ff6b4a';
  form.tiktok.value = o?.tiktok || ''; form.youtube.value = o?.youtube || '';
  form.niche.value = o?.niche || ''; form.hashtags.value = o?.hashtags || '';
  form.sources.value = (o?.sources || []).join('\n'); form.notes.value = o?.notes || '';
  for (const k of ['videos_per_scout', 'clips_per_video', 'min_len', 'max_len', 'auto_scout_hours']) form[k].value = s[k];
  form.framing.value = s.framing;
  form.scout_pick.value = s.scout_pick || 'latest';
  form.mode.value = s.mode || 'highlights';
  form.part_len.value = String(s.part_len || 600);
  if (!form.part_len.value) form.part_len.value = '600';
  for (const k of ['captions', 'headline', 'watermark']) form[k].checked = !!s[k];
  form.auto_trash.checked = s.auto_trash !== false;
  form.cover.checked = s.cover !== false;
  form.trash_days.value = String(s.trash_days ?? 3);
  form.part_gap.value = String(s.part_gap ?? 3);
  form.cta.value = s.cta || ''; form.cta_last.value = s.cta_last ?? 'Follow for more!';
  if (pre) {                                   // a Research idea fills in the new office
    form.name.value = pre.name || ''; form.niche.value = pre.niche || ''; form.hashtags.value = pre.hashtags || '';
    form.sources.value = (pre.sources || []).join('\n'); form.notes.value = pre.notes || '';
    form.mode.value = pre.mode || 'highlights';
    if (pre.min_len) form.min_len.value = pre.min_len;
    if (pre.max_len) form.max_len.value = pre.max_len;
  }
  const r = o?.research || { country: 'US', run_hour: 8, auto: true, per_topic: 20, topics: S?.research_defaults || [] };
  form.country.innerHTML = Object.entries(S?.countries || { US: 'United States' }).map(([c, n]) => `<option value="${c}">${esc(n)}</option>`).join('');
  form.country.value = r.country;
  form.run_hour.innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${hr(h)}</option>`).join('');
  form.run_hour.value = String(r.run_hour);
  form.per_topic.value = r.per_topic || 20;
  form.topics.value = (r.topics || []).join('\n');
  form.auto.checked = r.auto !== false;
  const app = S?.app || { parallel: 2, gpu: true };
  form.parallel.value = String(app.parallel || 2);
  form.gpu.checked = app.gpu !== false;
  showEncoder();
  $('#modal').hidden = false; form.name.focus();
}
function showEncoder() {
  const el = $('#encoderInfo'); el.textContent = 'Renders on: checking…';
  api('/api/encoder').then(r => el.textContent = `Renders on: ${r.encoder}`).catch(() => el.textContent = '');
}
form.gpu.onchange = () => act(async () => {
  const r = await api('/api/app/save', { gpu: form.gpu.checked });
  $('#encoderInfo').textContent = `Renders on: ${r.encoder}`;
});
form.kind.onchange = () => { form.dataset.kind = form.kind.value; };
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
  settings.scout_pick = form.scout_pick.value;
  settings.mode = form.mode.value;
  settings.part_len = Number(form.part_len.value);
  for (const k of ['captions', 'headline', 'watermark']) settings[k] = form[k].checked;
  settings.auto_trash = form.auto_trash.checked;
  settings.cover = form.cover.checked;
  settings.trash_days = Number(form.trash_days.value);
  settings.part_gap = Number(form.part_gap.value);
  settings.cta = form.cta.value; settings.cta_last = form.cta_last.value;
  if (form.dataset.kind === 'research') return act(async () => {
    await api('/api/app/save', { parallel: Number(form.parallel.value), gpu: form.gpu.checked });
    const r = await api('/api/office/save', {
      id: editing?.id, kind: 'research', name: form.name.value, color: form.color.value, notes: form.notes.value,
      research: { country: form.country.value, run_hour: Number(form.run_hour.value), auto: form.auto.checked,
                  per_topic: Number(form.per_topic.value), topics: form.topics.value },
    });
    $('#modal').hidden = true;
    toast(editing ? 'Saved.' : 'Research office opened. The team is starting its first report (a few minutes).');
    await refresh(); switchOffice(r.id);
  });
  act(async () => {
    await api('/api/app/save', { parallel: Number(form.parallel.value), gpu: form.gpu.checked });
    const r = await api('/api/office/save', {
      id: editing?.id, name: form.name.value, color: form.color.value, tiktok: form.tiktok.value, youtube: form.youtube.value,
      niche: form.niche.value, hashtags: form.hashtags.value, sources: form.sources.value, notes: form.notes.value, settings,
    });
    $('#modal').hidden = true; toast(editing ? 'Saved.' : 'Office opened. Say hi to the team!');
    await refresh(); switchOffice(r.id);
  });
});

// ------------------------------------------------------------------ office chatbot
// Answers questions about this office's work. Claude when set up, else the free built-in helper.
const chatHist = {};                       // office id -> [{q, a, by}]
function chatModeText() {
  const c = S?.chat || {};
  if (c.cc) return 'Claude (your plan, via Claude Code)';
  if (c.sdk && c.key) return 'Claude (API key)';
  return 'Built-in helper';
}
function renderChat() {
  const log = $('#chatLog'), h = chatHist[cur] || [];
  $('#chatMode').textContent = chatModeText();
  $('#chatKey').textContent = S?.chat?.key ? 'Claude key ✓' : 'Claude key';
  log.innerHTML = h.length ? h.map(m => `<div class="cq">${esc(m.q)}</div>` +
    (m.a == null ? '<div class="ca typing">Thinking…</div>'
      : `<div class="ca ${m.by === 'builtin' ? 'bi' : ''}">${esc(m.a)}${m.why ? `<div class="why">Built-in answer because ${esc(m.why)}.</div>` : ''}</div>`)).join('')
    : isRes() ? `<div class="empty">Ask the Research team: “Which new office should I open first?”, “Why is GTA 6 scoring so high?”, “What tips did you give RageQuit?”</div>`
    : `<div class="empty">Ask anything about ${esc(office()?.name || 'this office')}: “Did you get all the timestamps in the GTA video?”, “Why did clip 2 fail?”, “What's ready to post?”</div>`;
  log.scrollTop = log.scrollHeight;
}
function toggleChat(on = $('#chat').hidden) { $('#chat').hidden = !on; if (on) { renderChat(); $('#chatInput').focus(); } }
$('#chatBtn').onclick = () => toggleChat();
$('#chatClose').onclick = () => toggleChat(false);
$('#chatForm').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('#chatInput').value.trim(); if (!q || !cur) return;
  const oid = cur, h = (chatHist[oid] ||= []);
  const history = h.filter(m => m.a != null).slice(-6).map(({ q, a }) => ({ q, a }));
  const m = { q, a: null }; h.push(m); $('#chatInput').value = ''; renderChat();
  try { const r = await api('/api/chat', { office: oid, question: q, history }); Object.assign(m, { a: r.answer, by: r.by, why: r.why }); }
  catch (err) { Object.assign(m, { a: 'Sorry, that failed: ' + err.message, by: 'builtin' }); }
  if (cur === oid) renderChat();
});
$('#chatKey').onclick = () => act(async () => {
  const has = S?.chat?.key;
  const k = prompt(has ? 'A Claude API key is saved on this PC. Paste a new key to replace it, or clear the box and press OK to remove it.'
    : 'Paste your Anthropic API key (from console.anthropic.com → API keys). It is saved only on this PC, in Clip Office\'s data folder.', '');
  if (k === null) return;
  const st = await api('/api/chat/key', { key: k });
  S.chat = st; renderChat(); toast(st.key ? 'Claude key saved.' : 'Claude key removed.');
});

// ------------------------------------------------------------------ main loop
function update() {
  if (!S) return;
  if (!office() && S.offices.length) cur = S.offices[0].id;
  applyTeam();
  if (isRes()) loadReport(office());
  renderTabs();
  drawSign(office()); drawTeamBoard(office(), jobsOf()); drawBossBoard(office());
  detectHandoffs(); updateStations(); updateBin(); renderPanel(); renderTerminal();
}
// the code on disk changed (git pull) but this server still runs the old code
function staleBanner(on) {
  let el = $('#staleBanner');
  if (!on) { if (el) el.remove(); return; }
  if (el) return;
  el = document.createElement('div'); el.id = 'staleBanner';
  el.innerHTML = '<b>Clip Office was updated.</b> Restart it to use the new version: click <b>Stop</b> on the small “Clip Office is running” window, then open Clip Office again. Unfinished work picks up where it left off.';
  document.body.append(el);
}
async function refresh() {
  try { S = await api('/api/state'); update(); $('#loading').hidden = true; staleBanner(S.stale); }
  catch (e) { $('#loading').textContent = 'Clip Office server is not running. Start it from the desktop shortcut.'; $('#loading').hidden = false; }
}
await refresh();
if (S && !S.offices.length) openForm(null);
setInterval(refresh, 1500);
window.__office = { stations, B };   // for debugging in the browser console
frame();
