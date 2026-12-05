import * as THREE from 'three';

// --- KONFIGURACE A STAV SYSTÉMU ---
const MODES = ['RECON', 'COMBAT', 'FLIGHT', 'SCAN'];
const PALETTES = {
  RECON:  { primary: '#38bdf8', secondary: '#0284c7', accent: '#e0f2fe', bg: 'rgba(10, 22, 36, 0.24)' },
  COMBAT: { primary: '#f59e0b', secondary: '#b45309', accent: '#fef3c7', bg: 'rgba(36, 20, 10, 0.26)' },
  FLIGHT: { primary: '#34d399', secondary: '#059669', accent: '#d1fae5', bg: 'rgba(10, 32, 24, 0.24)' },
  SCAN:   { primary: '#a78bfa', secondary: '#6d28d9', accent: '#ede9fe', bg: 'rgba(24, 16, 42, 0.25)' }
};

const state = {
  modeIndex: 0,
  get mode() { return MODES[this.modeIndex]; },
  get palette() { return PALETTES[this.mode]; },
  bootProgress: 0,
  arcPower: 98.4,
  suitIntegrity: 100,

  // Reálný kompas a gyroskop / IMU
  heading: 0,             // Výsledný azimut (0-360°, 0 = Sever)
  rawYawDeg: 0,           // Hrubý úhel otáčení hlavy v prostoru
  northOffsetDeg: 0,      // Kalibrační offset pro srovnání se skutečným Severem
  magHeading: null,       // Skutečný magnetický azimut (pokud senzor dodá)
  compassSource: '6DoF IMU',

  pitch: 0,               // Skutečný náklon hlavy nahoru/dolů (rad)
  roll: 0,                // Skutečný náklon hlavy do stran (rad)
  pitchDeg: 0,
  rollDeg: 0,
  angularVelDeg: 0,       // Úhlová rychlost otáčení hlavy (°/s) z gyroskopu
  gyroRate: { x: 0, y: 0, z: 0 }, // Osy gyroskopu (rad/s)
  altitude: 142.0,

  // Garmin Forerunner 965 Bluetooth Heart Rate
  bleConnected: false,
  bleDeviceName: '',
  heartRate: 0,           // Reálný tep z hodinek (0 dokud se nepřipojí)
  rrIntervals: [],        // R-R intervaly v ms z hodinek (pro reálné EKG!)
  lastBeatTime: 0,        // Čas posledního reálného úderu srdce
  beatPulse: 0,           // Vizuální pulz 0..1 při každém reálném tepu
  hrHistory: new Array(75).fill(0),

  // Bojové / taktické prvky
  targetLocked: false,
  pulseActive: 0,
  isVRMode: false
};

// --- ZVUKOVÝ SYNTETIZÁTOR (WEB AUDIO API) ---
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
  playBleConnected() {
    this.init();
    this.playTone(660, 'sine', 0.1, 0.08);
    setTimeout(() => this.playTone(990, 'sine', 0.15, 0.08), 110);
  }
}
const audio = new HudAudio();

// --- GARMIN FORERUNNER 965: WEB BLUETOOTH HEART RATE PROFILE (0x180D) ---
const bleStatusEl = document.getElementById('ble-status');
const btnConnectBle = document.getElementById('btn-connect-ble');

