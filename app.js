import * as THREE from 'three';

// --- KONFIGURACE A STAV SYSTÉMU ---
const MODES = ['RECON', 'COMBAT', 'FLIGHT', 'SCAN'];
const PALETTES = {
  RECON:  { primary: '#38bdf8', secondary: '#0284c7', accent: '#e0f2fe', bg: 'rgba(10, 22, 36, 0.22)' },
  COMBAT: { primary: '#f59e0b', secondary: '#b45309', accent: '#fef3c7', bg: 'rgba(36, 20, 10, 0.25)' },
  FLIGHT: { primary: '#34d399', secondary: '#059669', accent: '#d1fae5', bg: 'rgba(10, 32, 24, 0.22)' },
  SCAN:   { primary: '#a78bfa', secondary: '#6d28d9', accent: '#ede9fe', bg: 'rgba(24, 16, 42, 0.24)' }
};

const state = {
  modeIndex: 0,
  get mode() { return MODES[this.modeIndex]; },
  get palette() { return PALETTES[this.mode]; },
  bootProgress: 0,
  arcPower: 98.4,
  suitIntegrity: 100,
  altitude: 142.0,
  airspeed: 0.0,
  heartRate: 74,
  heading: 0,
  pitch: 0,
  roll: 0,
  targetLocked: false,
  targetLockProgress: 0,
  targetPos: new THREE.Vector2(0, 0),
  pulseActive: 0,
  scanLineY: 0,
  isVRMode: false
};

// --- ZVUKOVÝ SYNTETIZÁTOR (BEZ EXTERNÍCH SOUBORŮ) ---
class HudAudio {
  constructor() {
    this.ctx = null;
  }
  init() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
  }
  playTone(freq, type = 'sine', duration = 0.12, gainVal = 0.08, slideTo = null) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) {
      osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
    }
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }
  playBoot() {
    this.init();
    this.playTone(220, 'triangle', 0.35, 0.1, 660);
    setTimeout(() => this.playTone(440, 'sine', 0.25, 0.08, 880), 180);
    setTimeout(() => this.playTone(880, 'sine', 0.3, 0.07, 1320), 360);
  }
  playModeSwitch() {
    this.init();
    this.playTone(520, 'sine', 0.08, 0.08, 780);
    setTimeout(() => this.playTone(780, 'triangle', 0.1, 0.06), 60);
  }
  playTargetLock() {
    this.init();
    this.playTone(950, 'sawtooth', 0.06, 0.05);
    setTimeout(() => this.playTone(1250, 'sine', 0.12, 0.08), 70);
  }
  playRepulsor() {
    this.init();
    this.playTone(180, 'sawtooth', 0.25, 0.12, 55);
    this.playTone(1100, 'sine', 0.18, 0.07, 240);
  }
}
const audio = new HudAudio();

// --- THREE.JS SCÉNA A RENDERER ---
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 100);
camera.position.set(0, 1.6, 0);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);

// --- VYTVOŘENÍ VYSOKOROZLISENÉHO HUD CANVASU ---
const HUD_W = 2048;
const HUD_H = 1152;
const hudCanvas = document.createElement('canvas');
hudCanvas.width = HUD_W;
hudCanvas.height = HUD_H;
const ctx = hudCanvas.getContext('2d');

const hudTexture = new THREE.CanvasTexture(hudCanvas);
hudTexture.minFilter = THREE.LinearFilter;
hudTexture.magFilter = THREE.LinearFilter;
hudTexture.colorSpace = THREE.SRGBColorSpace;

// Zakřivený displej helmy (CylinderGeometry zevnitř)
// Poloměr 0.85 m, úhel 78 stupňů - ideální pro zorné pole Meta Quest 2
const hudRadius = 0.85;
const hudTheta = THREE.MathUtils.degToRad(76);
const hudHeight = 0.64;
const hudGeometry = new THREE.CylinderGeometry(
  hudRadius,
  hudRadius,
  hudHeight,
  48,
  1,
  true,
  Math.PI - hudTheta / 2,
  hudTheta
);
// Invertovat normály dovnitř válce a opravit UV zrcadlení
hudGeometry.scale(-1, 1, 1);

const hudMaterial = new THREE.MeshBasicMaterial({
  map: hudTexture,
  transparent: true,
  depthTest: false,
  depthWrite: false,
  blending: THREE.NormalBlending
});