async function connectGarminHR() {
  if (!navigator.bluetooth) {
    alert('Web Bluetooth není v tomto prohlížeči podporován. Na Questu použij vestavěný Meta Quest Browser.');
    return;
  }

  try {
    bleStatusEl.textContent = 'HLEDÁNÍ...';
    // Standardní BLE Heart Rate Service UUID: 0x180D ('heart_rate')
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: ['heart_rate'] }],
      optionalServices: ['battery_service', 'device_information']
    });

    bleStatusEl.textContent = 'PŘIPOJOVÁNÍ...';
    device.addEventListener('gattserverdisconnected', () => {
      state.bleConnected = false;
      state.heartRate = 0;
      bleStatusEl.textContent = 'ODPOJENO';
      bleStatusEl.classList.remove('connected');
      btnConnectBle.textContent = 'ZNOVU PŘIPOJIT GARMIN 965 (BLE)';
    });

    const server = await device.gatt.connect();
    const service = await server.getPrimaryService('heart_rate');
    // Standardní Heart Rate Measurement Characteristic UUID: 0x2A37
    const characteristic = await service.getCharacteristic('heart_rate_measurement');

    await characteristic.startNotifications();
    characteristic.addEventListener('characteristicvaluechanged', handleHeartRateMeasurement);

    state.bleConnected = true;
    state.bleDeviceName = device.name || 'Garmin FR 965';
    bleStatusEl.textContent = `ONLINE (${state.bleDeviceName})`;
    bleStatusEl.classList.add('connected');
    btnConnectBle.textContent = `PŘIPOJENO: ${state.bleDeviceName}`;
    audio.playBleConnected();
  } catch (err) {
    console.error('BLE Error:', err);
    bleStatusEl.textContent = 'CHYBA / ZRUŠENO';
  }
}

// Dekódování oficiálního Bluetooth GATT Heart Rate paketu (podle specifikace Bluetooth SIG)
function handleHeartRateMeasurement(event) {
  const data = event.target.value;
  const flags = data.getUint8(0);
  const is16Bit = (flags & 0x01) !== 0;
  const hasEnergyExpended = (flags & 0x08) !== 0;
  const hasRRInterval = (flags & 0x10) !== 0;

  let offset = 1;
  let bpm = 0;
  if (is16Bit) {
    bpm = data.getUint16(offset, true);
    offset += 2;
  } else {
    bpm = data.getUint8(offset);
    offset += 1;
  }

  if (hasEnergyExpended) {
    offset += 2;
  }

  // R-R intervaly (přesný čas v milisekundách mezi jednotlivými údery srdce z Garminu)
  const rrList = [];
  if (hasRRInterval) {
    while (offset + 1 < data.byteLength) {
      const rrRaw = data.getUint16(offset, true);
      // Hodnota v paketu je v jednotkách 1/1024 sekundy -> převod na ms
      const rrMs = (rrRaw / 1024) * 1000;
      rrList.push(rrMs);
      offset += 2;
    }
  }

  state.heartRate = bpm;
  if (rrList.length > 0) {
    state.rrIntervals = rrList;
  }

  // Okamžitý tepový pulz na HUDu při příchodu dat z hodinek
  state.beatPulse = 1.0;
  state.lastBeatTime = performance.now();
  state.hrHistory.push(bpm);
  if (state.hrHistory.length > 75) state.hrHistory.shift();
}

btnConnectBle.addEventListener('click', connectGarminHR);

// --- REÁLNÝ KOMPAS A GYROSKOP / MAGNETOMETR ---
const compassStatusEl = document.getElementById('compass-status');
const btnCalibrateNorth = document.getElementById('btn-calibrate-north');

// 1. Pokus o napojení na absolutní magnetometr / DeviceOrientationAbsolute (pokud zařízení má magnetometr)
function initHardwareCompassAndGyro() {
  const handleOrientation = (e) => {
    if (e.webkitCompassHeading !== undefined && e.webkitCompassHeading !== null) {
      // iOS / Safari absolutní magnetický kompas
      state.magHeading = e.webkitCompassHeading;
      state.compassSource = 'MAGNETOMETR';
      compassStatusEl.textContent = 'MAGNETOMETR OK';
    } else if (e.absolute === true && e.alpha !== null) {
      // Android / WebXR absolutní magnetický azimut
      state.magHeading = (360 - e.alpha) % 360;
      state.compassSource = 'MAGNETOMETR';
      compassStatusEl.textContent = 'MAGNETOMETR OK';
    }
  };

  window.addEventListener('deviceorientationabsolute', handleOrientation, true);
  window.addEventListener('deviceorientation', handleOrientation, true);

  // Pokus o Generic Sensor API (Magnetometer / Gyroscope)
  if ('Magnetometer' in window) {
    try {
      const mag = new Magnetometer({ frequency: 20 });
      mag.addEventListener('reading', () => {
        let heading = Math.atan2(mag.y, mag.x) * (180 / Math.PI);
        if (heading < 0) heading += 360;
        state.magHeading = heading;
        state.compassSource = 'MAGNETOMETR';
        compassStatusEl.textContent = 'MAGNETOMETR OK';
      });
      mag.start();
    } catch (e) {}
  }
}
initHardwareCompassAndGyro();

// Kalibrace Severu (0° N): nastaví aktuální směr pohledu jako Sever (0°)
function calibrateNorth() {
  state.northOffsetDeg = -state.rawYawDeg;
  state.magHeading = null; // Přepne na přesně zkalibrovaný 6DoF gyro kompas
  state.compassSource = '6DoF CALIBRATED';
  compassStatusEl.textContent = 'KALIBROVÁNO (0° N)';
  audio.playModeSwitch();
}

btnCalibrateNorth.addEventListener('click', calibrateNorth);

// --- THREE.JS SCÉNA A RENDERER ---
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 100);
camera.position.set(0, 1.6, 0);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);

// --- VYSOKOROZLIŠENÝ HUD CANVAS ---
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
hudGeometry.scale(-1, 1, 1);

const hudMaterial = new THREE.MeshBasicMaterial({
  map: hudTexture,
  transparent: true,
  depthTest: false,
  depthWrite: false,
  blending: THREE.NormalBlending
});

const hudMesh = new THREE.Mesh(hudGeometry, hudMaterial);
const hudAnchor = new THREE.Group();
hudAnchor.add(hudMesh);
scene.add(hudAnchor);

// --- VOLITELNÉ VR PROSTŘEDÍ ---
const vrEnvironment = new THREE.Group();
const gridHelper = new THREE.GridHelper(40, 40, 0x1e293b, 0x0f172a);
vrEnvironment.add(gridHelper);

const targetSphereGeo = new THREE.OctahedronGeometry(0.18, 1);
const targetSphereMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, wireframe: true });
const spatialTarget = new THREE.Mesh(targetSphereGeo, targetSphereMat);
spatialTarget.position.set(0, 1.6, -2.5);
vrEnvironment.add(spatialTarget);
vrEnvironment.visible = false;
scene.add(vrEnvironment);

// --- OVLADAČE PRO QUEST 2 (WEBXR CONTROLLERS) ---
const controller0 = renderer.xr.getController(0);
const controller1 = renderer.xr.getController(1);
scene.add(controller0);
scene.add(controller1);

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
  state.targetLocked ? audio.playTargetLock() : audio.playRepulsor();
});

// Squeeze (Boční tlačítko Grip na ovladači Questu) -> Kalibrace Severu přímo v AR/VR!
controller0.addEventListener('squeeze', calibrateNorth);
controller1.addEventListener('squeeze', calibrateNorth);