const hudMesh = new THREE.Mesh(hudGeometry, hudMaterial);
// Kotva pro plynulé sledování hlavy (s lehkou setrvačností)
const hudAnchor = new THREE.Group();
hudAnchor.add(hudMesh);
scene.add(hudAnchor);

// --- VOLITELNÉ VR PROSTŘEDÍ (POUZE POKUD NENÍ PASSTHROUGH) ---
const vrEnvironment = new THREE.Group();
const gridHelper = new THREE.GridHelper(40, 40, 0x1e293b, 0x0f172a);
vrEnvironment.add(gridHelper);

// Zaměřovací koule v prostoru pro testování zaměření v VR/Desktop režimu
const targetSphereGeo = new THREE.OctahedronGeometry(0.18, 1);
const targetSphereMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, wireframe: true });
const spatialTarget = new THREE.Mesh(targetSphereGeo, targetSphereMat);
spatialTarget.position.set(0, 1.6, -2.5);
vrEnvironment.add(spatialTarget);
vrEnvironment.visible = false;
scene.add(vrEnvironment);

// --- OVLADAČE PRO QUEST 2 (WEBXR CONTROLLERS) ---
const controller0 = renderer.xr.getController(0); // Obvykle levý
const controller1 = renderer.xr.getController(1); // Obvykle pravý
scene.add(controller0);
scene.add(controller1);

// Vizuální paprsek z ruky / ovladače
function buildControllerRay() {
  const geo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, -1.5)
  ]);
  const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.45 });
  return new THREE.Line(geo, mat);
}
controller0.add(buildControllerRay());
controller1.add(buildControllerRay());

controller0.addEventListener('selectstart', () => {
  state.modeIndex = (state.modeIndex + 1) % MODES.length;
  audio.playModeSwitch();
});

controller1.addEventListener('selectstart', () => {
  state.targetLocked = !state.targetLocked;
  state.pulseActive = 1.0;
  if (state.targetLocked) {
    audio.playTargetLock();
  } else {
    audio.playRepulsor();
  }
});

// Ovládání klávesnicí a myší pro Desktop náhled
window.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() === 'm') {
    state.modeIndex = (state.modeIndex + 1) % MODES.length;
    audio.playModeSwitch();
  } else if (e.key === ' ') {
    state.targetLocked = !state.targetLocked;
    state.pulseActive = 1.0;
    state.targetLocked ? audio.playTargetLock() : audio.playRepulsor();
  }
});

let isDragging = false;
let prevMouse = { x: 0, y: 0 };
let simYaw = 0;
let simPitch = 0;

window.addEventListener('mousedown', (e) => {
  isDragging = true;
  prevMouse = { x: e.clientX, y: e.clientY };
});
window.addEventListener('mouseup', () => { isDragging = false; });
window.addEventListener('mousemove', (e) => {
  if (!isDragging || renderer.xr.isPresenting) return;
  const dx = e.clientX - prevMouse.x;
  const dy = e.clientY - prevMouse.y;
  simYaw -= dx * 0.004;
  simPitch = THREE.MathUtils.clamp(simPitch - dy * 0.004, -1.2, 1.2);
  prevMouse = { x: e.clientX, y: e.clientY };
});

// --- VYKRESLOVÁNÍ TAKTICKÉHO HUDU NA CANVAS ---
function drawArc(cx, cy, r, startAngle, endAngle, color, width = 2, dashed = false) {
  ctx.save();
  ctx.beginPath();
  if (dashed) ctx.setLineDash([12, 8]);
  ctx.arc(cx, cy, r, startAngle, endAngle);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.restore();
}

function drawPanelFrame(x, y, w, h, title, p) {
  ctx.save();
  ctx.fillStyle = p.bg;
  ctx.strokeStyle = p.secondary;
  ctx.lineWidth = 2;

  const cut = 16;
  ctx.beginPath();
  ctx.moveTo(x + cut, y);
  ctx.lineTo(x + w - cut, y);
  ctx.lineTo(x + w, y + cut);
  ctx.lineTo(x + w, y + h - cut);
  ctx.lineTo(x + w - cut, y + h);
  ctx.lineTo(x + cut, y + h);
  ctx.lineTo(x, y + h - cut);
  ctx.lineTo(x, y + cut);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Rohové zvýraznění
  ctx.strokeStyle = p.primary;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y + cut + 14);
  ctx.lineTo(x, y + cut);
  ctx.lineTo(x + cut, y);
  ctx.lineTo(x + cut + 24, y);
  ctx.stroke();

  // Nadpis panelu
  ctx.fillStyle = p.primary;
  ctx.font = 'bold 18px monospace';
  ctx.fillText(title, x + 22, y + 28);

  ctx.beginPath();
  ctx.moveTo(x + 20, y + 38);
  ctx.lineTo(x + w - 20, y + 38);
  ctx.strokeStyle = p.secondary;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function renderHudCanvas(time) {
  const p = state.palette;
  ctx.clearRect(0, 0, HUD_W, HUD_H);

  // Vnější obrys hledí helmy (Maska Mark VII)
  ctx.save();
  ctx.strokeStyle = p.secondary;
  ctx.lineWidth = 3;
  ctx.globalAlpha = 0.55;
  ctx.beginPath();
  ctx.moveTo(120, 60);
  ctx.lineTo(680, 60);
  ctx.lineTo(760, 110);
  ctx.lineTo(1288, 110);
  ctx.lineTo(1368, 60);
  ctx.lineTo(1928, 60);
  ctx.lineTo(2000, 180);
  ctx.lineTo(2000, 960);
  ctx.lineTo(1860, 1090);
  ctx.lineTo(1260, 1090);
  ctx.lineTo(1180, 1030);
  ctx.lineTo(868, 1030);
  ctx.lineTo(788, 1090);
  ctx.lineTo(188, 1090);
  ctx.lineTo(48, 960);
  ctx.lineTo(48, 180);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();

  const cx = HUD_W / 2;
  const cy = HUD_H / 2;

  // --- 1. HORNÍ KOMPAS (HEADING TAPE) ---
  ctx.save();
  const compW = 680;
  const compX = cx - compW / 2;
  const compY = 48;
  ctx.beginPath();
  ctx.rect(compX, compY, compW, 48);
  ctx.clip();

  const degPerPx = 0.25;
  const startDeg = Math.floor(state.heading - (compW / 2) * degPerPx);
  const endDeg = Math.ceil(state.heading + (compW / 2) * degPerPx);

  ctx.font = 'bold 18px monospace';
  ctx.textAlign = 'center';
  for (let d = startDeg; d <= endDeg; d++) {
    if (d % 5 === 0) {
      const xPos = cx + (d - state.heading) / degPerPx;
      const normD = ((d % 360) + 360) % 360;
      const isMajor = normD % 15 === 0;
      ctx.strokeStyle = isMajor ? p.primary : p.secondary;
      ctx.lineWidth = isMajor ? 2.5 : 1.5;
      ctx.beginPath();
      ctx.moveTo(xPos, compY + 34);
      ctx.lineTo(xPos, compY + (isMajor ? 18 : 26));
      ctx.stroke();

      if (isMajor) {
        let label = normD.toString().padStart(3, '0');
        if (normD === 0) label = 'N';
        else if (normD === 90) label = 'E';
        else if (normD === 180) label = 'S';
        else if (normD === 270) label = 'W';
        ctx.fillStyle = normD % 90 === 0 ? p.accent : p.primary;
        ctx.fillText(label, xPos, compY + 15);
      }
    }
  }
  ctx.restore();

  // Ukazatel aktuálního azimutu
  ctx.fillStyle = p.accent;
  ctx.beginPath();
  ctx.moveTo(cx, compY + 46);
  ctx.lineTo(cx - 8, compY + 58);
  ctx.lineTo(cx + 8, compY + 58);
  ctx.closePath();
  ctx.fill();

  // --- 2. STŘEDOVÝ ZAMĚŘOVAČ A UMĚLÝ HORIZONT ---
  ctx.save();
  ctx.translate(cx, cy);

  // Vnější rotující kružnice
  drawArc(0, 0, 210, time * 0.4, time * 0.4 + Math.PI * 0.7, p.secondary, 2, true);
  drawArc(0, 0, 210, time * 0.4 + Math.PI, time * 0.4 + Math.PI * 1.7, p.secondary, 2, true);
  drawArc(0, 0, 175, -time * 0.25, -time * 0.25 + Math.PI * 1.3, p.primary, 2.5, false);

  // Náklon a stoupání (Pitch & Roll)
  ctx.save();
  ctx.rotate(-state.roll);
  const pitchOffset = THREE.MathUtils.radToDeg(state.pitch) * 4.5;

  // Linie horizontu
  ctx.strokeStyle = p.primary;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-140, pitchOffset);
  ctx.lineTo(-45, pitchOffset);
  ctx.moveTo(45, pitchOffset);
  ctx.lineTo(140, pitchOffset);
  ctx.stroke();

  // Stupnice náklonu (Pitch ladder)
  ctx.font = '14px monospace';
  ctx.fillStyle = p.primary;
  for (let pDeg = -30; pDeg <= 30; pDeg += 10) {
    if (pDeg === 0) continue;
    const py = pitchOffset - pDeg * 4.5;
    if (Math.abs(py) < 150) {
      ctx.beginPath();
      ctx.moveTo(-60, py);
      ctx.lineTo(-30, py);
      ctx.moveTo(30, py);
      ctx.lineTo(60, py);
      ctx.stroke();
      ctx.fillText(Math.abs(pDeg), -88, py + 5);
      ctx.fillText(Math.abs(pDeg), 66, py + 5);
    }
  }
  ctx.restore();

  // Pevný středový zaměřovací kříž
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(-24, 0); ctx.lineTo(-8, 0);
  ctx.moveTo(8, 0);   ctx.lineTo(24, 0);
  ctx.moveTo(0, -24); ctx.lineTo(0, -8);
  ctx.moveTo(0, 8);   ctx.lineTo(0, 24);
  ctx.stroke();

  // Target Lock animace
  if (state.targetLocked) {
    const lockR = 68 + Math.sin(time * 8) * 4;
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 3;
    const bracket = 18;
    // 4 rohy zaměřovače
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sy]) => {
      ctx.beginPath();
      ctx.moveTo(sx * lockR, sy * (lockR - bracket));
      ctx.lineTo(sx * lockR, sy * lockR);
      ctx.lineTo(sx * (lockR - bracket), sy * lockR);
      ctx.stroke();
    });
    ctx.fillStyle = '#ef4444';
    ctx.font = 'bold 16px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('TARGET LOCKED // DIST: 2.5m', 0, lockR + 26);
  }

  // Repulsor Pulse vlna
  if (state.pulseActive > 0.01) {
    const pulseR = (1 - state.pulseActive) * 320 + 20;
    ctx.beginPath();
    ctx.arc(0, 0, pulseR, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(224, 242, 254, ${state.pulseActive})`;
    ctx.lineWidth = 6 * state.pulseActive;
    ctx.stroke();
  }

  ctx.restore();

  // --- 3. LEVÝ PANEL: ARC REAKTOR A INTEGRITA OBLEKU ---
  drawPanelFrame(95, 220, 340, 310, 'ARC REACTOR // POWER', p);
  const arcX = 265;
  const arcY = 340;
  // Trojúhelníkové jádro Mark VII
  ctx.save();
  ctx.translate(arcX, arcY);
  drawArc(0, 0, 62, 0, Math.PI * 2, p.secondary, 4);
  drawArc(0, 0, 52, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2) * (state.arcPower / 100), p.primary, 6);

  ctx.beginPath();
  ctx.moveTo(-28, -18);
  ctx.lineTo(28, -18);
  ctx.lineTo(0, 32);
  ctx.closePath();
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = p.secondary;
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = p.accent;
  ctx.font = 'bold 24px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`${state.arcPower.toFixed(1)}% OUTPUT`, arcX, 435);

  ctx.textAlign = 'left';
  ctx.font = '16px monospace';
  ctx.fillStyle = p.primary;
  ctx.fillText(`ARMOR INTEGRITY: ${state.suitIntegrity}%`, 120, 475);
  ctx.fillText(`CORE TEMP:       36.8°C`, 120, 502);

  // --- 4. LEVÝ SPODNÍ PANEL: BIOMETRIE PILOTA ---
  drawPanelFrame(95, 560, 340, 220, 'PILOT BIOMETRICS', p);
  ctx.fillStyle = p.primary;
  ctx.font = 'bold 20px monospace';
  ctx.fillText(`BPM: ${Math.round(state.heartRate)}`, 120, 635);
  ctx.fillText(`O2:  99%`, 265, 635);

  // Živé EKG křivka
  ctx.save();
  ctx.beginPath();
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = 2.5;
  for (let i = 0; i < 290; i += 4) {
    const px = 120 + i;
    const phase = (i * 0.08 - time * 7) % (Math.PI * 2);
    let spike = 0;
    if (Math.abs(phase) < 0.35) {
      spike = Math.sin(phase * 9) * 32;
    }
    const py = 710 - spike;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();

  // --- 5. PRAVÝ PANEL: TELEMETRIE A LETOVÁ DATA ---
  drawPanelFrame(HUD_W - 435, 220, 340, 310, 'FLIGHT & TACTICAL', p);
  const rx = HUD_W - 410;
  ctx.fillStyle = p.primary;
  ctx.font = 'bold 18px monospace';
  ctx.fillText(`SYSTEM MODE:`, rx, 295);
  ctx.fillStyle = p.accent;
  ctx.font = 'bold 26px monospace';
  ctx.fillText(`[ ${state.mode} ]`, rx, 328);

  ctx.fillStyle = p.primary;
  ctx.font = '18px monospace';
  ctx.fillText(`ALTITUDE:  ${state.altitude.toFixed(1)} m`, rx, 378);
  ctx.fillText(`PITCH:     ${THREE.MathUtils.radToDeg(state.pitch).toFixed(1)}°`, rx, 412);
  ctx.fillText(`ROLL:      ${THREE.MathUtils.radToDeg(state.roll).toFixed(1)}°`, rx, 446);
  ctx.fillText(`AZIMUTH:   ${Math.round(((state.heading % 360) + 360) % 360)}°`, rx, 480);

  // --- 6. PRAVÝ SPODNÍ PANEL: J.A.R.V.I.S. LOG ---
  drawPanelFrame(HUD_W - 435, 560, 340, 220, 'J.A.R.V.I.S. DIAGNOSTICS', p);
  ctx.font = '15px monospace';
  ctx.fillStyle = p.primary;
  const logs = [
    '> WEBXR SPATIAL LINK: OK',
    '> OPTICAL PASSTHROUGH: ONLINE',
    '> REPULSOR CAPACITORS: CHARGED',
    state.targetLocked ? '> WARNING: HOSTILE LOCKED' : '> PERIMETER: CLEAR'
  ];
  logs.forEach((line, idx) => {
    ctx.fillStyle = (idx === 3 && state.targetLocked) ? '#ef4444' : p.primary;
    ctx.fillText(line, rx, 632 + idx * 32);
  });

  // --- 7. REŽIM SCAN (HORIZONTÁLNÍ SKENOVACÍ PAPRSEK) ---
  if (state.mode === 'SCAN') {
    const scanY = 140 + ((Math.sin(time * 2.2) + 1) / 2) * (HUD_H - 280);
    const grad = ctx.createLinearGradient(0, scanY - 30, 0, scanY + 30);
    grad.addColorStop(0, 'rgba(167, 139, 250, 0)');
    grad.addColorStop(0.5, 'rgba(167, 139, 250, 0.35)');
    grad.addColorStop(1, 'rgba(167, 139, 250, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(150, scanY - 30, HUD_W - 300, 60);

    ctx.strokeStyle = '#ddd6fe';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(150, scanY);
    ctx.lineTo(HUD_W - 150, scanY);
    ctx.stroke();
  }

  // --- 8. BOOTOVACÍ SEKVENČNÍ CLONA ---
  if (state.bootProgress < 1) {
    const alpha = 1 - state.bootProgress;
    ctx.fillStyle = `rgba(8, 12, 18, ${alpha * 0.85})`;
    ctx.fillRect(0, 0, HUD_W, HUD_H);
    ctx.fillStyle = p.accent;
    ctx.font = 'bold 34px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`INITIALIZING MARK VII INTERFACE... ${Math.round(state.bootProgress * 100)}%`, cx, cy - 20);
    ctx.fillRect(cx - 250, cy + 15, 500 * state.bootProgress, 8);
  }

  hudTexture.needsUpdate = true;
}

// --- INICIALIZACE WEBXR TLAČÍTEK ---
const btnAR = document.getElementById('btn-enter-ar');
const btnVR = document.getElementById('btn-enter-vr');
const btnDesktop = document.getElementById('btn-desktop-preview');
const xrStatusEl = document.getElementById('xr-status');
const arStatusEl = document.getElementById('ar-status');
const overlayEl = document.getElementById('overlay');

async function checkXRSupport() {
  if (!('xr' in navigator)) {
    xrStatusEl.textContent = 'NEPODPOROVÁNO';
    arStatusEl.textContent = 'NEDOSTUPNÉ';
    return;
  }
  xrStatusEl.textContent = 'DOSTUPNÉ';

  try {
    const arSupported = await navigator.xr.isSessionSupported('immersive-ar');
    if (arSupported) {
      arStatusEl.textContent = 'PŘIPRAVENO';
      btnAR.disabled = false;
    } else {
      arStatusEl.textContent = 'JEN VR';
    }
  } catch (e) {
    arStatusEl.textContent = 'CHYBA';
  }

  try {
    const vrSupported = await navigator.xr.isSessionSupported('immersive-vr');
    if (vrSupported) {
      btnVR.disabled = false;
    }
  } catch (e) {}
}
checkXRSupport();

async function startXRSession(mode) {
  try {
    const sessionInit = {
      optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking']
    };
    const session = await navigator.xr.requestSession(mode, sessionInit);
    renderer.xr.setSession(session);

    state.isVRMode = (mode === 'immersive-vr');
    vrEnvironment.visible = state.isVRMode;
    scene.background = state.isVRMode ? new THREE.Color(0x070a0f) : null;

    state.bootProgress = 0;
    overlayEl.classList.add('hidden');
    audio.playBoot();

    session.addEventListener('end', () => {
      overlayEl.classList.remove('hidden');
      vrEnvironment.visible = false;
    });
  } catch (err) {
    alert('Nepodařilo se spustit WebXR relaci: ' + err.message);
  }
}

btnAR.addEventListener('click', () => startXRSession('immersive-ar'));
btnVR.addEventListener('click', () => startXRSession('immersive-vr'));

btnDesktop.addEventListener('click', () => {
  state.isVRMode = true;
  vrEnvironment.visible = true;
  scene.background = new THREE.Color(0x070a0f);
  state.bootProgress = 0;
  overlayEl.classList.add('hidden');
  audio.playBoot();
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// --- HLAVNÍ ANIMAČNÍ SMYČKA ---
const clock = new THREE.Clock();
const targetCamPos = new THREE.Vector3();
const targetCamQuat = new THREE.Quaternion();
const euler = new THREE.Euler(0, 0, 0, 'YXZ');

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  const elapsed = clock.getElapsedTime();

  // Boot sekvence
  if (state.bootProgress < 1) {
    state.bootProgress = Math.min(1, state.bootProgress + dt * 0.75);
  }

  // Útlum repulsor pulsu
  if (state.pulseActive > 0) {
    state.pulseActive = Math.max(0, state.pulseActive - dt * 2.5);
  }

  // Aktualizace pozice kamery v Desktop režimu
  if (!renderer.xr.isPresenting) {
    camera.rotation.order = 'YXZ';
    camera.rotation.y = simYaw;
    camera.rotation.x = simPitch;
  }

  // Získání reálné pozice a rotace hlavy (XR kamera nebo Desktop kamera)
  const xrCam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  xrCam.getWorldPosition(targetCamPos);
  xrCam.getWorldQuaternion(targetCamQuat);

  // Plynulé sledování hlavy (Head-locked s realistickou setrvačností helmy)
  hudAnchor.position.copy(targetCamPos);
  hudAnchor.quaternion.slerp(targetCamQuat, 1 - Math.exp(-18 * dt));

  // Výpočet orientace hlavy pro kompas a umělý horizont
  euler.setFromQuaternion(targetCamQuat, 'YXZ');
  state.heading = -THREE.MathUtils.radToDeg(euler.y);
  state.pitch = euler.x;
  state.roll = euler.z;

  // Simulace telemetrie
  state.heartRate = 72 + Math.sin(elapsed * 1.5) * 3 + (state.mode === 'COMBAT' ? 24 : 0);
  state.altitude = 142.0 + Math.sin(elapsed * 0.5) * 0.4;

  if (vrEnvironment.visible) {
    spatialTarget.rotation.y += dt * 0.8;
    spatialTarget.rotation.x += dt * 0.4;
  }

  renderHudCanvas(elapsed);
  renderer.render(scene, camera);
});