// Ovládání klávesnicí a myší pro Desktop náhled
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'm') {
    state.modeIndex = (state.modeIndex + 1) % MODES.length;
    audio.playModeSwitch();
  } else if (e.key === ' ') {
    state.targetLocked = !state.targetLocked;
    state.pulseActive = 1.0;
    state.targetLocked ? audio.playTargetLock() : audio.playRepulsor();
  } else if (k === 'c') {
    calibrateNorth();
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

// --- POMOCNÉ FUNKCE PRO VYKRESLOVÁNÍ ---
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

  ctx.strokeStyle = p.primary;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y + cut + 14);
  ctx.lineTo(x, y + cut);
  ctx.lineTo(x + cut, y);
  ctx.lineTo(x + cut + 24, y);
  ctx.stroke();

  ctx.fillStyle = p.primary;
  ctx.font = 'bold 18px monospace';
  ctx.textAlign = 'left';
  ctx.fillText(title, x + 22, y + 28);

  ctx.beginPath();
  ctx.moveTo(x + 20, y + 38);
  ctx.lineTo(x + w - 20, y + 38);
  ctx.strokeStyle = p.secondary;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function getCardinalDirection(deg) {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

// --- HLAVNÍ VYKRESLOVÁNÍ TAKTICKÉHO HUDU ---
function renderHudCanvas(time) {
  const p = state.palette;
  ctx.clearRect(0, 0, HUD_W, HUD_H);

  // Vnější obrys hledí helmy Mark VII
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

  // --- 1. HORNÍ REÁLNÝ KOMPAS (360° HEADING TAPE) ---
  ctx.save();
  const compW = 740;
  const compX = cx - compW / 2;
  const compY = 42;
  ctx.beginPath();
  ctx.rect(compX, compY, compW, 54);
  ctx.clip();

  const degPerPx = 0.24;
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
      ctx.moveTo(xPos, compY + 38);
      ctx.lineTo(xPos, compY + (isMajor ? 20 : 28));
      ctx.stroke();

      if (isMajor) {
        let label = normD.toString().padStart(3, '0');
        if (normD === 0) label = 'N';
        else if (normD === 45) label = 'NE';
        else if (normD === 90) label = 'E';
        else if (normD === 135) label = 'SE';
        else if (normD === 180) label = 'S';
        else if (normD === 225) label = 'SW';
        else if (normD === 270) label = 'W';
        else if (normD === 315) label = 'NW';
        ctx.fillStyle = normD % 90 === 0 ? '#ef4444' : (normD % 45 === 0 ? p.accent : p.primary);
        ctx.fillText(label, xPos, compY + 16);
      }
    }
  }
  ctx.restore();

  // Digitální box aktuálního azimutu pod páskou kompasu
  const normHeading = Math.round(((state.heading % 360) + 360) % 360) % 360;
  const cardDir = getCardinalDirection(normHeading);
  ctx.fillStyle = 'rgba(10, 18, 28, 0.85)';
  ctx.strokeStyle = p.primary;
  ctx.lineWidth = 2;
  ctx.fillRect(cx - 64, compY + 52, 128, 28);
  ctx.strokeRect(cx - 64, compY + 52, 128, 28);

  ctx.fillStyle = p.accent;
  ctx.font = 'bold 18px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`${normHeading.toString().padStart(3, '0')}° ${cardDir}`, cx, compY + 72);

  // --- 2. STŘEDOVÝ ZAMĚŘOVAČ A REÁLNÝ GYROSKOPICKÝ UMĚLÝ HORIZONT ---
  ctx.save();
  ctx.translate(cx, cy);

  // Vnější prstenec gyroskopu reagující na úhlovou rychlost hlavy
  const gyroSpin = time * 0.35 + THREE.MathUtils.degToRad(state.heading);
  drawArc(0, 0, 215, gyroSpin, gyroSpin + Math.PI * 0.7, p.secondary, 2, true);
  drawArc(0, 0, 215, gyroSpin + Math.PI, gyroSpin + Math.PI * 1.7, p.secondary, 2, true);
  drawArc(0, 0, 178, -state.roll - 0.8, -state.roll + 0.8, p.primary, 3, false);
  drawArc(0, 0, 178, -state.roll + Math.PI - 0.8, -state.roll + Math.PI + 0.8, p.primary, 3, false);

  // Bank angle stupnice (náklon hlavy vlevo/vpravo)
  ctx.save();
  ctx.rotate(-state.roll);
  [-45, -30, -20, -10, 0, 10, 20, 30, 45].forEach(deg => {
    const rad = THREE.MathUtils.degToRad(deg - 90);
    const r1 = 178;
    const r2 = deg % 30 === 0 ? 194 : 187;
    ctx.strokeStyle = deg === 0 ? '#ef4444' : p.primary;
    ctx.lineWidth = deg === 0 ? 3 : 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(rad) * r1, Math.sin(rad) * r1);
    ctx.lineTo(Math.cos(rad) * r2, Math.sin(rad) * r2);
    ctx.stroke();
  });

  // Reálný umělý horizont (Pitch Ladder)
  const pitchOffset = state.pitchDeg * 4.8;
  ctx.strokeStyle = p.primary;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(-145, pitchOffset);
  ctx.lineTo(-48, pitchOffset);
  ctx.moveTo(48, pitchOffset);
  ctx.lineTo(145, pitchOffset);
  ctx.stroke();

  ctx.font = 'bold 14px monospace';
  ctx.fillStyle = p.primary;
  ctx.textAlign = 'center';
  for (let pDeg = -60; pDeg <= 60; pDeg += 10) {
    if (pDeg === 0) continue;
    const py = pitchOffset - pDeg * 4.8;
    if (Math.abs(py) < 155) {
      ctx.beginPath();
      if (pDeg < 0) ctx.setLineDash([6, 6]);
      else ctx.setLineDash([]);
      ctx.moveTo(-64, py);
      ctx.lineTo(-32, py);
      ctx.moveTo(32, py);
      ctx.lineTo(64, py);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillText(pDeg > 0 ? `+${pDeg}` : `${pDeg}`, -88, py + 5);
      ctx.fillText(pDeg > 0 ? `+${pDeg}` : `${pDeg}`, 88, py + 5);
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

  if (state.targetLocked) {
    const lockR = 68 + Math.sin(time * 8) * 4;
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 3;
    const bracket = 18;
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
  drawPanelFrame(95, 200, 350, 290, 'ARC REACTOR // POWER', p);
  const arcX = 270;
  const arcY = 315;
  ctx.save();
  ctx.translate(arcX, arcY);
  drawArc(0, 0, 58, 0, Math.PI * 2, p.secondary, 4);
  drawArc(0, 0, 48, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2) * (state.arcPower / 100), p.primary, 6);

  ctx.beginPath();
  ctx.moveTo(-26, -16);
  ctx.lineTo(26, -16);
  ctx.lineTo(0, 30);
  ctx.closePath();
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = p.secondary;
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = p.accent;
  ctx.font = 'bold 22px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`${state.arcPower.toFixed(1)}% OUTPUT`, arcX, 405);

  ctx.textAlign = 'left';
  ctx.font = '15px monospace';
  ctx.fillStyle = p.primary;
  ctx.fillText(`ARMOR INTEGRITY: ${state.suitIntegrity}%`, 118, 442);
  ctx.fillText(`COMPASS SRC:     ${state.compassSource}`, 118, 468);

  // --- 4. LEVÝ SPODNÍ PANEL: GARMIN FORERUNNER 965 BIOMETRIE (REÁLNÝ TEP) ---
  drawPanelFrame(95, 520, 350, 280, 'GARMIN 965 // BLE BIOMETRICS', p);

  // Indikátor stavu Bluetooth
  ctx.font = 'bold 14px monospace';
  ctx.textAlign = 'left';
  if (state.bleConnected) {
    ctx.fillStyle = '#34d399';
    ctx.fillText(`● BLE LINK: ${state.bleDeviceName.toUpperCase()}`, 118, 582);
  } else {
    ctx.fillStyle = '#f59e0b';
    ctx.fillText('○ BLE LINK: ČEKÁ NA VYSÍLÁNÍ HR', 118, 582);
  }

  // Velký ukazatel srdečního tepu (BPM)
  const displayBpm = state.bleConnected && state.heartRate > 0 ? state.heartRate : '--';
  const pulseScale = 1 + state.beatPulse * 0.12;

  ctx.save();
  ctx.translate(185, 642);
  ctx.scale(pulseScale, pulseScale);
  ctx.fillStyle = state.bleConnected ? (state.heartRate > 155 ? '#ef4444' : p.accent) : '#64748b';
  ctx.font = 'bold 54px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`${displayBpm}`, 0, 14);
  ctx.restore();

  ctx.fillStyle = p.primary;
  ctx.font = 'bold 18px monospace';
  ctx.textAlign = 'left';
  ctx.fillText('BPM', 265, 632);

  // Tepová zóna podle reálného tepu z hodinek
  let zoneLabel = 'NO SIGNAL';
  if (state.bleConnected && state.heartRate > 0) {
    const hr = state.heartRate;
    if (hr < 115) zoneLabel = 'Z1 RECOVERY';
    else if (hr < 135) zoneLabel = 'Z2 AEROBIC';
    else if (hr < 155) zoneLabel = 'Z3 TEMPO';
    else if (hr < 172) zoneLabel = 'Z4 THRESHOLD';
    else zoneLabel = 'Z5 MAX EFFORT';
  }
  ctx.font = '14px monospace';
  ctx.fillStyle = p.accent;
  ctx.fillText(zoneLabel, 265, 656);

  // Reálný EKG průběh řízený skutečnými tepy z Garmin 965
  ctx.save();
  ctx.beginPath();
  ctx.strokeStyle = state.bleConnected ? '#34d399' : p.secondary;
  ctx.lineWidth = 2.5;

  const bpmForWave = (state.bleConnected && state.heartRate > 0) ? state.heartRate : 60;
  const freqHz = bpmForWave / 60;

  for (let i = 0; i < 304; i += 3) {
    const px = 118 + i;
    const phase = ((i * 0.015) - time * freqHz) % 1;
    const normPhase = phase < 0 ? phase + 1 : phase;
    let spike = 0;
    if (state.bleConnected && state.heartRate > 0) {
      // Realistický QRS komplex synchronizovaný s reálnou frekvencí hodinek
      if (normPhase > 0.45 && normPhase < 0.48) spike = -10;
      else if (normPhase >= 0.48 && normPhase < 0.52) spike = 38 * Math.sin(((normPhase - 0.48) / 0.04) * Math.PI);
      else if (normPhase >= 0.52 && normPhase < 0.55) spike = -14;
      else if (normPhase >= 0.62 && normPhase < 0.72) spike = 9 * Math.sin(((normPhase - 0.62) / 0.10) * Math.PI);
    }
    const py = 735 - spike;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();

  // --- 5. PRAVÝ PANEL: REÁLNÝ GYROSKOP A ORIENTACE HLAVY ---
  drawPanelFrame(HUD_W - 445, 200, 350, 290, '6DOF GYRO // ATTITUDE', p);
  const rx = HUD_W - 422;
  ctx.fillStyle = p.primary;
  ctx.font = 'bold 16px monospace';
  ctx.textAlign = 'left';
  ctx.fillText(`MODE: [ ${state.mode} ]`, rx, 268);

  ctx.font = '16px monospace';
  ctx.fillText(`AZIMUTH:   ${normHeading.toString().padStart(3, '0')}° (${cardDir})`, rx, 304);
  ctx.fillText(`PITCH:     ${state.pitchDeg >= 0 ? '+' : ''}${state.pitchDeg.toFixed(1)}°`, rx, 334);
  ctx.fillText(`ROLL:      ${state.rollDeg >= 0 ? '+' : ''}${state.rollDeg.toFixed(1)}°`, rx, 364);
  ctx.fillText(`GYRO RATE: ${state.angularVelDeg.toFixed(0)} °/s`, rx, 394);

  // Vizuální 3-osý gyroskopický bar-graf (Pitch / Roll / Yaw rate)
  const drawGyroBar = (label, val, maxVal, barY) => {
    ctx.fillStyle = p.secondary;
    ctx.fillRect(rx + 85, barY - 11, 210, 12);
    const norm = THREE.MathUtils.clamp(val / maxVal, -1, 1);
    const center = rx + 85 + 105;
    ctx.fillStyle = p.accent;
    if (norm >= 0) ctx.fillRect(center, barY - 11, norm * 105, 12);
    else ctx.fillRect(center + norm * 105, barY - 11, -norm * 105, 12);
    ctx.fillStyle = p.primary;
    ctx.font = '13px monospace';
    ctx.fillText(label, rx, barY);
  };
  drawGyroBar('GYRO X:', state.gyroRate.x, 4.0, 428);
  drawGyroBar('GYRO Y:', state.gyroRate.y, 4.0, 450);
  drawGyroBar('GYRO Z:', state.gyroRate.z, 4.0, 472);

  // --- 6. PRAVÝ SPODNÍ PANEL: J.A.R.V.I.S. DIAGNOSTICS ---
  drawPanelFrame(HUD_W - 445, 520, 350, 280, 'J.A.R.V.I.S. TELEMETRY', p);
  ctx.font = '14.5px monospace';
  const rrText = state.rrIntervals.length > 0 ? `${Math.round(state.rrIntervals[0])} ms` : 'N/A';
  const logs = [
    '> WEBXR 6DOF TRACKING: ACTIVE',
    `> COMPASS: ${state.compassSource}`,
    `> GARMIN R-R INTERVAL: ${rrText}`,
    '> SQUEEZE / [C]: CALIBRATE NORTH',
    state.targetLocked ? '> ALERT: TARGET LOCKED' : '> PERIMETER STATUS: CLEAR'
  ];
  logs.forEach((line, idx) => {
    ctx.fillStyle = (idx === 4 && state.targetLocked) ? '#ef4444' : p.primary;
    ctx.fillText(line, rx, 585 + idx * 36);
  });

  // --- 7. REŽIM SCAN ---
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

// --- HLAVNÍ ANIMAČNÍ SMYČKA + VÝPOČET REÁLNÉHO GYROSKOPU A KOMPASU ---
const clock = new THREE.Clock();
const targetCamPos = new THREE.Vector3();
const targetCamQuat = new THREE.Quaternion();
const prevCamQuat = new THREE.Quaternion();
const deltaQuat = new THREE.Quaternion();
const euler = new THREE.Euler(0, 0, 0, 'YXZ');
const deltaEuler = new THREE.Euler(0, 0, 0, 'YXZ');
let firstFrame = true;

renderer.setAnimationLoop(() => {
  const dt = Math.max(0.001, Math.min(clock.getDelta(), 0.1));
  const elapsed = clock.getElapsedTime();

  if (state.bootProgress < 1) {
    state.bootProgress = Math.min(1, state.bootProgress + dt * 0.75);
  }

  if (state.pulseActive > 0) {
    state.pulseActive = Math.max(0, state.pulseActive - dt * 2.5);
  }

  if (state.beatPulse > 0) {
    state.beatPulse = Math.max(0, state.beatPulse - dt * 3.5);
  }

  if (!renderer.xr.isPresenting) {
    camera.rotation.order = 'YXZ';
    camera.rotation.y = simYaw;
    camera.rotation.x = simPitch;
  }

  // Získání reálných 6DoF dat z IMU / gyroskopu helmy Quest 2
  const xrCam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  xrCam.getWorldPosition(targetCamPos);
  xrCam.getWorldQuaternion(targetCamQuat);

  // Plynulé sledování hlavy (Head-locked s realistickou setrvačností helmy)
  hudAnchor.position.copy(targetCamPos);
  hudAnchor.quaternion.slerp(targetCamQuat, 1 - Math.exp(-18 * dt));

  // Výpočet reálné úhlové rychlosti (Gyro Rate v rad/s a °/s) z rozdílu kvaternionů
  if (!firstFrame) {
    deltaQuat.copy(prevCamQuat).invert().multiply(targetCamQuat);
    deltaEuler.setFromQuaternion(deltaQuat, 'YXZ');
    state.gyroRate.x = deltaEuler.x / dt;
    state.gyroRate.y = deltaEuler.y / dt;
    state.gyroRate.z = deltaEuler.z / dt;
    const totalRadPerSec = Math.hypot(state.gyroRate.x, state.gyroRate.y, state.gyroRate.z);
    state.angularVelDeg = THREE.MathUtils.radToDeg(totalRadPerSec);
  }
  prevCamQuat.copy(targetCamQuat);
  firstFrame = false;

  // Převod kvaternionu hlavy na Eulerovy úhly (Azimuth, Pitch, Roll)
  euler.setFromQuaternion(targetCamQuat, 'YXZ');
  state.rawYawDeg = -THREE.MathUtils.radToDeg(euler.y);
  state.pitch = euler.x;
  state.roll = euler.z;
  state.pitchDeg = THREE.MathUtils.radToDeg(euler.x);
  state.rollDeg = THREE.MathUtils.radToDeg(euler.z);

  // Výsledný azimut kompasu: buď z hardwarového magnetometru, nebo z 6DoF gyroskopu + kalibrace Severu
  if (state.magHeading !== null) {
    state.heading = state.magHeading;
  } else {
    state.heading = (state.rawYawDeg + state.northOffsetDeg + 360) % 360;
  }

  if (vrEnvironment.visible) {
    spatialTarget.rotation.y += dt * 0.8;
    spatialTarget.rotation.x += dt * 0.4;
  }

  renderHudCanvas(elapsed);
  renderer.render(scene, camera);
});
