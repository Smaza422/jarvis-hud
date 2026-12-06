import * as THREE from 'three';

const MODES = ['RECON', 'COMBAT', 'FLIGHT', 'SCAN'];
const PALETTES = {
  RECON:  { primary: '#38bdf8', secondary: '#0284c7', accent: '#e0f2fe', bg: 'rgba(10, 22, 36, 0.24)' },
  COMBAT: { primary: '#f59e0b', secondary: '#b45309', accent: '#fef3c7', bg: 'rgba(36, 20, 10, 0.26)' },
  FLIGHT: { primary: '#34d399', secondary: '#059669', accent: '#d1fae5', bg: 'rgba(10, 32, 24, 0.24)' },
  SCAN:   { primary: '#a78bfa', secondary: '#6d28d9', accent: '#ede9fe', bg: 'rgba(24, 16, 42, 0.25)' }
};

const STORAGE_KEY_API = 'mark7_gemini_api_key';
const STORAGE_KEY_MODEL = 'mark7_gemini_model_v36';

const state = {
  modeIndex: 0,
  get mode() { return MODES[this.modeIndex]; },
  get palette() { return Object.assign({}, PALETTES[this.mode], this.theme); },
  bootProgress: 0,
  arcPower: 98.4,
  suitIntegrity: 100,

  heading: 0,
  rawYawDeg: 0,
  northOffsetDeg: 0,
  magHeading: null,
  compassSource: '6DoF IMU',
  pitch: 0,
  roll: 0,
  pitchDeg: 0,
  rollDeg: 0,
  angularVelDeg: 0,
  gyroRate: { x: 0, y: 0, z: 0 },

  bleConnected: false,
  bleDeviceName: '',
  heartRate: 0,
  rrIntervals: [],
  beatPulse: 0,

  micGranted: false,
  apiKey: localStorage.getItem(STORAGE_KEY_API) || '',
  model: localStorage.getItem(STORAGE_KEY_MODEL) || 'gemini-3.5-flash-lite',
  jarvisStatus: 'STANDBY',
  jarvisUserTranscript: '',
  jarvisResponse: 'Systémy připraveny. Zkuste příkaz: show me yellow circle / clear everything.',
  chatHistory: [],

  targetLocked: false,
  pulseActive: 0,
  isVRMode: false,

  custom: [],   // prvky přidané příkazem (kruhy, text…)
  layers: { frame: true, compass: true, reticle: true, reactor: true, biometrics: true, gyro: true, tactical: true, jarvis: true },
  layerFx: {},  // průhlednost / posun / měřítko jednotlivých částí HUDu
  theme: {},    // přepsané barvy celého HUDu
  rules: [],    // pravidla "když tep > 160, pak …"
  battery: null, charging: false,
  toast: null
};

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
  playMicStart() {
    this.init();
    this.playTone(580, 'sine', 0.09, 0.09, 920);
  }
  playBleConnected() {
    this.init();
    this.playTone(660, 'sine', 0.1, 0.08);
    setTimeout(() => this.playTone(990, 'sine', 0.15, 0.08), 110);
  }
}
const audio = new HudAudio();

// --- MIKROFON (getUserMedia jen pro povolení/nahrávání; stream se hned uvolňuje) ---
const micStatusEl = document.getElementById('mic-status');
const btnRequestMic = document.getElementById('btn-request-mic');

function setMicGranted(on, label) {
  state.micGranted = on;
  micStatusEl.classList.toggle('connected', on);
  if (label) micStatusEl.textContent = label;
  if (on) btnRequestMic.textContent = 'MIKROFON POVOLEN ✓';
}

function openMicStream() {
  if (!navigator.mediaDevices?.getUserMedia) {
    return Promise.reject(Object.assign(new Error('no getUserMedia'), { name: 'NoApi' }));
  }
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  });
}

async function requestMicrophonePermission() {
  try {
    micStatusEl.textContent = 'ŽÁDÁM O POVOLENÍ...';
    const stream = await openMicStream();
    stream.getTracks().forEach(t => t.stop()); // povolení zůstává, mikrofon se nepřidržuje
    setMicGranted(true, 'POVOLENO (ONLINE)');
    state.jarvisStatus = 'STANDBY';
    state.jarvisResponse = 'Mikrofon povolen, pane. Stiskněte [V] nebo tlačítko A/X a mluvte.';
    audio.playMicStart();
  } catch (err) {
    console.error('getUserMedia error:', err);
    setMicGranted(false);
    const map = {
      NoApi: ['NEDOSTUPNÉ (HTTPS?)', 'Prohlížeč neumožňuje přístup k mikrofonu (vyžadováno HTTPS).'],
      NotAllowedError: ['ZAMÍTNUTO / BLOKOVÁNO', 'Přístup k mikrofonu byl zamítnut. Povolte mikrofon u adresního řádku a klikněte znovu.'],
      PermissionDeniedError: ['ZAMÍTNUTO / BLOKOVÁNO', 'Přístup k mikrofonu byl zamítnut. Povolte mikrofon u adresního řádku a klikněte znovu.'],
      NotFoundError: ['ŽÁDNÝ MIKROFON', 'Zařízení nenašlo žádný mikrofon.']
    };
    const [label, msg] = map[err.name] || ['CHYBA MIKROFONU', `Chyba mikrofonu: ${err.message}`];
    micStatusEl.textContent = label;
    state.jarvisResponse = msg;
    state.jarvisStatus = 'ERROR';
  }
}

btnRequestMic.addEventListener('click', requestMicrophonePermission);

async function checkInitialMicPermission() {
  try {
    const res = await navigator.permissions?.query({ name: 'microphone' });
    if (!res) return;
    const apply = () => {
      if (res.state === 'granted') setMicGranted(true, 'POVOLENO (ONLINE)');
      else if (res.state === 'denied') setMicGranted(false, 'ZABLOKOVÁNO');
    };
    apply();
    res.onchange = apply;
  } catch (e) {}
}
checkInitialMicPermission();

// --- SPRÁVA API KLÍČE ---
const apiKeyInput = document.getElementById('gemini-api-key');
const modelSelect = document.getElementById('gemini-model');
const btnSaveApi = document.getElementById('btn-save-api');

function getActiveApiKey() {
  const typed = apiKeyInput.value.trim();
  if (typed) {
    state.apiKey = typed;
    localStorage.setItem(STORAGE_KEY_API, typed);
  }
  return state.apiKey;
}

function getActiveModel() {
  const sel = modelSelect.value;
  if (sel) {
    state.model = sel;
    localStorage.setItem(STORAGE_KEY_MODEL, sel);
  }
  return state.model;
}

function refreshApiStatusUI() {
  if (state.apiKey) apiKeyInput.value = state.apiKey;
  if (state.model) {
    const exists = Array.from(modelSelect.options).some(o => o.value === state.model);
    if (!exists && state.model) {
      const opt = document.createElement('option');
      opt.value = state.model;
      opt.textContent = state.model;
      modelSelect.appendChild(opt);
    }
    modelSelect.value = state.model;
  }
}
refreshApiStatusUI();

apiKeyInput.addEventListener('input', () => {
  state.apiKey = apiKeyInput.value.trim();
  localStorage.setItem(STORAGE_KEY_API, state.apiKey);
});

modelSelect.addEventListener('change', () => {
  state.model = modelSelect.value;
  localStorage.setItem(STORAGE_KEY_MODEL, state.model);
});

btnSaveApi.addEventListener('click', () => {
  getActiveApiKey();
  getActiveModel();
  audio.playModeSwitch();
});

// --- HUD PŘÍKAZY (lokální parser EN/CZ s tolerancí překlepů + Gemini jako záloha) ---
// [název, hex, české tvary slova (bez diakritiky), český popisek]
const COLOR_TABLE = [
  ['red', '#ef4444', 'cerveny cervena cervene', 'červená'], ['crimson', '#dc143c', 'karminovy karminova', 'karmínová'],
  ['orange', '#f97316', 'oranzovy oranzova oranzove', 'oranžová'], ['amber', '#f59e0b', 'jantarovy jantarova', 'jantarová'],
  ['gold', '#fbbf24', 'zlaty zlata zlate', 'zlatá'], ['yellow', '#facc15', 'zluty zluta zlute', 'žlutá'],
  ['lime', '#84cc16', 'limetkovy limetkova', 'limetková'], ['green', '#22c55e', 'zeleny zelena zelene', 'zelená'],
  ['emerald', '#10b981', 'smaragdovy smaragdova', 'smaragdová'], ['mint', '#6ee7b7', 'matovy matova', 'mátová'],
  ['teal', '#14b8a6', '', 'modrozelená'], ['cyan', '#22d3ee', 'azurovy azurova', 'azurová'],
  ['turquoise', '#2dd4bf', 'tyrkysovy tyrkysova', 'tyrkysová'], ['sky', '#38bdf8', 'nebesky nebeska', 'nebeská'],
  ['blue', '#3b82f6', 'modry modra modre', 'modrá'], ['navy', '#1e3a8a', 'namornicky namornicka', 'námořnická'],
  ['indigo', '#6366f1', 'indigovy indigova', 'indigová'], ['violet', '#8b5cf6', 'violovy violova', 'violová'],
  ['purple', '#a855f7', 'fialovy fialova fialove', 'fialová'], ['magenta', '#d946ef', 'purpurovy purpurova', 'purpurová'],
  ['pink', '#ec4899', 'ruzovy ruzova ruzove', 'růžová'], ['rose', '#fb7185', '', 'růžová'],
  ['brown', '#a16207', 'hnedy hneda hnede', 'hnědá'], ['beige', '#d6c6a8', 'bezovy bezova', 'béžová'],
  ['white', '#f8fafc', 'bily bila bile', 'bílá'], ['silver', '#cbd5e1', 'stribrny stribrna', 'stříbrná'],
  ['gray', '#94a3b8', 'sedy seda sede', 'šedá'], ['black', '#000000', 'cerny cerna cerne', 'černá']
];
const COLORS = Object.fromEntries(COLOR_TABLE.map(([n, h]) => [n, h]));
COLORS.grey = COLORS.gray;
const COLOR_CS = Object.fromEntries(COLOR_TABLE.map(([n, , , cs]) => [n, cs]));
const SHAPE_CS = {
  circle: 'kruh', ring: 'prstenec', square: 'čtverec', rectangle: 'obdélník', triangle: 'trojúhelník', line: 'čára', cross: 'kříž', diamond: 'kosočtverec', text: 'text',
  star: 'hvězda', ellipse: 'elipsa', ngon: 'mnohoúhelník', pentagon: 'pětiúhelník', hexagon: 'šestiúhelník', octagon: 'osmiúhelník', heart: 'srdce', arrow: 'šipka',
  chevron: 'chevron', crescent: 'půlměsíc', bolt: 'blesk', gear: 'ozubené kolo', spiral: 'spirála', wave: 'vlna', zigzag: 'cik-cak', arc: 'oblouk', pie: 'výseč',
  donut: 'prstenec plný', target: 'terč', crosshair: 'zaměřovač', brackets: 'rohové závorky', check: 'fajfka', xmark: 'křížek', trapezoid: 'lichoběžník',
  parallelogram: 'rovnoběžník', semicircle: 'půlkruh', droplet: 'kapka', shield: 'štít', cloud: 'mrak', grid: 'mřížka', roundrect: 'zaoblený obdélník', capsule: 'kapsle'
};
const LAYER_CS = { frame: 'rám', compass: 'kompas', reticle: 'zaměřovač', panels: 'panely', reactor: 'reaktor', biometrics: 'biometrie', gyro: 'gyro', tactical: 'taktické', jarvis: 'J.A.R.V.I.S. panel' };
const FILLERS = new Set('me the a an it this that to please jarvis one of and on in at by for is now just ten ta tu na do se si mi pls prosim hned jarvisi shape tvar object objekt element prvek hud screen obrazovka from into with my your then also znovu hele tak jo ano'.split(' '));
const FILLED = ['circle', 'square', 'rectangle', 'triangle', 'diamond', 'star', 'path', 'ellipse', 'ngon', 'pentagon', 'hexagon', 'octagon', 'heart', 'arrow', 'chevron', 'crescent', 'bolt', 'gear', 'pie', 'donut', 'trapezoid', 'parallelogram', 'semicircle', 'droplet', 'shield', 'cloud', 'roundrect', 'capsule'];
const SLOTS = [[0, 0], [0.4, 0], [-0.4, 0], [0, -0.4], [0, 0.4], [0.4, -0.35], [-0.4, -0.35], [0.4, 0.35], [-0.4, 0.35], [0.75, 0], [-0.75, 0]];
const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, jedna: 1, jeden: 1, dva: 2, dve: 2, tri: 3, ctyri: 4, pet: 5, sest: 6, sedm: 7, osm: 8, devet: 9 };
const LEX = {
  action: {
    clear: 'clear clean erase wipe cele cler smaz smazat vymaz vymazat vycisti vycistit',
    show: 'show draw add create display put place zobraz ukaz nakresli pridej vytvor dej',
    make: 'make udelej nastav',
    recolor: 'recolor paint color colour obarvi zmen change prebarvi',
    hide: 'hide disable skryj schovej vypni',
    remove: 'remove delete odstran odeber zrus',
    reset: 'reset',
    restore: 'restore obnov',
    undo: 'undo zpet',
    redo: 'redo opakuj',
    move: 'move shift presun posun',
    bigger: 'bigger larger enlarge zvetsi vetsi',
    smaller: 'smaller shrink zmensi mensi',
    blink: 'blink pulse flash blikej pulzuj',
    stop: 'stop steady prestan'
  },
  shape: {
    circle: 'circle kruh kolo kruzek disk dot tecka', ring: 'ring prstenec okruh', square: 'square ctverec box', rectangle: 'rectangle rect obdelnik',
    triangle: 'triangle trojuhelnik', line: 'line cara usecka', cross: 'cross plus kriz', star: 'star hvezda', diamond: 'diamond kosoctverec',
    ellipse: 'ellipse oval elipsa', pentagon: 'pentagon petiuhelnik', hexagon: 'hexagon sestiuhelnik', octagon: 'octagon osmiuhelnik', heart: 'heart srdce srdicko',
    arrow: 'arrow sipka', chevron: 'chevron', crescent: 'crescent moon mesic', bolt: 'bolt lightning blesk', gear: 'gear cog', spiral: 'spiral spirala', wave: 'wave vlna',
    arc: 'arc oblouk', pie: 'pie vysec', donut: 'donut', target: 'target terc', brackets: 'brackets bracket', check: 'checkmark fajfka', xmark: 'xmark',
    trapezoid: 'trapezoid lichobeznik', parallelogram: 'parallelogram rovnobeznik', semicircle: 'semicircle pulkruh', droplet: 'droplet drop kapka',
    shield: 'shield stit', cloud: 'cloud oblak', grid: 'grid mrizka', capsule: 'capsule pill kapsle'
  },
  color: {},
  shade: { light: 'light pale bright svetly svetla svetle svetlo', dark: 'dark deep tmavy tmava tmave tmavo' },
  layer: { compass: 'compass kompas', reticle: 'reticle crosshair zamerovac', panels: 'panels panel panely', reactor: 'reactor reaktor', biometrics: 'biometrics biometric tep', gyro: 'gyro attitude', tactical: 'tactical subsystems', jarvis: 'jarvis ai', frame: 'frame ram okraj' },
  pos: { left: 'left vlevo levy levou leva levo doleva', right: 'right vpravo pravy pravou prava pravo doprava', up: 'up top upper nahore horni nahoru vys vyse', down: 'down bottom lower dole dolni dolu nize', center: 'center centre middle stred uprostred' },
  size: { big: 'big large huge giant velky velka velke obri', small: 'small tiny little maly mala male' },
  all: { all: 'all everything every vse vsechno vsechny' },
  amt: { small: 'bit slightly trochu malinko kousek trosku lehce', big: 'lot far much hodne daleko' },
  fill: { fill: 'filled fill solid plny vyplneny', outline: 'outline hollow empty prazdny' }
};
COLOR_TABLE.forEach(([n, , cs]) => { LEX.color[n] = `${n} ${cs}`.trim(); });
LEX.color.gray += ' grey';
const LOOKUP = new Map();
for (const [kind, groups] of Object.entries(LEX)) {
  for (const [canon, words] of Object.entries(groups)) words.split(' ').forEach(w => LOOKUP.set(w, [kind, canon]));
}

const STEMS = [
  ['tyrkys', 'color', 'turquoise'], ['azur', 'color', 'cyan'], ['oranz', 'color', 'orange'], ['cerven', 'color', 'red'], ['zelen', 'color', 'green'],
  ['modr', 'color', 'blue'], ['zlut', 'color', 'yellow'], ['zlat', 'color', 'gold'], ['fial', 'color', 'purple'], ['ruzov', 'color', 'pink'], ['bil', 'color', 'white'],
  ['sed', 'color', 'gray'], ['cern', 'color', 'black'], ['stribr', 'color', 'silver'], ['karmin', 'color', 'crimson'], ['jantar', 'color', 'amber'], ['limet', 'color', 'lime'],
  ['smaragd', 'color', 'emerald'], ['matov', 'color', 'mint'], ['nebes', 'color', 'sky'], ['namorn', 'color', 'navy'], ['indig', 'color', 'indigo'], ['purpur', 'color', 'magenta'],
  ['sipk', 'shape', 'arrow'], ['srdic', 'shape', 'heart'], ['spiral', 'shape', 'spiral'], ['oblou', 'shape', 'arc'], ['mrizk', 'shape', 'grid'], ['lichobez', 'shape', 'trapezoid'],
  ['pulkruh', 'shape', 'semicircle'], ['kapk', 'shape', 'droplet'], ['petiuhel', 'shape', 'pentagon'], ['sestiuhel', 'shape', 'hexagon'], ['osmiuhel', 'shape', 'octagon'],
  ['elips', 'shape', 'ellipse'], ['ozuben', 'shape', 'gear'], ['mesic', 'shape', 'crescent'], ['blesk', 'shape', 'bolt'], ['fajfk', 'shape', 'check'], ['kapsl', 'shape', 'capsule'],
  ['trojuhel', 'shape', 'triangle'], ['kosoctver', 'shape', 'diamond'], ['obdeln', 'shape', 'rectangle'], ['ctver', 'shape', 'square'], ['prsten', 'shape', 'ring'],
  ['kruh', 'shape', 'circle'], ['hvezd', 'shape', 'star'], ['kriz', 'shape', 'cross'],
  ['nakresl', 'action', 'show'], ['zobraz', 'action', 'show'], ['pridej', 'action', 'show'], ['vytvor', 'action', 'show'], ['ukaz', 'action', 'show'],
  ['posun', 'action', 'move'], ['presun', 'action', 'move'], ['zvets', 'action', 'bigger'], ['zmens', 'action', 'smaller'],
  ['vymaz', 'action', 'clear'], ['smaz', 'action', 'clear'], ['vycist', 'action', 'clear'], ['odstran', 'action', 'remove'],
  ['schov', 'action', 'hide'], ['skryj', 'action', 'hide'], ['obarv', 'action', 'recolor'], ['prebarv', 'action', 'recolor'], ['zmen', 'action', 'recolor'],
  ['blink', 'action', 'blink'], ['blik', 'action', 'blink'], ['puls', 'action', 'blink']
];

function editDist(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// přesná shoda, jinak překlep/špatné rozpoznání řeči ("yollow" → yellow, "everithyng" → everything)
function lookup(t) {
  if (LOOKUP.has(t)) return LOOKUP.get(t);
  if (t.length < 4) return null;
  const st = STEMS.find(([stem]) => t.startsWith(stem));
  if (st) return [st[1], st[2]];
  const max = t.length >= 8 ? 2 : 1;
  let best = null, bd = max + 1;
  for (const [w, v] of LOOKUP) {
    if (w.length < 4) continue;
    const d = editDist(t, w, max);
    if (d < bd) { bd = d; best = v; }
  }
  return best;
}

function parseCommand(raw, strict = false) {
  const text = raw.trim();
  const norm = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const tags = { action: [], shape: [], color: [], layer: [], pos: [], size: [], all: [], fill: [], amt: [], shade: [] };
  let count = 1;
  const unknown = [];
  let pend = null; // světlá/tmavá platí pro nejbližší následující barvu
  for (const t of norm.split(/[^a-z0-9#]+/).filter(Boolean)) {
    if (/^#[0-9a-f]{6}$/.test(t)) { tags.color.push(t); continue; }
    if (/^\d+$/.test(t)) { count = Math.max(1, Math.min(9, +t)); continue; }
    if (NUM[t]) { count = NUM[t]; continue; }
    const h = lookup(t);
    if (h && h[0] === 'shade') { pend = h[1]; continue; }
    if (h && h[0] === 'color') { tags.color.push(pend ? shadeHex(COLORS[h[1]], pend) : h[1]); pend = null; }
    else if (h) tags[h[0]].push(h[1]);
    else if (!FILLERS.has(t)) unknown.push(t);
  }
  const has = (k) => tags[k].length > 0;
  const a = (n) => tags.action.includes(n);
  const colorKey = tags.color[tags.color.length - 1]; // nová/cílová barva = poslední
  const colors = tags.color.map(k => COLORS[k] || k);
  const col = colors.length ? colors[colors.length - 1] : null;
  const fromCol = colors.length > 1 ? colors[0] : null; // "oranžovou na modrou": z → na
  const smallAmt = tags.amt.includes('small') || tags.size.includes('small');
  const bigAmt = tags.amt.includes('big') || tags.size.includes('big');
  const colLabel = colorKey && COLOR_CS[colorKey] ? ` · ${COLOR_CS[colorKey]}` : '';
  const sel = { type: tags.shape[0] || null, color: col, all: has('all') };

  let px = null, py = null;
  if (tags.pos.includes('left')) px = -0.6;
  if (tags.pos.includes('right')) px = 0.6;
  if (tags.pos.includes('up')) py = -0.5;
  if (tags.pos.includes('down')) py = 0.5;
  if (tags.pos.includes('center') && px === null && py === null) { px = 0; py = 0; }
  if (px !== null && py === null) py = 0;
  if (py !== null && px === null) px = 0;

  const w = /(?:^|\s)(?:write|napis|napsat)\s+["“„]?(.+?)["”“]?\s*$/i.exec(text.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
  if (w) return { ops: [{ op: 'add', type: 'text', text: w[1], color: col, x: px, y: py }], msg: `Přidán text: ${w[1]}` };

  if (strict && unknown.length) return null; // něco neznámého (domek, raketa…) → rozhodne Gemini

  if (a('reset')) return { ops: [{ op: 'reset' }], msg: 'HUD obnoven do výchozího stavu.' };
  if (a('restore') || (a('show') && has('all') && !has('shape') && !has('layer'))) {
    return { ops: [{ op: 'restore' }], msg: 'Vše zobrazeno.' };
  }
  if (a('undo')) return { ops: [{ op: 'undo' }], msg: 'Vráceno zpět.' };
  if (a('redo')) return { ops: [{ op: 'redo' }], msg: 'Znovu provedeno.' };

  if (a('clear') || a('hide') || a('remove')) {
    if (has('layer')) {
      return { ops: tags.layer.map(name => ({ op: 'layer', name, on: false })), msg: `Skryto: ${tags.layer.map(l => LAYER_CS[l]).join(', ')}` };
    }
    if (has('shape') || has('color')) return { ops: [{ op: 'remove', ...sel }], msg: 'Odstraněno.' };
    if (a('remove') && !has('all')) return { ops: [{ op: 'undoLast' }], msg: 'Poslední prvek odebrán.' };
    return { ops: [{ op: 'clearAll' }], msg: 'Vše vymazáno.' };
  }
  if ((a('show') || a('make')) && has('layer') && !has('shape')) {
    return { ops: tags.layer.map(name => ({ op: 'layer', name, on: true })), msg: `Zobrazeno: ${tags.layer.map(l => LAYER_CS[l]).join(', ')}` };
  }

  const twoColors = colors.length > 1 && !a('show') && !has('layer');
  const isMod = a('move') || a('bigger') || a('smaller') || a('blink') || a('stop') || a('recolor') || twoColors || (a('make') && !has('shape'));
  if (isMod) {
    const set = {}, rel = {};
    const recolor = a('recolor') || a('make') || twoColors;
    if (col && recolor) { set.color = col; sel.color = fromCol; }
    if (a('bigger')) rel.scale = smallAmt ? 1.15 : bigAmt ? 1.8 : 1.4;
    else if (a('smaller')) rel.scale = smallAmt ? 0.87 : bigAmt ? 0.5 : 0.7;
    else if ((a('make') || a('recolor')) && has('size')) rel.scale = tags.size[0] === 'big' ? 1.5 : 0.65;
    if (a('blink')) set.blink = true;
    if (a('stop')) set.blink = false;
    if (a('move')) {
      const step = smallAmt ? 0.1 : bigAmt ? 0.5 : 0.25;
      if (tags.pos.includes('left')) rel.dx = -step;
      if (tags.pos.includes('right')) rel.dx = step;
      if (tags.pos.includes('up')) rel.dy = -step;
      if (tags.pos.includes('down')) rel.dy = step;
      if (tags.pos.includes('center')) { set.x = 0; set.y = 0; }
    }
    if (!Object.keys(set).length && !Object.keys(rel).length) return null; // např. posun bez směru → Gemini
    return { ops: [{ op: 'modify', sel, set, rel }], msg: 'Upraveno.' };
  }

  if (has('shape') || (has('color') && (a('show') || a('make')))) {
    const type = tags.shape[0] || 'circle';
    const size = has('size') ? (tags.size[0] === 'big' ? 1.8 : 0.55) : 1;
    const fill = tags.fill.includes('outline') ? false : tags.fill.includes('fill') ? true : FILLED.includes(type);
    const ops = [];
    for (let i = 0; i < count; i++) {
      const o = { op: 'add', type, color: col, fill, size, x: px, y: py };
      if (count > 1) { o.x = (px ?? 0) + (i - (count - 1) / 2) * 0.3 * Math.max(1, size); o.y = py ?? 0; }
      ops.push(o);
    }
    return { ops, msg: `Přidáno: ${count > 1 ? count + '× ' : ''}${SHAPE_CS[type]}${colLabel}` };
  }
  if (has('all') && !has('action')) return { ops: [{ op: 'clearAll' }], msg: 'Vše vymazáno.' };
  return null;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(+v);

// ---- barvy: názvy z tabulky, libovolný CSS název (140+), #rgb, rgb(), hsl(), "light blue" ----
const _cc = (() => { try { return document.createElement('canvas').getContext('2d'); } catch (e) { return null; } })();
function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
const rgbToHex = (r, g, b) => '#' + [r, g, b].map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
function mixHex(a, b, t) { const A = hexToRgb(a), B = hexToRgb(b); return rgbToHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t); }
function shadeHex(hex, mode) { return mixHex(hex, mode === 'dark' ? '#000000' : '#ffffff', 0.4); }
function hueShift(hex, deg) {
  const [r, g, b] = hexToRgb(hex).map(v => v / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return hex;
  const sat = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (((h * 60 + deg) % 360) + 360) % 360 / 360;
  const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat, p = 2 * l - q;
  const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return rgbToHex(f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255);
}
function cssToHex(str) { // prohlížeč sám přeloží jakýkoliv platný CSS zápis barvy
  if (!_cc) return undefined;
  _cc.fillStyle = '#000001'; _cc.fillStyle = str; const a = _cc.fillStyle;
  _cc.fillStyle = '#000002'; _cc.fillStyle = str; const b = _cc.fillStyle;
  if (a !== b) return undefined; // neplatná barva → zůstal sentinel
  if (/^#[0-9a-f]{6}$/i.test(a)) return a.toLowerCase();
  const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(a);
  return m ? rgbToHex(+m[1], +m[2], +m[3]) : undefined;
}
function toHex(c) {
  if (c === undefined || c === null || c === '') return undefined;
  const s = String(c).trim().toLowerCase();
  if (COLORS[s]) return COLORS[s];
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  const css = cssToHex(s); // nejdřív platný CSS název (lightblue, darkgreen, deepskyblue…), až pak odstíny
  if (css) return css;
  const m = /^(light|dark|pale|bright|deep)[ -]*([a-z]+)$/.exec(s);
  if (m) { const base = toHex(m[2]); if (base) return shadeHex(base, m[1] === 'dark' || m[1] === 'deep' ? 'dark' : 'light'); }
  return undefined;
}
const hexOf = (c) => toHex(c) || c;
const THEME_PRESETS = {
  ironman: { primary: '#f59e0b', secondary: '#b91c1c', accent: '#fde68a' }, matrix: { primary: '#22c55e', secondary: '#15803d', accent: '#bbf7d0' },
  ice: { primary: '#7dd3fc', secondary: '#0369a1', accent: '#f0f9ff' }, sunset: { primary: '#fb7185', secondary: '#c2410c', accent: '#fed7aa' },
  cyberpunk: { primary: '#d946ef', secondary: '#0891b2', accent: '#67e8f9' }, mono: { primary: '#e5e7eb', secondary: '#6b7280', accent: '#ffffff' },
  blood: { primary: '#ef4444', secondary: '#7f1d1d', accent: '#fecaca' }, gold: { primary: '#fbbf24', secondary: '#92400e', accent: '#fef3c7' },
  ocean: { primary: '#2dd4bf', secondary: '#0e7490', accent: '#ccfbf1' }, royal: { primary: '#a78bfa', secondary: '#4338ca', accent: '#ede9fe' }
};

// ---- tvary: generátory cest v souřadnicích -50..50 ----
const f1 = (v) => Math.round(v * 10) / 10;
const polyD = (n, rot = -90, inner = 0) => {
  const k = inner ? n * 2 : n, pts = [];
  for (let i = 0; i < k; i++) {
    const a = (rot + i * 360 / k) * Math.PI / 180, r = inner && i % 2 ? 50 * inner : 50;
    pts.push(`${f1(Math.cos(a) * r)} ${f1(Math.sin(a) * r)}`);
  }
  return 'M' + pts.join(' L') + ' Z';
};
const circleD = (r) => `M${-r} 0 A${r} ${r} 0 1 0 ${r} 0 A${r} ${r} 0 1 0 ${-r} 0 Z`;
function arcD(e, pie) {
  const st = isNum(e.start) ? +e.start : 0, en = isNum(e.end) ? +e.end : 270;
  let sw = clamp(en - st, -359.9, 359.9);
  if (Math.abs(sw) < 0.1) sw = 0.1;
  const pt = (deg) => `${f1(Math.cos(deg * Math.PI / 180) * 50)} ${f1(Math.sin(deg * Math.PI / 180) * 50)}`;
  return `${pie ? 'M0 0 L' : 'M'}${pt(st)} A50 50 0 ${Math.abs(sw) > 180 ? 1 : 0} ${sw > 0 ? 1 : 0} ${pt(st + sw)}${pie ? ' Z' : ''}`;
}
const rrectD = (rad) => { const r = f1(clamp(rad, 0, 1) * 50), a = f1(50 - r); return `M${-a} -50 L${a} -50 A${r} ${r} 0 0 1 50 ${-a} L50 ${a} A${r} ${r} 0 0 1 ${a} 50 L${-a} 50 A${r} ${r} 0 0 1 -50 ${a} L-50 ${-a} A${r} ${r} 0 0 1 ${-a} -50 Z`; };
const GEN = {
  ellipse: () => circleD(50),
  pentagon: () => polyD(5), hexagon: () => polyD(6, 0), octagon: () => polyD(8, -22.5),
  ngon: (e) => polyD(clamp(Math.round(e.sides || 5), 3, 24)),
  star: (e) => polyD(clamp(Math.round(e.sides || 5), 3, 24), -90, isNum(e.inner) ? clamp(+e.inner, 0.1, 0.9) : 0.45),
  heart: () => 'M0 45 C-55 5 -50 -35 -25 -38 C-10 -40 0 -30 0 -22 C0 -30 10 -40 25 -38 C50 -35 55 5 0 45 Z',
  arrow: () => 'M-50 -12 L10 -12 L10 -35 L50 0 L10 35 L10 12 L-50 12 Z',
  chevron: () => 'M-35 -45 L-10 -45 L35 0 L-10 45 L-35 45 L10 0 Z',
  crescent: () => 'M29.4 -40.4 A50 50 0 1 0 29.4 40.4 A42 42 0 1 1 29.4 -40.4 Z', // vnější kruh r50 minus kruh r42 posunutý o 18 doprava
  bolt: () => 'M10 -50 L-25 5 L-2 5 L-12 50 L28 -8 L5 -8 Z',
  gear: (e) => {
    const n = clamp(Math.round(e.sides || 8), 4, 16), st = 360 / n, pts = [];
    for (let i = 0; i < n; i++) {
      for (const [da, r] of [[-0.2, 38], [-0.12, 50], [0.12, 50], [0.2, 38]]) {
        const a = (i + da) * st * Math.PI / 180;
        pts.push(`${f1(Math.cos(a) * r)} ${f1(Math.sin(a) * r)}`);
      }
    }
    return 'M' + pts.join(' L') + ' Z ' + circleD(16);
  },
  spiral: () => { let d = ''; for (let i = 0; i <= 90; i++) { const t = i / 90 * 4 * Math.PI, r = 50 * i / 90; d += `${i ? ' L' : 'M'}${f1(Math.cos(t) * r)} ${f1(Math.sin(t) * r)}`; } return d; },
  wave: () => { let d = ''; for (let i = 0; i <= 40; i++) { const x = -50 + i * 2.5; d += `${i ? ' L' : 'M'}${x} ${f1(Math.sin(x / 50 * Math.PI * 3) * 18)}`; } return d; },
  zigzag: () => 'M-50 15 L-33 -15 L-17 15 L0 -15 L17 15 L33 -15 L50 15',
  arc: (e) => arcD(e, false), pie: (e) => arcD(e, true),
  donut: (e) => circleD(50) + ' ' + circleD(f1(50 * clamp(isNum(e.inner) ? +e.inner : 0.6, 0.1, 0.9))),
  target: () => circleD(50) + ' ' + circleD(30) + ' ' + circleD(10),
  crosshair: () => circleD(28) + ' M-50 0 L-28 0 M28 0 L50 0 M0 -50 L0 -28 M0 28 L0 50',
  brackets: () => 'M-50 -25 L-50 -50 L-25 -50 M25 -50 L50 -50 L50 -25 M50 25 L50 50 L25 50 M-25 50 L-50 50 L-50 25',
  check: () => 'M-38 5 L-12 30 L38 -28', xmark: () => 'M-35 -35 L35 35 M35 -35 L-35 35',
  trapezoid: () => 'M-30 -30 L30 -30 L50 30 L-50 30 Z', parallelogram: () => 'M-30 -30 L50 -30 L30 30 L-50 30 Z',
  semicircle: () => 'M-50 25 A50 50 0 0 1 50 25 Z',
  droplet: () => 'M0 -50 C25 -15 40 5 40 20 A40 40 0 0 1 -40 20 C-40 5 -25 -15 0 -50 Z',
  shield: () => 'M0 -50 L40 -35 L40 5 C40 30 15 45 0 52 C-15 45 -40 30 -40 5 L-40 -35 Z',
  cloud: () => 'M-28 28 A20 20 0 0 1 -30 -8 A26 26 0 0 1 18 -22 A24 24 0 0 1 36 28 Z',
  grid: () => 'M-50 -50 L50 -50 L50 50 L-50 50 Z M-50 -17 L50 -17 M-50 17 L50 17 M-17 -50 L-17 50 M17 -50 L17 50',
  roundrect: (e) => rrectD(isNum(e.radius) ? +e.radius : 0.3), capsule: () => rrectD(0.5)
};
const OUTLINE_ONLY = ['spiral', 'wave', 'zigzag', 'arc', 'target', 'crosshair', 'brackets', 'check', 'xmark', 'grid'];
const ALL_TYPES = [...new Set(Object.keys(SHAPE_CS).concat(Object.keys(GEN), 'path', 'polygon'))];
const SOURCES = ['heading', 'pitch', 'roll', 'hr', 'seconds', 'battery', 'second', 'minute', 'hour'];
const BIND_PROPS = ['x', 'y', 'size', 'rotation', 'opacity', 'start', 'end', 'aspect', 'glow'];
const LAYER_GROUPS = { panels: ['reactor', 'biometrics', 'gyro', 'tactical'] };
Object.keys(state.layers).forEach(k => { state.layerFx[k] = { a: 1, dx: 0, dy: 0, s: 1 }; });

const matchEl = (e, sel) => (!sel.type || e.type === sel.type) && (!sel.color || e.color === sel.color) &&
  (!sel.name || e.name === sel.name) && (!sel.tag || e.tag === sel.tag) && (!sel.id || e.id === sel.id);

// bez upřesnění = poslední prvek; all = všechny (odpovídající) prvky
function selectTargets(sel0) {
  const sel = { ...(sel0 || {}) };
  if (sel.color) sel.color = hexOf(sel.color);
  const any = sel.type || sel.color || sel.name || sel.tag || sel.id;
  if (sel.all) return any ? state.custom.filter(e => matchEl(e, sel)) : state.custom.slice();
  if (!any) return state.custom.slice(-1);
  return state.custom.filter(e => matchEl(e, sel));
}

// jediné místo, kde se hodnoty od AI/parseru čistí a omezují
function cleanProps(o) {
  const r = {};
  const num = (v, lo, hi) => (isNum(v) ? clamp(+v, lo, hi) : undefined);
  if (ALL_TYPES.includes(o.type)) r.type = o.type;
  if (Array.isArray(o.points) && o.points.length >= 2) {
    r.d = 'M' + o.points.slice(0, 60).map(q => `${clamp(+q[0] || 0, -1, 1) * 50} ${clamp(+q[1] || 0, -1, 1) * 50}`).join(' L') + ' Z';
    r.type = 'path';
  }
  if (typeof o.d === 'string') { r.d = o.d.replace(/[^MmLlHhVvCcSsQqTtAaZz0-9eE.,\s-]/g, '').slice(0, 3000); r.type = 'path'; }
  const c = toHex(o.color); if (c) r.color = c;
  const st = toHex(o.stroke); if (st) r.stroke = st;
  for (const [k, lo, hi] of [['x', -1.2, 1.2], ['y', -1.2, 1.2], ['size', 0.05, 6], ['rotation', -3600, 3600], ['opacity', 0, 1], ['glow', 0, 80],
    ['strokeWidth', 0, 40], ['z', -100, 100], ['aspect', 0.1, 8], ['inner', 0.1, 0.9], ['radius', 0, 1], ['start', -720, 720], ['end', -720, 720], ['dash', 0, 60]]) {
    const v = num(o[k], lo, hi); if (v !== undefined) r[k] = v;
  }
  if (isNum(o.sides)) r.sides = clamp(Math.round(+o.sides), 3, 24);
  if (o.fill !== undefined) r.fill = !!o.fill;
  if (o.blink !== undefined) r.blink = !!o.blink;
  if (o.bold !== undefined) r.bold = !!o.bold;
  if (['lighter', 'screen', 'multiply', 'overlay', 'difference', 'source-over'].includes(o.blend)) r.blend = o.blend;
  if (['mono', 'sans', 'serif', 'display'].includes(o.font)) r.font = o.font;
  if (['left', 'center', 'right'].includes(o.align)) r.align = o.align;
  if (o.text !== undefined && o.text !== null) r.text = String(o.text).slice(0, 80);
  if (o.name) r.name = String(o.name).slice(0, 30);
  if (o.tag) r.tag = String(o.tag).slice(0, 30);
  if (o.gradient === null || o.gradient === false) r.gradient = null;
  else if (o.gradient && typeof o.gradient === 'object') {
    const to = toHex(o.gradient.to);
    if (to) r.gradient = { to, angle: isNum(o.gradient.angle) ? clamp(+o.gradient.angle, -360, 360) : 0, radial: !!o.gradient.radial };
  }
  if (o.anim && typeof o.anim === 'object') {
    r.anim = { spin: num(o.anim.spin, -720, 720), pulse: num(o.anim.pulse, 0, 1), speed: num(o.anim.speed, 0.1, 20), orbit: num(o.anim.orbit, 0, 1.5), hue: num(o.anim.hue, -720, 720), flow: num(o.anim.flow, -20, 20) };
  }
  if (Array.isArray(o.bind)) {
    r.bind = o.bind.slice(0, 8)
      .filter(b => b && BIND_PROPS.includes(b.prop) && SOURCES.includes(b.source))
      .map(b => ({ prop: b.prop, source: b.source, scale: isNum(b.scale) ? +b.scale : 1, offset: isNum(b.offset) ? +b.offset : 0 }));
  }
  return r;
}

function cleanEl(o) {
  const r = cleanProps(o);
  const type = r.type || 'circle';
  let { x, y } = r;
  if (x === undefined || y === undefined) { // volné místo
    const slot = SLOTS.find(([sx, sy]) => !state.custom.some(e => Math.hypot(e.x - sx, e.y - sy) < 0.15)) || SLOTS[0];
    if (x === undefined) x = slot[0];
    if (y === undefined) y = slot[1];
  }
  return Object.assign({
    id: Math.random().toString(36).slice(2, 8), color: state.palette.primary, size: 1,
    fill: FILLED.includes(type), text: 'JARVIS', blink: false, t0: performance.now() / 1000
  }, r, { type, x, y });
}

function cleanRule(o) {
  const w = o.when || {};
  if (!SOURCES.includes(w.source) || !isNum(w.value)) return null;
  const forbidden = ['rule', 'unrule', 'undo', 'redo', 'save', 'load'];
  const acts = (a) => (Array.isArray(a) ? a : []).filter(x => x && typeof x === 'object' && !forbidden.includes(x.op)).slice(0, 12);
  return {
    name: String(o.name || 'rule').slice(0, 30),
    when: { source: w.source, cmp: ['gt', 'gte', 'lt', 'lte', 'between', 'eq'].includes(w.cmp) ? w.cmp : 'gt', value: +w.value, value2: isNum(w.value2) ? +w.value2 : +w.value },
    then: acts(o.then), else: acts(o.else), active: null
  };
}

function telemetry(time) {
  const d = new Date();
  const second = d.getSeconds() + d.getMilliseconds() / 1000, minute = d.getMinutes() + second / 60;
  return { heading: state.heading, pitch: state.pitchDeg, roll: state.rollDeg, hr: state.heartRate, seconds: time,
    battery: state.battery ?? 0, second, minute, hour: (d.getHours() % 12) + minute / 60 };
}

// pravidla se vyhodnocují průběžně; akce se provedou jen při změně splnění podmínky
function evalRules(tel) {
  for (const r of state.rules) {
    const w = r.when, v = tel[w.source];
    if (w.source === 'hr' && !(state.bleConnected && state.heartRate > 0)) continue; // bez signálu nevyhodnocovat
    if (w.source === 'battery' && state.battery == null) continue;
    const cond = w.cmp === 'gt' ? v > w.value : w.cmp === 'gte' ? v >= w.value : w.cmp === 'lt' ? v < w.value : w.cmp === 'lte' ? v <= w.value
      : w.cmp === 'between' ? v >= w.value && v <= w.value2 : Math.abs(v - w.value) < 0.5;
    if (r.active !== cond) { r.active = cond; applyOps(cond ? r.then : r.else, { silent: true }); }
  }
}

// ---- historie (undo/redo), uložené scény ----
const hist = [], redoStack = [];
let lastOpErrors = [];
const snapshot = () => JSON.stringify({ custom: state.custom, layers: state.layers, layerFx: state.layerFx, theme: state.theme, rules: state.rules.map(({ active, ...r }) => r) });
function restoreSnapshot(js, withLayers = true) {
  const o = JSON.parse(js);
  state.custom = (o.custom || []).slice(0, 150).map(e => ({ ...e, t0: -10 }));
  if (withLayers) Object.keys(state.layers).forEach(k => { if (o.layers && k in o.layers) state.layers[k] = !!o.layers[k]; });
  Object.keys(state.layerFx).forEach(k => Object.assign(state.layerFx[k], (o.layerFx || {})[k]));
  state.theme = o.theme || {};
  state.rules = (o.rules || []).slice(0, 20).map(r => ({ ...r, active: null }));
}
const resetFx = () => Object.keys(state.layerFx).forEach(k => Object.assign(state.layerFx[k], { a: 1, dx: 0, dy: 0, s: 1 }));
const persistScene = () => { try { localStorage.setItem('mark7_scene', snapshot()); } catch (e) {} };
const safeName = (n) => String(n || 'default').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20) || 'default';
const pushEl = (el) => { state.custom.push(el); while (state.custom.length > 150) state.custom.shift(); };

function applyOps(ops, opts = {}) {
  const silent = !!opts.silent;
  const before = silent ? null : snapshot();
  let n = 0, mut = false;
  if (!silent) lastOpErrors = [];
  (Array.isArray(ops) ? ops : []).forEach((o, i) => {
    if (!o || typeof o !== 'object') return;
    const err = (m) => { if (!silent) lastOpErrors.push(`op ${i + 1} (${o.op}): ${m}`); };
    switch (o.op) {
      case 'add': {
        const ex = o.name && state.custom.find(e => e.name === String(o.name).slice(0, 30)); // stejné jméno = úprava (idempotentní)
        if (ex) Object.assign(ex, cleanProps(o)); else pushEl(cleanEl(o));
        n++; mut = true; break;
      }
      case 'pattern': { // opakování prvku: line | grid | circle
        const tpl = o.template && typeof o.template === 'object' ? o.template : {};
        const cnt = clamp(Math.round(+o.count || 1), 1, 60), mode = o.mode || 'line';
        const x0 = isNum(o.x) ? +o.x : 0, y0 = isNum(o.y) ? +o.y : 0;
        for (let k = 0; k < cnt; k++) {
          let x = x0, y = y0, rot = +tpl.rotation || 0;
          if (mode === 'circle') {
            const R = isNum(o.radius) ? +o.radius : 0.5, a = ((isNum(o.startAngle) ? +o.startAngle : -90) + k * 360 / cnt) * Math.PI / 180;
            x = x0 + Math.cos(a) * R * 480 / 880; y = y0 + Math.sin(a) * R; // R v jednotkách osy y (kruh, ne elipsa)
            if (o.orient !== false) rot += a * 180 / Math.PI + 90;
          } else if (mode === 'grid') {
            const cols = clamp(Math.round(+o.cols || 4), 1, 20);
            x = x0 + (k % cols) * (isNum(o.dx) ? +o.dx : 0.2); y = y0 + Math.floor(k / cols) * (isNum(o.dy) ? +o.dy : 0.2);
          } else { x = x0 + k * (isNum(o.dx) ? +o.dx : 0.15); y = y0 + k * (isNum(o.dy) ? +o.dy : 0); }
          pushEl(cleanEl({ ...tpl, x, y, rotation: rot, name: tpl.name ? `${tpl.name}${k + 1}` : undefined, tag: tpl.tag || o.tag }));
          n++;
        }
        mut = true; break;
      }
      case 'clone': {
        const t = selectTargets(o.sel);
        if (!t.length) { err('nic nevybráno'); break; }
        const cnt = clamp(Math.round(+o.count || 1), 1, 30), rel = o.rel || {}, set = cleanProps(o.set || {});
        for (const e of t) {
          for (let k = 1; k <= cnt; k++) {
            const c = { ...JSON.parse(JSON.stringify(e)), id: Math.random().toString(36).slice(2, 8), t0: performance.now() / 1000, name: undefined };
            if (isNum(rel.dx)) c.x = clamp(e.x + k * +rel.dx, -1.2, 1.2);
            if (isNum(rel.dy)) c.y = clamp(e.y + k * +rel.dy, -1.2, 1.2);
            if (isNum(rel.scale)) c.size = clamp(e.size * Math.pow(+rel.scale, k), 0.05, 6);
            if (isNum(rel.rotate)) c.rotation = (e.rotation || 0) + k * +rel.rotate;
            pushEl(Object.assign(c, set)); n++;
          }
        }
        mut = true; break;
      }
      case 'remove': {
        const t = selectTargets(o.sel || o);
        if (!t.length) { err('nic nevybráno'); break; }
        state.custom = state.custom.filter(e => !t.includes(e));
        n += t.length; mut = true; break;
      }
      case 'modify': {
        const t = selectTargets(o.sel);
        if (!t.length) { err('nic nevybráno'); break; }
        const set = cleanProps(o.set || {}), rel = o.rel || {};
        for (const e of t) {
          Object.assign(e, set);
          if (set.gradient === null) delete e.gradient;
          if (isNum(rel.dx)) e.x = clamp(e.x + +rel.dx, -1.2, 1.2);
          if (isNum(rel.dy)) e.y = clamp(e.y + +rel.dy, -1.2, 1.2);
          if (isNum(rel.scale)) e.size = clamp(e.size * +rel.scale, 0.05, 6);
          if (isNum(rel.rotate)) e.rotation = (e.rotation || 0) + +rel.rotate;
          n++;
        }
        mut = true; break;
      }
      case 'undoLast': if (state.custom.pop()) { n++; mut = true; } break;
      case 'undo': { const sn = hist.pop(); if (sn) { redoStack.push(before); restoreSnapshot(sn); n++; } else err('není co vracet'); break; }
      case 'redo': { const sn = redoStack.pop(); if (sn) { hist.push(before); restoreSnapshot(sn); n++; } else err('není co opakovat'); break; }
      case 'clearAll':
        state.custom = [];
        Object.keys(state.layers).forEach(k => { state.layers[k] = false; });
        n++; mut = true; break;
      case 'restore':
        Object.keys(state.layers).forEach(k => { state.layers[k] = true; });
        resetFx(); n++; mut = true; break;
      case 'reset':
        state.custom = []; state.theme = {}; state.rules = [];
        Object.keys(state.layers).forEach(k => { state.layers[k] = true; });
        resetFx(); n++; mut = true; break;
      case 'layer': {
        let ok = false;
        for (const nm of (LAYER_GROUPS[o.name] || [o.name])) {
          if (!(nm in state.layers)) continue;
          ok = true;
          if (o.on !== undefined) state.layers[nm] = !!o.on;
          const f = state.layerFx[nm];
          if (isNum(o.opacity)) f.a = clamp(+o.opacity, 0, 1);
          if (isNum(o.dx)) f.dx = clamp(+o.dx, -1, 1);
          if (isNum(o.dy)) f.dy = clamp(+o.dy, -1, 1);
          if (isNum(o.scale)) f.s = clamp(+o.scale, 0.3, 2.5);
        }
        if (ok) { n++; mut = true; } else err('neznámá část HUDu');
        break;
      }
      case 'theme': {
        if (o.reset) state.theme = {};
        const pre = THEME_PRESETS[String(o.preset || '').toLowerCase()];
        if (o.preset && !pre) err(`neznámý preset (${Object.keys(THEME_PRESETS).join(', ')})`);
        Object.assign(state.theme, pre || {});
        for (const k of ['primary', 'secondary', 'accent']) { const c = toHex(o[k]); if (c) state.theme[k] = c; }
        const bgc = toHex(o.bg);
        if (bgc) { const [r, g, b] = hexToRgb(bgc); state.theme.bg = `rgba(${r}, ${g}, ${b}, ${isNum(o.bgOpacity) ? clamp(+o.bgOpacity, 0, 1) : 0.25})`; }
        n++; mut = true; break;
      }
      case 'rule': {
        const r = cleanRule(o);
        if (!r) { err('neplatná podmínka (source, cmp, value)'); break; }
        const k = state.rules.findIndex(x => x.name === r.name);
        if (k >= 0) state.rules[k] = r; else state.rules.push(r);
        state.rules = state.rules.slice(-20);
        n++; mut = true; break;
      }
      case 'unrule': {
        const b = state.rules.length;
        state.rules = o.all ? [] : state.rules.filter(r => r.name !== o.name);
        if (b === state.rules.length) err('pravidlo nenalezeno'); else { n += b - state.rules.length; mut = true; }
        break;
      }
      case 'mode': {
        const k = MODES.indexOf(String(o.name || '').toUpperCase());
        if (k >= 0) { state.modeIndex = k; audio.playModeSwitch(); n++; } else err('neznámý režim (RECON, COMBAT, FLIGHT, SCAN)');
        break;
      }
      case 'lock': state.targetLocked = !!o.on; state.pulseActive = 1; n++; break;
      case 'calibrate': calibrateNorth(); n++; break;
      case 'sound': {
        const c = audio.ctx;
        if (!c) { err('zvuk není odemčený'); break; }
        const os = c.createOscillator(), g = c.createGain();
        os.type = ['sine', 'square', 'triangle', 'sawtooth'].includes(o.wave) ? o.wave : 'sine';
        os.frequency.value = clamp(+o.freq || 880, 50, 4000);
        g.gain.value = 0.08; os.connect(g); g.connect(c.destination);
        os.start(); os.stop(c.currentTime + clamp((+o.ms || 150) / 1000, 0.03, 1.5));
        n++; break;
      }
      case 'save':
        try { localStorage.setItem('mark7_scene_' + safeName(o.name), snapshot()); n++; } catch (e) { err('uložení selhalo'); }
        break;
      case 'load': {
        let js = null;
        try { js = localStorage.getItem('mark7_scene_' + safeName(o.name)); } catch (e) {}
        if (js) { restoreSnapshot(js); n++; mut = true; } else err('scéna neexistuje');
        break;
      }
      default: err('neznámá operace');
    }
  });
  if (!silent) {
    if (mut && n) { hist.push(before); if (hist.length > 40) hist.shift(); redoStack.length = 0; }
    if (n) persistScene();
  }
  return n;
}

(function restoreScene() { // poslední scéna přežije restart (vrstvy zůstávají viditelné)
  try {
    const js = localStorage.getItem('mark7_scene');
    if (js) restoreSnapshot(js, false);
  } catch (e) {}
})();

try { // stav baterie zařízení pro {battery} a bind source "battery"
  navigator.getBattery?.().then(b => {
    const u = () => { state.battery = Math.round(b.level * 100); state.charging = b.charging; };
    u(); b.addEventListener('levelchange', u); b.addEventListener('chargingchange', u);
  }).catch(() => {});
} catch (e) {}

const OPS_DOC = `Jsi mozek HUDu. Pilot říká CO chce, ty rozhodneš JAK a provedeš to sám pomocí operací. Nikdy neodpovídej, že něco nejde: složíš to z primitiv, animací, napojení na živá data, pravidel a změn vzhledu celého HUDu. HUD vidíš na přiloženém snímku (s mřížkou x/y) a jeho stav znáš níže. "to", "ten", "ho" = poslední zmiňovaný/vytvořený prvek. Neptej se, pokud to jde rozumně odhadnout.
Odpověz jednou krátkou větou česky a na ÚPLNÝ KONEC přidej [HUD:[...]] (JSON pole operací, bez markdownu). U běžných otázek tag vynech.
PRVEK (u add; stejná pole jdou i do "set" u modify). Pokud skládáš více prvků, dej každému x,y (jinak se rozmístí automaticky). Add se stejným name prvek přepíše (idempotentní).
 type: circle ring square rectangle triangle line cross diamond ellipse ngon(sides) star(sides,inner) pentagon hexagon octagon heart arrow chevron crescent bolt gear(sides) spiral wave zigzag arc(start,end) pie(start,end) donut(inner) target crosshair brackets check xmark trapezoid parallelogram semicircle droplet shield cloud roundrect(radius) capsule grid text path
 name, tag (skupina) · x,y -1..1 (0,0 střed, +x doprava, +y dolů) · size (1 = poloměr 90 px) · aspect (roztažení do šířky) · rotation (°) · z (pořadí)
 color, stroke: libovolná CSS barva (red, tomato, lightblue, #ff8800, rgb(), hsl()) · opacity 0..1 · glow 0..80 · fill · strokeWidth · dash · blend (lighter|screen|multiply|overlay|difference)
 gradient {to:barva, angle:°, radial:bool} · text + font (mono|sans|serif|display), align, bold; emoji v textu fungují · d = SVG cesta v souřadnicích -50..50 nebo points [[x,y],...] -1..1
 text šablony: {hr} {heading} {dir} {pitch} {roll} {mode} {lock} {time} {date} {battery} {charging}
 anim {spin °/s, pulse 0..1, speed, orbit 0..1, hue °/s (duha), flow (běžící čárkování)} · blink
 bind [{prop: x|y|size|rotation|opacity|start|end|aspect|glow, source: heading|pitch|roll|hr|seconds|battery|second|minute|hour, scale, offset}] = napojení na živá data
OPERACE:
 {"op":"add",...prvek} | {"op":"modify","sel":{"name"|"tag"|"type"|"color"|"all":true},"set":{...},"rel":{"dx","dy","scale","rotate"}} (prázdný sel = poslední prvek; dx/dy 0.1 kousek, 0.25 běžně) | {"op":"remove","sel":{...}}
 {"op":"clone","sel":{...},"count":3,"rel":{"dx":0.2,"rotate":15}} | {"op":"pattern","mode":"line|grid|circle","count":12,"x":0,"y":0,"dx","dy","cols","radius"(v jednotkách osy y),"template":{...prvek}}
 {"op":"clearAll"} {"op":"undo"} {"op":"redo"} {"op":"restore"} {"op":"reset"} · {"op":"save","name":"x"} {"op":"load","name":"x"}
 {"op":"layer","name":"frame|compass|reticle|reactor|biometrics|gyro|tactical|jarvis|panels","on":true,"opacity","dx","dy","scale"} (původní části HUDu)
 {"op":"theme","preset":"ironman|matrix|ice|sunset|cyberpunk|mono|blood|gold|ocean|royal"} nebo {"op":"theme","primary","secondary","accent","bg","bgOpacity"} nebo {"op":"theme","reset":true}
 {"op":"rule","name":"x","when":{"source":"hr","cmp":"gt|gte|lt|lte|between|eq","value":160,"value2":0},"then":[ops],"else":[ops]} (akce se provedou při změně splnění podmínky; v nich nepoužívej rule/undo/save/load) · {"op":"unrule","name":"x"}
 {"op":"mode","name":"RECON|COMBAT|FLIGHT|SCAN"} {"op":"lock","on":true} {"op":"calibrate"} {"op":"sound","freq":880,"ms":200,"wave":"sine|square|triangle|sawtooth"}
Složité věci skládej z více prvků se stejným tag. Příklady:
"změň oranžovou na modrou" → [HUD:[{"op":"modify","sel":{"color":"orange"},"set":{"color":"blue"}}]]
"ukaž můj tep vpravo nahoře červeně" → [HUD:[{"op":"add","type":"text","name":"tep","text":"{hr} BPM","x":0.7,"y":-0.8,"color":"red","size":1.2}]]
"tep jako ukazatel" → [HUD:[{"op":"add","type":"arc","name":"tepring","x":0.75,"y":-0.5,"size":1.2,"strokeWidth":10,"start":-90,"color":"red","bind":[{"prop":"end","source":"hr","scale":1.5,"offset":-90}]}]]
"analogové hodinky" → [HUD:[{"op":"add","type":"ring","name":"ciferník","tag":"hodiny","x":0,"y":0,"size":1.5},{"op":"add","type":"path","name":"vteřiny","tag":"hodiny","d":"M0 0 L0 -50","x":0,"y":0,"size":1.4,"strokeWidth":3,"color":"red","bind":[{"prop":"rotation","source":"second","scale":6}]},{"op":"add","type":"path","name":"minuty","tag":"hodiny","d":"M0 0 L0 -50","x":0,"y":0,"size":1.2,"strokeWidth":5,"bind":[{"prop":"rotation","source":"minute","scale":6}]},{"op":"add","type":"path","name":"hodiny","tag":"hodiny","d":"M0 0 L0 -50","x":0,"y":0,"size":0.8,"strokeWidth":7,"bind":[{"prop":"rotation","source":"hour","scale":30}]}]]
"když tep přes 160, přebarvi HUD na červeno a pípni" → [HUD:[{"op":"rule","name":"hr-alarm","when":{"source":"hr","cmp":"gt","value":160},"then":[{"op":"theme","preset":"blood"},{"op":"add","type":"text","name":"hr-warn","text":"HR {hr}!","y":-0.7,"color":"red","blink":true},{"op":"sound","freq":880,"ms":300}],"else":[{"op":"theme","reset":true},{"op":"remove","sel":{"name":"hr-warn"}}]}]]
"šipka ukazující sever" → [HUD:[{"op":"add","type":"arrow","name":"sever","color":"white","rotation":-90,"bind":[{"prop":"rotation","source":"heading","scale":-1,"offset":-90}]}]]
"duhová hvězda" → [HUD:[{"op":"add","type":"star","name":"duha","color":"red","anim":{"hue":120,"spin":30}}]]`;

function buildAssistantSystem() {
  const nameOf = (hex) => Object.keys(COLORS).find(k => COLORS[k] === hex) || hex;
  const r2 = (v) => Math.round(v * 100) / 100;
  const els = state.custom.slice(-60).map(e => ({
    name: e.name, tag: e.tag, type: e.type, color: nameOf(e.color), x: r2(e.x), y: r2(e.y), size: r2(e.size),
    rotation: e.rotation || undefined, text: e.type === 'text' ? e.text : undefined, blink: e.blink || undefined
  }));
  const layers = Object.fromEntries(Object.keys(state.layers).map(k => {
    const f = state.layerFx[k];
    return [k, state.layers[k] ? (f.a < 1 || f.dx || f.dy || f.s !== 1 ? `zapnuto (opacity ${f.a}, dx ${f.dx}, dy ${f.dy}, scale ${f.s})` : 'zapnuto') : 'skryto'];
  }));
  let saved = [];
  try { saved = Object.keys(localStorage).filter(k => k.startsWith('mark7_scene_')).map(k => k.slice(12)); } catch (e) {}
  const rules = state.rules.map(r => ({ name: r.name, when: r.when, active: r.active }));
  const live = { heading: Math.round(state.heading), hr: state.heartRate || null, battery: state.battery, mode: state.mode };
  return `${buildJarvisSystemInstruction()}\n\n${OPS_DOC}\n\nSTAV HUDU:\nvlastní prvky (poslední je nejnovější): ${JSON.stringify(els)}\nčásti HUDu: ${JSON.stringify(layers)}\nbarvy tématu: ${JSON.stringify(state.palette)}\npravidla: ${JSON.stringify(rules)}\nživá data: ${JSON.stringify(live)}\nuložené scény: ${JSON.stringify(saved)}`;
}

// snímek HUDu s mřížkou, aby AI viděla, co je kde (souřadnice x,y -1..1)
function hudSnapshot() {
  try {
    const W = 960, H = 540, k = W / HUD_W;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#05080c'; g.fillRect(0, 0, W, H);
    g.drawImage(hudCanvas, 0, 0, W, H);
    g.strokeStyle = 'rgba(255,255,255,0.18)'; g.fillStyle = 'rgba(255,255,255,0.55)'; g.font = '13px monospace'; g.lineWidth = 1;
    for (const v of [-1, -0.5, 0, 0.5, 1]) {
      const px = (HUD_W / 2 + v * 880) * k, py = (HUD_H / 2 + v * 480) * k;
      g.beginPath(); g.moveTo(px, 0); g.lineTo(px, H); g.moveTo(0, py); g.lineTo(W, py); g.stroke();
      g.fillText(`x${v}`, px + 3, 12); g.fillText(`y${v}`, 3, py - 3);
    }
    return c.toDataURL('image/jpeg', 0.6).split(',')[1];
  } catch (e) { return null; }
}

function announce(msg, isError = false) {
  state.jarvisResponse = msg;
  state.jarvisStatus = isError ? 'ERROR' : 'STANDBY';
  state.toast = { text: msg, until: performance.now() + 3200, error: isError };
  if (!isError) audio.playModeSwitch();
}

async function handleCommand(raw) {
  const text = (raw || '').trim();
  if (!text) return;
  state.jarvisUserTranscript = text;
  const res = parseCommand(text, !!getActiveApiKey()); // rychlá cesta jen pro plně srozumitelné jednoduché příkazy
  if (res) {
    const n = applyOps(res.ops);
    return announce(n ? res.msg : 'Není co upravit.', !n);
  }
  if (!getActiveApiKey()) {
    const move = /move|posun|presun/.test(text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase());
    return announce(move ? 'Řekni i směr: vlevo / vpravo / nahoru / dolů.' : `Nerozumím příkazu: ${text} (na volné dotazy je potřeba API klíč)`, true);
  }
  const shot = hudSnapshot();
  return runJarvis(shot ? [{ inlineData: { mimeType: 'image/jpeg', data: shot } }, { text }] : [{ text }], text, false);
}

const pathCache = new Map();
const FONTS = { mono: 'monospace', sans: 'system-ui, Arial, sans-serif', serif: 'Georgia, serif', display: 'Impact, Haettenschweiler, sans-serif' };
const NATIVE_FILL = ['circle', 'ring', 'square', 'rectangle', 'triangle', 'diamond'];

function fillTemplate(str) {
  const d = new Date(), pad = (v) => String(v).padStart(2, '0');
  const hd = ((Math.round(state.heading) % 360) + 360) % 360;
  const vars = {
    hr: state.bleConnected && state.heartRate > 0 ? state.heartRate : '--', heading: hd, dir: getCardinalDirection(hd),
    pitch: Math.round(state.pitchDeg), roll: Math.round(state.rollDeg), mode: state.mode, lock: state.targetLocked ? 'LOCKED' : 'FREE',
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`, date: `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}`,
    battery: state.battery ?? '--', charging: state.charging ? '⚡' : ''
  };
  return str.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

// každá část původního HUDu má vlastní průhlednost / posun / měřítko
function layerBegin(name) {
  const f = state.layerFx[name];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = state.layers[name] ? f.a : 0;
  if (f.dx || f.dy || f.s !== 1) {
    ctx.translate(HUD_W / 2 + f.dx * HUD_W / 2, HUD_H / 2 + f.dy * HUD_H / 2);
    ctx.scale(f.s, f.s);
    ctx.translate(-HUD_W / 2, -HUD_H / 2);
  }
}

function paintStyle(el, col, R) { // jednobarevně nebo přechod (souřadnice v aktuální transformaci)
  const gd = el.gradient;
  if (!gd || !gd.to) return col;
  let g;
  if (gd.radial) g = ctx.createRadialGradient(0, 0, 0, 0, 0, R);
  else { const a = (gd.angle || 0) * Math.PI / 180; g = ctx.createLinearGradient(-Math.cos(a) * R, -Math.sin(a) * R, Math.cos(a) * R, Math.sin(a) * R); }
  g.addColorStop(0, col); g.addColorStop(1, gd.to);
  return g;
}

function drawCustomElements(time) {
  const now = performance.now() / 1000;
  const cx = HUD_W / 2, cy = HUD_H / 2;
  const tel = telemetry(time);
  evalRules(tel);
  const order = state.custom.slice().sort((a, b) => (a.z || 0) - (b.z || 0));
  for (const el of order) {
    const V = { x: el.x, y: el.y, size: el.size, rotation: el.rotation || 0, opacity: el.opacity ?? 1, start: el.start ?? 0, end: el.end ?? 270, aspect: el.aspect ?? 1, glow: el.glow ?? 28 };
    for (const b of el.bind || []) { // napojení na živá data
      if (b.prop in V) V[b.prop] = (tel[b.source] ?? 0) * b.scale + b.offset;
    }
    const an = el.anim || {}, sp = an.speed || 3;
    if (an.spin) V.rotation += an.spin * time;
    if (an.pulse) V.size *= 1 + an.pulse * Math.sin(time * sp);
    if (an.orbit) { V.x += an.orbit * Math.cos(time * sp * 0.5); V.y += an.orbit * Math.sin(time * sp * 0.5) * 0.6; }
    const col = an.hue ? hueShift(el.color, an.hue * time) : el.color;
    const age = now - el.t0;
    const pop = age < 0.35 ? 1 - Math.pow(1 - age / 0.35, 3) : 1;
    const r = 90 * Math.max(0.01, V.size) * pop;
    ctx.save();
    ctx.translate(cx + V.x * 880, cy + V.y * 480);
    ctx.rotate(V.rotation * Math.PI / 180);
    ctx.globalAlpha = clamp(V.opacity, 0, 1) * (el.blink ? 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(time * 7)) : 1);
    if (el.blend) ctx.globalCompositeOperation = el.blend;
    ctx.shadowColor = col; ctx.shadowBlur = V.glow;
    ctx.strokeStyle = el.stroke || col;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    if (el.dash) { ctx.setLineDash([el.dash, el.dash * 0.7]); ctx.lineDashOffset = -(an.flow || 0) * time * 10; }
    if (el.type === 'text') {
      ctx.fillStyle = paintStyle(el, col, r);
      ctx.font = `${el.bold === false ? 'normal' : 'bold'} ${Math.round(52 * Math.max(0.05, V.size) * pop)}px ${FONTS[el.font] || FONTS.mono}`;
      ctx.textAlign = el.align || 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(fillTemplate(el.text || ''), 0, 0);
      ctx.restore();
      continue;
    }
    const gen = GEN[el.type];
    if (gen || el.type === 'path') {
      const d = gen ? gen({ ...el, start: V.start, end: V.end }) : (el.d || '');
      let p2 = pathCache.get(d);
      if (!p2) {
        if (pathCache.size > 500) pathCache.clear();
        try { p2 = new Path2D(d); } catch (e) { p2 = new Path2D(); }
        pathCache.set(d, p2);
      }
      const k = r / 50;
      ctx.scale(k * V.aspect, k);
      ctx.fillStyle = paintStyle(el, col, 50);
      ctx.lineWidth = (el.strokeWidth || Math.max(4, r * 0.08)) / k;
      if (el.fill) ctx.fill(p2, 'evenodd');
      if (!el.fill || el.strokeWidth || el.stroke) ctx.stroke(p2);
      ctx.restore();
      continue;
    }
    ctx.scale(V.aspect, 1);
    ctx.fillStyle = paintStyle(el, col, r);
    ctx.lineWidth = el.strokeWidth || Math.max(4, r * (el.type === 'ring' ? 0.22 : 0.12));
    ctx.beginPath();
    if (el.type === 'circle' || el.type === 'ring') ctx.arc(0, 0, r, 0, Math.PI * 2);
    else if (el.type === 'square') ctx.rect(-r, -r, 2 * r, 2 * r);
    else if (el.type === 'rectangle') ctx.rect(-1.6 * r, -0.9 * r, 3.2 * r, 1.8 * r);
    else if (el.type === 'triangle') { ctx.moveTo(0, -r); ctx.lineTo(0.95 * r, 0.8 * r); ctx.lineTo(-0.95 * r, 0.8 * r); ctx.closePath(); }
    else if (el.type === 'diamond') { ctx.moveTo(0, -r); ctx.lineTo(0.75 * r, 0); ctx.lineTo(0, r); ctx.lineTo(-0.75 * r, 0); ctx.closePath(); }
    else if (el.type === 'cross') { ctx.lineWidth = el.strokeWidth || r * 0.3; ctx.moveTo(-r, 0); ctx.lineTo(r, 0); ctx.moveTo(0, -r); ctx.lineTo(0, r); }
    else if (el.type === 'line') { ctx.lineWidth = el.strokeWidth || Math.max(6, r * 0.1); ctx.moveTo(-1.6 * r, 0); ctx.lineTo(1.6 * r, 0); }
    if (el.fill && NATIVE_FILL.includes(el.type)) {
      ctx.fill();
      if (el.stroke && el.stroke !== el.color) ctx.stroke();
    } else ctx.stroke();
    ctx.restore();
  }
}

function drawToast(p) {
  const t = state.toast;
  if (!t || performance.now() > t.until) return;
  const cx = HUD_W / 2;
  ctx.save();
  ctx.font = 'bold 26px monospace'; ctx.textAlign = 'center';
  const w = ctx.measureText(t.text).width + 56;
  ctx.fillStyle = 'rgba(8, 12, 18, 0.85)';
  ctx.fillRect(cx - w / 2, HUD_H - 118, w, 46);
  ctx.strokeStyle = t.error ? '#ef4444' : p.primary; ctx.lineWidth = 2;
  ctx.strokeRect(cx - w / 2, HUD_H - 118, w, 46);
  ctx.fillStyle = t.error ? '#fca5a5' : p.accent;
  ctx.fillText(t.text, cx, HUD_H - 87);
  ctx.restore();
}

const speechLangSel = document.getElementById('speech-lang');
speechLangSel.value = localStorage.getItem('mark7_speech_lang') || 'en-US';
speechLangSel.addEventListener('change', () => {
  try { localStorage.setItem('mark7_speech_lang', speechLangSel.value); } catch (e) {}
});

// --- HLASOVÝ VÝSTUP (Gemini TTS + fallback na hlas prohlížeče) ---
const STORAGE_KEY_VOICE = 'mark7_voice_cfg_v36';
const voiceCfg = Object.assign(
  { mode: 'browser', voice: 'Charon', model: 'gemini-3.1-flash-tts-preview' },
  (() => { try { return JSON.parse(localStorage.getItem(STORAGE_KEY_VOICE)) || {}; } catch (e) { return {}; } })()
);
[['voice-mode', 'mode'], ['voice-name', 'voice'], ['tts-model', 'model']].forEach(([id, k]) => {
  const el = document.getElementById(id);
  if (!Array.from(el.options).some(o => o.value === voiceCfg[k])) {
    el.add(new Option(voiceCfg[k], voiceCfg[k]));
  }
  el.value = voiceCfg[k];
  el.addEventListener('change', () => {
    voiceCfg[k] = el.value;
    try { localStorage.setItem(STORAGE_KEY_VOICE, JSON.stringify(voiceCfg)); } catch (e) {}
  });
});
document.getElementById('btn-test-voice').addEventListener('click', () => {
  audio.init();
  speakJarvis('Systémy Mark VII jsou připraveny, pane.');
});

let ttsReq = 0;
const ttsSources = new Set();

function stopSpeaking() {
  ttsReq++;
  ttsSources.forEach(src => { try { src.stop(); } catch (e) {} });
  ttsSources.clear();
  try { window.speechSynthesis?.cancel(); } catch (e) {}
  if (state.jarvisStatus === 'SPEAKING') state.jarvisStatus = 'STANDBY';
}

async function fetchGeminiTts(text) {
  const key = getActiveApiKey();
  if (!key) throw new Error('NO_KEY');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25000);
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(voiceCfg.model)}:generateContent`, {
      method: 'POST',
      signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `Say in Czech, in a calm, confident, slightly dry butler-like tone: ${text}` }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voiceCfg.voice } } }
        }
      })
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      throw new Error(e?.error?.message || `HTTP ${res.status}`);
    }
    const data = await res.json();
    const part = data?.candidates?.[0]?.content?.parts?.find(x => x.inlineData?.data);
    if (!part) throw new Error('TTS nevrátilo audio');
    const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType || '')?.[1]) || 24000;
    return { b64: part.inlineData.data, rate };
  } finally {
    clearTimeout(timer);
  }
}

// Mluvčí: dokončené věty jdou hned do TTS (paralelně) a přehrávají se plynule za sebou,
// takže hlas začne mluvit dřív, než model dopíše celou odpověď.
function createSpeaker() {
  stopSpeaking();
  const id = ++ttsReq;
  const alive = () => id === ttsReq;
  const mode = voiceCfg.mode;
  const useGemini = mode === 'gemini' && !!getActiveApiKey();
  if (useGemini) audio.init();
  let sent = 0, pending = 0, nextAt = 0, finished = false;
  let chain = Promise.resolve();

  const maybeDone = () => {
    if (mode === 'browser' && 'speechSynthesis' in window) return; // stav řídí utterance
    if (alive() && finished && pending === 0 &&
        (state.jarvisStatus === 'SPEAKING' || state.jarvisStatus === 'THINKING')) {
      state.jarvisStatus = 'STANDBY';
    }
  };

  const schedule = (b64, rate) => {
    const bin = atob(b64);
    const n = bin.length >> 1;
    const buf = audio.ctx.createBuffer(1, n, rate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) {
      let v = (bin.charCodeAt(2 * i + 1) << 8) | bin.charCodeAt(2 * i);
      if (v & 0x8000) v -= 0x10000;
      ch[i] = v / 32768;
    }
    const src = audio.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(audio.ctx.destination);
    const startAt = Math.max(audio.ctx.currentTime + 0.03, nextAt);
    nextAt = startAt + buf.duration;
    ttsSources.add(src);
    src.onended = () => {
      ttsSources.delete(src);
      if (!alive()) return;
      pending--;
      maybeDone();
    };
    state.jarvisStatus = 'SPEAKING';
    src.start(startAt);
  };

  const emit = (text) => {
    const t = text.trim();
    if (!t) return;
    if (!useGemini) { speakBrowser(t, true); return; }
    pending++;
    const req = fetchGeminiTts(t);
    req.catch(() => {}); // chyba se zpracuje v řetězci níž
    chain = chain.then(async () => {
      try {
        const { b64, rate } = await req;
        if (alive()) schedule(b64, rate);
      } catch (e) {
        if (!alive()) return;
        console.warn('Gemini TTS selhalo, hlas prohlížeče:', e);
        const wait = Math.max(0, (nextAt - audio.ctx.currentTime) * 1000);
        setTimeout(() => { if (alive()) speakBrowser(t, true); }, wait);
        pending--;
        maybeDone();
      }
    });
  };

  return {
    // text = celá dosavadní odpověď; věta se odešle, jakmile je dokončená
    feed(text) {
      if (mode === 'mute') return;
      for (;;) {
        const rest = text.slice(sent);
        const m = /^[\s\S]*?[.!?…]+(?=\s)/.exec(rest) ||
          (sent === 0 ? /^[\s\S]{35,}?[,;:](?=\s)/.exec(rest) : null); // první úsek klidně dřív
        if (!m) break;
        emit(m[0]);
        sent += m[0].length;
      }
    },
    finish(text) {
      if (mode !== 'mute') {
        this.feed(text);
        emit(text.slice(sent));
        sent = text.length;
      }
      finished = true;
      maybeDone();
    }
  };
}

function speakJarvis(text) {
  if (text) createSpeaker().finish(text);
}

// --- J.A.R.V.I.S. AI ENGINE ---
let czVoice = null;
function pickVoice() {
  const v = window.speechSynthesis?.getVoices?.() || [];
  czVoice = v.find(x => x.lang.toLowerCase().startsWith('cs')) || null;
}
if ('speechSynthesis' in window) {
  pickVoice();
  window.speechSynthesis.addEventListener?.('voiceschanged', pickVoice);
}

function speakBrowser(text, queue = false) {
  if (!('speechSynthesis' in window) || !text) return;
  try {
    if (!queue) window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'cs-CZ'; u.rate = 1.04; u.pitch = 0.92;
    if (czVoice) u.voice = czVoice;
    u.onstart = () => { state.jarvisStatus = 'SPEAKING'; };
    const done = () => { if (state.jarvisStatus === 'SPEAKING') state.jarvisStatus = 'STANDBY'; };
    u.onend = done; u.onerror = done;
    window.speechSynthesis.speak(u);
  } catch (e) {}
}

function processJarvisCommands(rawText) {
  let cleanText = rawText;
  const cmdRegex = /\[CMD:([A-Z0-9_:]+)\]/g;
  let match;
  while ((match = cmdRegex.exec(rawText)) !== null) {
    const cmd = match[1];
    if (cmd.startsWith('MODE:')) {
      const targetMode = cmd.split(':')[1];
      const idx = MODES.indexOf(targetMode);
      if (idx !== -1) {
        state.modeIndex = idx;
        audio.playModeSwitch();
      }
    } else if (cmd === 'LOCK:ON') {
      state.targetLocked = true;
      state.pulseActive = 1.0;
      audio.playTargetLock();
    } else if (cmd === 'LOCK:OFF') {
      state.targetLocked = false;
      audio.playModeSwitch();
    } else if (cmd === 'REPULSOR') {
      state.pulseActive = 1.0;
      audio.playRepulsor();
    } else if (cmd === 'CALIBRATE_NORTH') {
      calibrateNorth();
    }
  }
  cleanText = cleanText.replace(cmdRegex, '').trim();
  return cleanText;
}

function buildJarvisSystemInstruction() {
  const normHeading = Math.round(((state.heading % 360) + 360) % 360) % 360;
  const hrText = state.bleConnected && state.heartRate > 0 ? `${state.heartRate} BPM` : 'nepřipojeno';
  return `Jsi J.A.R.V.I.S., palubní umělá inteligence obleku Mark VII. Odpovídej česky, stručně, věcně, oslovuj "pane" (bez hvězdiček a markdownu, maximálně 2 krátké věty).
Aktuální telemetrie:
- Režim HUDu: ${state.mode}
- Tep pilota (Garmin 965): ${hrText}
- Azimut kompasu: ${normHeading}° (${getCardinalDirection(normHeading)})
- Náklon hlavy: Pitch ${state.pitchDeg.toFixed(1)}°, Roll ${state.rollDeg.toFixed(1)}°
- Zaměření cíle: ${state.targetLocked ? 'AKTIVNÍ' : 'NEAKTIVNÍ'}

Pro ovládání obleku přidej na konec tag:
[CMD:MODE:RECON], [CMD:MODE:COMBAT], [CMD:MODE:FLIGHT], [CMD:MODE:SCAN], [CMD:LOCK:ON], [CMD:LOCK:OFF], [CMD:REPULSOR], [CMD:CALIBRATE_NORTH]`;
}

let geminiAbort = null;
let jarvisReq = 0;

const MODEL_FALLBACKS = ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-3.1-flash-lite'];

function switchModel(next) {
  if (!Array.from(modelSelect.options).some(o => o.value === next)) modelSelect.add(new Option(next, next));
  modelSelect.value = next;
  state.model = next;
  try { localStorage.setItem(STORAGE_KEY_MODEL, next); } catch (e) {}
}

async function callGemini(contents, { temperature = 0.6, noThinking = false, onText = () => {}, tried = [], system = null } = {}) {
  const key = getActiveApiKey();
  if (!key) throw new Error('NO_KEY');
  const model = getActiveModel();
  geminiAbort?.abort();
  const ctl = geminiAbort = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25000);

  // "Thinking" zdržuje a žere maxOutputTokens → co nejnižší
  const generationConfig = { temperature, maxOutputTokens: 512 };
  if (!noThinking) {
    if (/^gemini-2\.5/.test(model)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
    else if (/^gemini-3/.test(model)) generationConfig.thinkingConfig = { thinkingLevel: 'minimal' };
  }

  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system || buildJarvisSystemInstruction() }] },
        contents,
        generationConfig
      })
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      const msg = e?.error?.message || `HTTP ${res.status}`;
      if (generationConfig.thinkingConfig && /think/i.test(msg)) {
        return callGemini(contents, { temperature, noThinking: true, onText, tried, system });
      }
      const next = MODEL_FALLBACKS.find(m => m !== model && !tried.includes(m));
      if (next && (res.status === 429 || res.status === 404 || /quota|not found|not supported/i.test(msg))) {
        console.warn(`Model ${model} nedostupný (${msg}), přepínám na ${next}`);
        state.jarvisResponse = `Model ${model} je nedostupný (limit), přepínám na ${next}...`;
        switchModel(next);
        return callGemini(contents, { temperature, noThinking, onText, tried: [...tried, model], system });
      }
      throw new Error(res.status === 429 ? 'Limit free tieru vyčerpán, zkuste to za chvíli.' : msg);
    }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '', full = '', block = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.search(/\r?\n\r?\n/)) !== -1) {
        const evt = buf.slice(0, i);
        buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
        for (const line of evt.split(/\r?\n/)) {
          if (!line.startsWith('data:')) continue;
          try {
            const j = JSON.parse(line.slice(5));
            block = j?.promptFeedback?.blockReason || block;
            const t = (j?.candidates?.[0]?.content?.parts || [])
              .filter(x => x.text && !x.thought).map(x => x.text).join('');
            if (t) { full += t; onText(full); }
          } catch (e) {}
        }
      }
    }
    if (!full.trim()) throw new Error(block ? `Zablokováno (${block})` : 'Prázdná odpověď modelu');
    return full;
  } finally {
    clearTimeout(timer);
    if (geminiAbort === ctl) geminiAbort = null;
  }
}

// bez značek [CMD:...] (i nedokončených), markdownu a úvodních mezer
function cleanReply(t) {
  return t.replace(/\[HUD:[\s\S]*$/, '').replace(/\[CMD:[A-Z0-9_:]*\]/g, '').replace(/\[[^\]]*$/, '')
    .replace(/[*_`#>]/g, '').replace(/^\s+/, '');
}

// hlasový vstup: model vrací "PŘEPIS: ... ODPOVĚĎ: ..."
function splitAudioReply(full) {
  const a = /ODPOVĚĎ:\s*/i.exec(full);
  const t = /PŘEPIS:\s*([\s\S]*?)(?=\s*ODPOVĚĎ:|$)/i.exec(full);
  return { transcript: t ? t[1].trim() : '', reply: a ? full.slice(a.index + a[0].length) : (t ? '' : full) };
}

async function runJarvis(userParts, label, isAudio) {
  const id = ++jarvisReq;
  const speaker = createSpeaker(); // zároveň zastaví předchozí řeč
  state.jarvisStatus = 'THINKING';
  state.jarvisResponse = `Komunikuji s ${getActiveModel()}...`;
  const parse = (t) => isAudio ? splitAudioReply(t) : { transcript: label, reply: t };
  try {
    const full = await callGemini(
      [...state.chatHistory, { role: 'user', parts: userParts }],
      {
        temperature: isAudio ? 0.5 : 0.6,
        system: buildAssistantSystem(),
        onText: (t) => { // text se zobrazuje i mluví už během streamu
          if (id !== jarvisReq) return;
          const { transcript, reply } = parse(t);
          if (isAudio && transcript) state.jarvisUserTranscript = transcript;
          const shown = cleanReply(reply);
          if (shown.trim()) { state.jarvisResponse = shown.trim(); speaker.feed(shown); }
        }
      }
    );
    if (id !== jarvisReq) return;
    const { transcript, reply } = parse(full);
    if (isAudio) state.jarvisUserTranscript = transcript || label;
    processJarvisCommands(reply);
    let hudErr = '';
    const hm = /\[HUD:([\s\S]*)\]\s*$/.exec(reply);
    if (hm) {
      try {
        const j = JSON.parse(hm[1]);
        const done = applyOps(Array.isArray(j) ? j : [j]);
        if (!done && lastOpErrors.length) hudErr = `HUD: ${lastOpErrors[0]}`;
      } catch (e) { hudErr = 'HUD: neplatná odpověď modelu'; console.warn(e); }
    }
    const spoken = cleanReply(reply);
    const clean = spoken.trim() || 'Rozkaz proveden, pane.';
    // historie vždy v párech user/model a začíná rolí user (Gemini to vyžaduje)
    state.chatHistory = [
      ...state.chatHistory,
      { role: 'user', parts: [{ text: transcript || label }] },
      { role: 'model', parts: [{ text: clean }] }
    ].slice(-8);
    state.jarvisResponse = clean;
    state.toast = { text: hudErr || clean.slice(0, 110), until: performance.now() + 4500, error: !!hudErr };
    speaker.finish(spoken.trim() ? spoken : clean);
  } catch (err) {
    if (id !== jarvisReq) return;
    console.error('Gemini error:', err);
    stopSpeaking();
    state.jarvisStatus = 'ERROR';
    if (err.message === 'NO_KEY') {
      state.jarvisResponse = 'Pane, nemáte zadaný Gemini API klíč. Zadejte ho na úvodní obrazovce.';
      speakJarvis(state.jarvisResponse);
    } else if (err.name === 'AbortError') {
      state.jarvisResponse = 'Časový limit API vypršel, zkuste to znovu.';
    } else {
      state.jarvisResponse = `Chyba API (${state.model}): ${err.message}`;
    }
  }
}

function askJarvis(text) {
  return handleCommand(text);
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onloadend = () => resolve(String(r.result || '').split(',')[1] || '');
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

// webm/opus (Chromium, Quest) Gemini oficiálně nepodporuje → převod na 16 kHz mono WAV
async function blobToWavBase64(blob) {
  const ac = new (window.AudioContext || window.webkitAudioContext)();
  try {
    const buf = await ac.decodeAudioData(await blob.arrayBuffer());
    const ch = buf.getChannelData(0);
    const ratio = buf.sampleRate / 16000;
    const n = Math.floor(ch.length / ratio);
    const dv = new DataView(new ArrayBuffer(44 + n * 2));
    const w = (o, str) => [...str].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true);
    dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    w(36, 'data'); dv.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      const x = Math.max(-1, Math.min(1, ch[Math.floor(i * ratio)]));
      dv.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
    }
    return blobToBase64(new Blob([dv.buffer], { type: 'audio/wav' }));
  } finally {
    ac.close();
  }
}

async function askJarvisWithAudio(blob, mime) {
  state.jarvisUserTranscript = '[HLASOVÝ VSTUP]';
  state.jarvisStatus = 'THINKING';
  state.jarvisResponse = 'Zpracovávám zvuk...';
  let data, type = 'audio/wav';
  try {
    data = await blobToWavBase64(blob);
  } catch (e) {
    data = await blobToBase64(blob);
    type = mime.split(';')[0];
  }
  try { // Gemini jen přepíše řeč, příkaz pak vyhodnotí lokální parser
    const text = await callGemini(
      [{ role: 'user', parts: [{ inlineData: { mimeType: type, data } }, { text: 'Přepiš doslovně tento hlasový pokyn (anglicky nebo česky). Vrať pouze přepis.' }] }],
      { temperature: 0, system: 'Jsi přepisovač řeči. Vracíš pouze doslovný přepis, žádný další text.' }
    );
    state.jarvisStatus = 'STANDBY';
    return handleCommand(text.trim());
  } catch (err) {
    announce(`Chyba přepisu: ${err.message === 'NO_KEY' ? 'chybí API klíč' : err.message}`, true);
  }
}

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
let isListening = false;
let mediaRecorder = null;
let isRecordingAudio = false;
const btnMicDesktop = document.getElementById('btn-mic-desktop');

async function toggleAudioFallbackRecording() {
  if (isRecordingAudio) { mediaRecorder?.stop(); return; }
  if (typeof MediaRecorder === 'undefined') {
    state.jarvisStatus = 'ERROR';
    state.jarvisResponse = 'Záznam zvuku není v tomto prohlížeči dostupný — použijte textové pole.';
    return;
  }
  let stream;
  try { stream = await openMicStream(); } catch (e) { await requestMicrophonePermission(); return; }

  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
    .find(t => MediaRecorder.isTypeSupported?.(t)) || '';
  let rec;
  try { rec = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream); }
  catch (e) { rec = new MediaRecorder(stream); }
  mediaRecorder = rec;
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data?.size > 0) chunks.push(e.data); };
  rec.onstop = async () => {
    stream.getTracks().forEach(t => t.stop()); // mikrofon se po záznamu vypne
    isRecordingAudio = false;
    btnMicDesktop.classList.remove('listening');
    const mime = rec.mimeType || 'audio/webm';
    const blob = new Blob(chunks, { type: mime });
    if (blob.size > 0) await askJarvisWithAudio(blob, mime);
    else { state.jarvisStatus = 'STANDBY'; state.jarvisResponse = 'Žádný zvuk nebyl zachycen.'; }
  };
  rec.start();
  isRecordingAudio = true;
  state.jarvisStatus = 'LISTENING';
  state.jarvisUserTranscript = 'Nahrávám... (dalším stiskem odešlete)';
  btnMicDesktop.classList.add('listening');
  audio.playMicStart();
  setTimeout(() => { if (rec.state === 'recording') rec.stop(); }, 30000); // pojistka 30 s
}

if (SpeechRecognition) {
  recognition = new SpeechRecognition();
  recognition.lang = 'cs-CZ';
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;

  recognition.onstart = () => {
    isListening = true;
    state.jarvisStatus = 'LISTENING';
    state.jarvisUserTranscript = 'Poslouchám...';
    btnMicDesktop.classList.add('listening');
    audio.playMicStart();
  };
  recognition.onresult = (event) => {
    let interim = '', finalText = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const t = event.results[i][0].transcript;
      if (event.results[i].isFinal) finalText += t; else interim += t;
    }
    if (interim) state.jarvisUserTranscript = interim;
    if (finalText) askJarvis(finalText);
  };
  recognition.onerror = (event) => {
    isListening = false;
    btnMicDesktop.classList.remove('listening');
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      state.jarvisStatus = 'ERROR';
      state.jarvisResponse = 'Mikrofon není povolen. Klikněte na POVOLIT MIKROFON nebo povolte mikrofon u adresního řádku.';
    } else if (event.error === 'no-speech' || event.error === 'aborted') {
      state.jarvisStatus = 'STANDBY';
      if (event.error === 'no-speech') state.jarvisUserTranscript = 'Nic jsem neslyšel.';
    } else {
      toggleAudioFallbackRecording(); // network, audio-capture, language-not-supported…
    }
  };
  recognition.onend = () => {
    isListening = false;
    if (!isRecordingAudio) btnMicDesktop.classList.remove('listening');
    if (state.jarvisStatus === 'LISTENING' && !isRecordingAudio) state.jarvisStatus = 'STANDBY';
  };
}

async function toggleVoiceListening() {
  if (isRecordingAudio) return toggleAudioFallbackRecording();
  if (!recognition) return toggleAudioFallbackRecording(); // Quest Browser apod.
  if (isListening) { recognition.stop(); return; }
  stopSpeaking();
  recognition.lang = speechLangSel.value;
  try { recognition.start(); } catch (e) { await toggleAudioFallbackRecording(); }
}

btnMicDesktop.addEventListener('click', toggleVoiceListening);
const jarvisTextInput = document.getElementById('jarvis-text-input');
function submitJarvisText() {
  const val = jarvisTextInput.value;
  jarvisTextInput.value = '';
  askJarvis(val);
}
document.getElementById('btn-send-jarvis').addEventListener('click', submitJarvisText);
jarvisTextInput.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') submitJarvisText();
});

// --- GARMIN FORERUNNER 965 BLE ---
const bleStatusEl = document.getElementById('ble-status');
const btnConnectBle = document.getElementById('btn-connect-ble');

let hrDevice = null;
let lastHrTime = 0;

async function attachHR(device) {
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService('heart_rate');
  const ch = await service.getCharacteristic('heart_rate_measurement');
  await ch.startNotifications();
  ch.addEventListener('characteristicvaluechanged', handleHeartRateMeasurement);
  state.bleConnected = true;
  state.bleDeviceName = device.name || 'Garmin FR 965';
  bleStatusEl.textContent = `ONLINE (${state.bleDeviceName})`;
  bleStatusEl.classList.add('connected');
  btnConnectBle.textContent = `PŘIPOJENO: ${state.bleDeviceName}`;
}

async function onHrDisconnected() {
  state.bleConnected = false;
  state.heartRate = 0;
  bleStatusEl.classList.remove('connected');
  for (let i = 1; i <= 3 && hrDevice; i++) {
    bleStatusEl.textContent = `OBNOVUJI SPOJENÍ (${i}/3)`;
    await new Promise(r => setTimeout(r, 2500));
    try { await attachHR(hrDevice); audio.playBleConnected(); return; } catch (e) {}
  }
  bleStatusEl.textContent = 'ODPOJENO';
  btnConnectBle.textContent = 'ZNOVU PŘIPOJIT GARMIN 965 (BLE)';
}

async function connectGarminHR() {
  if (!navigator.bluetooth) { bleStatusEl.textContent = 'BLE NEPODPOROVÁNO'; return; }
  try {
    bleStatusEl.textContent = 'HLEDÁNÍ...';
    const device = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
    if (hrDevice) {
      hrDevice.removeEventListener('gattserverdisconnected', onHrDisconnected);
      hrDevice.gatt?.disconnect();
    }
    hrDevice = device;
    device.addEventListener('gattserverdisconnected', onHrDisconnected);
    bleStatusEl.textContent = 'PŘIPOJOVÁNÍ...';
    await attachHR(device);
    audio.playBleConnected();
  } catch (err) {
    console.error('BLE Error:', err);
    bleStatusEl.textContent = 'CHYBA / ZRUŠENO';
  }
}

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
  if (hasEnergyExpended) offset += 2;

  const rrList = [];
  if (hasRRInterval) {
    while (offset + 1 < data.byteLength) {
      const rrRaw = data.getUint16(offset, true);
      rrList.push((rrRaw / 1024) * 1000);
      offset += 2;
    }
  }

  state.heartRate = bpm;
  lastHrTime = performance.now();
  if (rrList.length > 0) state.rrIntervals = rrList;
  state.beatPulse = 1.0;
}

btnConnectBle.addEventListener('click', connectGarminHR);

// --- KOMPAS & GYROSKOP ---
const btnCalibrateNorth = document.getElementById('btn-calibrate-north');

async function requestOrientationPermission() {
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      await DeviceOrientationEvent.requestPermission();
    }
  } catch (e) {}
}

function initHardwareCompass() {
  const handleOrientation = (e) => {
    if (e.webkitCompassHeading !== undefined && e.webkitCompassHeading !== null) {
      state.magHeading = e.webkitCompassHeading;
      state.compassSource = 'MAGNETOMETR';
    } else if (e.absolute === true && e.alpha !== null) {
      state.magHeading = (360 - e.alpha) % 360;
      state.compassSource = 'MAGNETOMETR';
    }
  };
  window.addEventListener('deviceorientationabsolute', handleOrientation, true);
  window.addEventListener('deviceorientation', handleOrientation, true);
}
initHardwareCompass();

function calibrateNorth() {
  state.northOffsetDeg = -state.rawYawDeg;
  state.magHeading = null;
  state.compassSource = '6DoF CALIBRATED';
  audio.playModeSwitch();
}
btnCalibrateNorth.addEventListener('click', calibrateNorth);

// --- THREE.JS & WEBXR ---
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 100);
camera.position.set(0, 1.6, 0);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);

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

// levá ruka/ovladač = přepnutí režimu, pravá = Target Lock (platí i pro pinch při hand-trackingu)
const onSelect = (e) => {
  if (e.data?.handedness === 'right') {
    state.targetLocked = !state.targetLocked;
    state.pulseActive = 1.0;
    state.targetLocked ? audio.playTargetLock() : audio.playRepulsor();
  } else {
    state.modeIndex = (state.modeIndex + 1) % MODES.length;
    audio.playModeSwitch();
  }
};
controller0.addEventListener('selectstart', onSelect);
controller1.addEventListener('selectstart', onSelect);
controller0.addEventListener('squeeze', calibrateNorth);
controller1.addEventListener('squeeze', calibrateNorth);

let prevVoiceBtnPressed = false;
function pollXRButtons() {
  const session = renderer.xr.getSession();
  if (!session) return;
  let anyAButtonPressed = false;
  for (const source of session.inputSources) {
    if (source.gamepad && source.gamepad.buttons) {
      const btn4 = source.gamepad.buttons[4];
      const btn5 = source.gamepad.buttons[5];
      if ((btn4 && btn4.pressed) || (btn5 && btn5.pressed)) {
        anyAButtonPressed = true;
      }
    }
  }
  if (anyAButtonPressed && !prevVoiceBtnPressed) {
    toggleVoiceListening();
  }
  prevVoiceBtnPressed = anyAButtonPressed;
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !renderer.xr.isPresenting && overlayEl.classList.contains('hidden')) {
    exitPreview();
    return;
  }
  if (document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'SELECT')) {
    return;
  }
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
  } else if (k === 'v') {
    toggleVoiceListening();
  }
});

let isDragging = false;
let prevMouse = { x: 0, y: 0 };
let simYaw = 0;
let simPitch = 0;

renderer.domElement.addEventListener('pointerdown', (e) => {
  isDragging = true;
  prevMouse = { x: e.clientX, y: e.clientY };
  renderer.domElement.setPointerCapture?.(e.pointerId);
});
window.addEventListener('pointerup', () => { isDragging = false; });
window.addEventListener('pointercancel', () => { isDragging = false; });
window.addEventListener('pointermove', (e) => {
  if (!isDragging || renderer.xr.isPresenting) return;
  simYaw -= (e.clientX - prevMouse.x) * 0.004;
  simPitch = THREE.MathUtils.clamp(simPitch - (e.clientY - prevMouse.y) * 0.004, -1.2, 1.2);
  prevMouse = { x: e.clientX, y: e.clientY };
});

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
  ctx.font = 'bold 17px monospace';
  ctx.textAlign = 'left';
  ctx.fillText(title, x + 22, y + 27);

  ctx.beginPath();
  ctx.moveTo(x + 20, y + 37);
  ctx.lineTo(x + w - 20, y + 37);
  ctx.strokeStyle = p.secondary;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function wrapText(text, x, y, maxWidth, lineHeight, maxLines = 4) {
  const words = text.split(' ');
  let line = '';
  let lineCount = 0;
  for (let n = 0; n < words.length; n++) {
    const testLine = line + words[n] + ' ';
    const metrics = ctx.measureText(testLine);
    if (metrics.width > maxWidth && n > 0) {
      ctx.fillText(line.trim(), x, y + lineCount * lineHeight);
      line = words[n] + ' ';
      lineCount++;
      if (lineCount >= maxLines) return;
    } else {
      line = testLine;
    }
  }
  if (lineCount < maxLines) {
    ctx.fillText(line.trim(), x, y + lineCount * lineHeight);
  }
}

function getCardinalDirection(deg) {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

function renderHudCanvas(time) {
  const p = state.palette;
  ctx.clearRect(0, 0, HUD_W, HUD_H);

  ctx.save();
  ctx.strokeStyle = p.secondary;
  ctx.lineWidth = 3;
  layerBegin('frame');
  ctx.globalAlpha *= 0.55;
  ctx.beginPath();
  ctx.moveTo(120, 60); ctx.lineTo(680, 60); ctx.lineTo(760, 110);
  ctx.lineTo(1288, 110); ctx.lineTo(1368, 60); ctx.lineTo(1928, 60);
  ctx.lineTo(2000, 180); ctx.lineTo(2000, 960); ctx.lineTo(1860, 1090);
  ctx.lineTo(1260, 1090); ctx.lineTo(1180, 1030); ctx.lineTo(868, 1030);
  ctx.lineTo(788, 1090); ctx.lineTo(188, 1090); ctx.lineTo(48, 960);
  ctx.lineTo(48, 180);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();

  const cx = HUD_W / 2;
  const cy = HUD_H / 2 - 25;

  layerBegin('compass');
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

  layerBegin('reticle');
  ctx.save();
  ctx.translate(cx, cy);
  const gyroSpin = time * 0.35 + THREE.MathUtils.degToRad(state.heading);
  drawArc(0, 0, 195, gyroSpin, gyroSpin + Math.PI * 0.7, p.secondary, 2, true);
  drawArc(0, 0, 195, gyroSpin + Math.PI, gyroSpin + Math.PI * 1.7, p.secondary, 2, true);
  drawArc(0, 0, 162, -state.roll - 0.8, -state.roll + 0.8, p.primary, 3, false);
  drawArc(0, 0, 162, -state.roll + Math.PI - 0.8, -state.roll + Math.PI + 0.8, p.primary, 3, false);

  ctx.save();
  ctx.rotate(-state.roll);
  const pitchOffset = state.pitchDeg * 4.5;
  ctx.strokeStyle = p.primary;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(-135, pitchOffset); ctx.lineTo(-45, pitchOffset);
  ctx.moveTo(45, pitchOffset); ctx.lineTo(135, pitchOffset);
  ctx.stroke();

  ctx.font = 'bold 13px monospace';
  ctx.fillStyle = p.primary;
  ctx.textAlign = 'center';
  for (let pDeg = -60; pDeg <= 60; pDeg += 10) {
    if (pDeg === 0) continue;
    const py = pitchOffset - pDeg * 4.5;
    if (Math.abs(py) < 140) {
      ctx.beginPath();
      if (pDeg < 0) ctx.setLineDash([6, 6]);
      else ctx.setLineDash([]);
      ctx.moveTo(-58, py); ctx.lineTo(-28, py);
      ctx.moveTo(28, py); ctx.lineTo(58, py);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillText(pDeg > 0 ? `+${pDeg}` : `${pDeg}`, -80, py + 5);
      ctx.fillText(pDeg > 0 ? `+${pDeg}` : `${pDeg}`, 80, py + 5);
    }
  }
  ctx.restore();

  ctx.strokeStyle = p.accent;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(-22, 0); ctx.lineTo(-7, 0);
  ctx.moveTo(7, 0); ctx.lineTo(22, 0);
  ctx.moveTo(0, -22); ctx.lineTo(0, -7);
  ctx.moveTo(0, 7); ctx.lineTo(0, 22);
  ctx.stroke();

  if (state.targetLocked) {
    const lockR = 64 + Math.sin(time * 8) * 4;
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 3;
    const bracket = 16;
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sy]) => {
      ctx.beginPath();
      ctx.moveTo(sx * lockR, sy * (lockR - bracket));
      ctx.lineTo(sx * lockR, sy * lockR);
      ctx.lineTo(sx * (lockR - bracket), sy * lockR);
      ctx.stroke();
    });
    ctx.fillStyle = '#ef4444';
    ctx.font = 'bold 15px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('TARGET LOCKED // DIST: 2.5m', 0, lockR + 24);
  }

  if (state.pulseActive > 0.01) {
    const pulseR = (1 - state.pulseActive) * 300 + 20;
    ctx.beginPath();
    ctx.arc(0, 0, pulseR, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(224, 242, 254, ${state.pulseActive})`;
    ctx.lineWidth = 6 * state.pulseActive;
    ctx.stroke();
  }
  ctx.restore();

  layerBegin('reactor');
  drawPanelFrame(95, 190, 350, 275, 'ARC REACTOR // POWER', p);
  const arcX = 270, arcY = 298;
  ctx.save();
  ctx.translate(arcX, arcY);
  drawArc(0, 0, 54, 0, Math.PI * 2, p.secondary, 4);
  drawArc(0, 0, 44, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2) * (state.arcPower / 100), p.primary, 6);
  ctx.beginPath(); ctx.moveTo(-24, -15); ctx.lineTo(24, -15); ctx.lineTo(0, 28); ctx.closePath();
  ctx.strokeStyle = p.accent; ctx.lineWidth = 3; ctx.stroke();
  ctx.fillStyle = p.secondary; ctx.fill();
  ctx.restore();

  ctx.fillStyle = p.accent; ctx.font = 'bold 21px monospace'; ctx.textAlign = 'center';
  ctx.fillText(`${state.arcPower.toFixed(1)}% OUTPUT`, arcX, 384);
  ctx.textAlign = 'left'; ctx.font = '14.5px monospace'; ctx.fillStyle = p.primary;
  ctx.fillText(`ARMOR INTEGRITY: ${state.suitIntegrity}%`, 118, 418);
  ctx.fillText(`COMPASS SRC:     ${state.compassSource}`, 118, 444);

  layerBegin('biometrics');
  drawPanelFrame(95, 490, 350, 265, 'GARMIN 965 // BLE BIOMETRICS', p);
  ctx.font = 'bold 13.5px monospace'; ctx.textAlign = 'left';
  if (state.bleConnected) {
    ctx.fillStyle = '#34d399';
    ctx.fillText(`● BLE: ${state.bleDeviceName.toUpperCase()}`, 118, 548);
  } else {
    ctx.fillStyle = '#f59e0b';
    ctx.fillText('○ BLE: ČEKÁ NA VYSÍLÁNÍ HR', 118, 548);
  }

  const displayBpm = state.bleConnected && state.heartRate > 0 ? state.heartRate : '--';
  const pulseScale = 1 + state.beatPulse * 0.12;
  ctx.save();
  ctx.translate(185, 606); ctx.scale(pulseScale, pulseScale);
  ctx.fillStyle = state.bleConnected ? (state.heartRate > 155 ? '#ef4444' : p.accent) : '#64748b';
  ctx.font = 'bold 50px monospace'; ctx.textAlign = 'center';
  ctx.fillText(`${displayBpm}`, 0, 14);
  ctx.restore();

  ctx.fillStyle = p.primary; ctx.font = 'bold 17px monospace'; ctx.textAlign = 'left';
  ctx.fillText('BPM', 262, 596);

  let zoneLabel = 'NO SIGNAL';
  if (state.bleConnected && state.heartRate > 0) {
    const hr = state.heartRate;
    if (hr < 115) zoneLabel = 'Z1 RECOVERY';
    else if (hr < 135) zoneLabel = 'Z2 AEROBIC';
    else if (hr < 155) zoneLabel = 'Z3 TEMPO';
    else if (hr < 172) zoneLabel = 'Z4 THRESHOLD';
    else zoneLabel = 'Z5 MAX EFFORT';
  }
  ctx.font = '13.5px monospace'; ctx.fillStyle = p.accent;
  ctx.fillText(zoneLabel, 262, 620);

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
      if (normPhase > 0.45 && normPhase < 0.48) spike = -9;
      else if (normPhase >= 0.48 && normPhase < 0.52) spike = 34 * Math.sin(((normPhase - 0.48) / 0.04) * Math.PI);
      else if (normPhase >= 0.52 && normPhase < 0.55) spike = -12;
      else if (normPhase >= 0.62 && normPhase < 0.72) spike = 8 * Math.sin(((normPhase - 0.62) / 0.10) * Math.PI);
    }
    const py = 695 - spike;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();

  layerBegin('gyro');
  drawPanelFrame(HUD_W - 445, 190, 350, 275, '6DOF GYRO // ATTITUDE', p);
  const rx = HUD_W - 422;
  ctx.fillStyle = p.primary; ctx.font = 'bold 16px monospace'; ctx.textAlign = 'left';
  ctx.fillText(`MODE: [ ${state.mode} ]`, rx, 255);
  ctx.font = '15.5px monospace';
  ctx.fillText(`AZIMUTH:   ${normHeading.toString().padStart(3, '0')}° (${cardDir})`, rx, 288);
  ctx.fillText(`PITCH:     ${state.pitchDeg >= 0 ? '+' : ''}${state.pitchDeg.toFixed(1)}°`, rx, 316);
  ctx.fillText(`ROLL:      ${state.rollDeg >= 0 ? '+' : ''}${state.rollDeg.toFixed(1)}°`, rx, 344);
  ctx.fillText(`GYRO RATE: ${state.angularVelDeg.toFixed(0)} °/s`, rx, 372);

  const drawGyroBar = (label, val, maxVal, barY) => {
    ctx.fillStyle = p.secondary;
    ctx.fillRect(rx + 85, barY - 10, 210, 11);
    const norm = THREE.MathUtils.clamp(val / maxVal, -1, 1);
    const center = rx + 85 + 105;
    ctx.fillStyle = p.accent;
    if (norm >= 0) ctx.fillRect(center, barY - 10, norm * 105, 11);
    else ctx.fillRect(center + norm * 105, barY - 10, -norm * 105, 11);
    ctx.fillStyle = p.primary; ctx.font = '13px monospace';
    ctx.fillText(label, rx, barY);
  };
  drawGyroBar('GYRO X:', state.gyroRate.x, 4.0, 404);
  drawGyroBar('GYRO Y:', state.gyroRate.y, 4.0, 424);
  drawGyroBar('GYRO Z:', state.gyroRate.z, 4.0, 444);

  layerBegin('tactical');
  drawPanelFrame(HUD_W - 445, 490, 350, 265, 'TACTICAL SUBSYSTEMS', p);
  ctx.font = '14px monospace';
  const rrText = state.rrIntervals.length > 0 ? `${Math.round(state.rrIntervals[0])} ms` : 'N/A';
  const logs = [
    `> MIC PERMISSION: ${state.micGranted ? 'GRANTED' : 'REQUIRED'}`,
    `> GARMIN R-R: ${rrText}`,
    '> BTN [A/X] / [V]: HLAS J.A.R.V.I.S.',
    '> GRIP / [C]: KALIBRACE SEVERU',
    state.targetLocked ? '> ALERT: TARGET LOCKED' : '> PERIMETER: CLEAR'
  ];
  logs.forEach((line, idx) => {
    ctx.fillStyle = (idx === 4 && state.targetLocked) ? '#ef4444' : p.primary;
    ctx.fillText(line, rx, 552 + idx * 35);
  });

  layerBegin('jarvis');
  const jW = 1060, jH = 225, jX = cx - jW / 2, jY = 780;
  drawPanelFrame(jX, jY, jW, jH, `J.A.R.V.I.S. AI CORE // ${state.model.toUpperCase()}`, p);

  ctx.textAlign = 'right'; ctx.font = 'bold 15px monospace';
  let statusColor = p.primary;
  if (state.jarvisStatus === 'LISTENING') statusColor = '#ef4444';
  else if (state.jarvisStatus === 'THINKING') statusColor = '#f59e0b';
  else if (state.jarvisStatus === 'SPEAKING') statusColor = '#34d399';
  else if (state.jarvisStatus === 'ERROR') statusColor = '#ef4444';
  ctx.fillStyle = statusColor;
  ctx.fillText(`[ ${state.jarvisStatus} ]`, jX + jW - 24, jY + 27);

  const coreX = jX + 78, coreY = jY + 132;
  ctx.save(); ctx.translate(coreX, coreY);
  const isActive = state.jarvisStatus === 'LISTENING' || state.jarvisStatus === 'SPEAKING' || state.jarvisStatus === 'THINKING';
  const waveAmp = isActive ? (Math.sin(time * 14) * 8 + 8) : 2;
  drawArc(0, 0, 42 + waveAmp * 0.4, 0, Math.PI * 2, statusColor, 3);
  drawArc(0, 0, 28 - waveAmp * 0.2, time * 2, time * 2 + Math.PI * 1.4, p.accent, 2.5);
  ctx.beginPath(); ctx.arc(0, 0, 10 + waveAmp * 0.3, 0, Math.PI * 2);
  ctx.fillStyle = statusColor; ctx.fill();
  ctx.restore();

  ctx.textAlign = 'left';
  if (state.jarvisUserTranscript) {
    ctx.fillStyle = '#94a3b8'; ctx.font = 'italic 16px monospace';
    ctx.fillText(`PILOT: "${state.jarvisUserTranscript}"`, jX + 148, jY + 68);
  }
  ctx.fillStyle = p.accent; ctx.font = 'bold 19px sans-serif';
  wrapText(state.jarvisResponse, jX + 148, jY + 102, jW - 175, 27, 4);

  layerBegin('reticle');
  if (state.mode === 'SCAN') {
    const scanY = 140 + ((Math.sin(time * 2.2) + 1) / 2) * (HUD_H - 280);
    const grad = ctx.createLinearGradient(0, scanY - 30, 0, scanY + 30);
    grad.addColorStop(0, 'rgba(167, 139, 250, 0)');
    grad.addColorStop(0.5, 'rgba(167, 139, 250, 0.35)');
    grad.addColorStop(1, 'rgba(167, 139, 250, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(150, scanY - 30, HUD_W - 300, 60);
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  drawCustomElements(time);
  drawToast(p);

  if (state.bootProgress < 1) {
    const alpha = 1 - state.bootProgress;
    ctx.fillStyle = `rgba(8, 12, 18, ${alpha * 0.85})`;
    ctx.fillRect(0, 0, HUD_W, HUD_H);
    ctx.fillStyle = p.accent; ctx.font = 'bold 34px monospace'; ctx.textAlign = 'center';
    ctx.fillText(`INITIALIZING MARK VII + J.A.R.V.I.S... ${Math.round(state.bootProgress * 100)}%`, cx, cy);
    ctx.fillRect(cx - 250, cy + 30, 500 * state.bootProgress, 8);
  }

  hudTexture.needsUpdate = true;
}

const btnAR = document.getElementById('btn-enter-ar');
const btnVR = document.getElementById('btn-enter-vr');
const btnDesktop = document.getElementById('btn-desktop-preview');
const xrStatusEl = document.getElementById('xr-status');
const arStatusEl = document.getElementById('ar-status');
const overlayEl = document.getElementById('overlay');
const desktopJarvisBar = document.getElementById('desktop-jarvis-bar');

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
    desktopJarvisBar.classList.add('hidden');
    audio.playBoot();

    session.addEventListener('end', () => {
      overlayEl.classList.remove('hidden');
      vrEnvironment.visible = false;
      scene.background = null;
      state.isVRMode = false;
      stopSpeaking();
    });
  } catch (err) {
    console.error(err);
    xrStatusEl.textContent = 'CHYBA: ' + err.message;
  }
}

btnAR.addEventListener('click', () => startXRSession('immersive-ar'));
btnVR.addEventListener('click', () => startXRSession('immersive-vr'));

function exitPreview() {
  overlayEl.classList.remove('hidden');
  desktopJarvisBar.classList.add('hidden');
  vrEnvironment.visible = false;
  scene.background = null;
  state.isVRMode = false;
  stopSpeaking();
}

btnDesktop.addEventListener('click', async () => {
  await requestOrientationPermission();
  state.isVRMode = true;
  vrEnvironment.visible = true;
  scene.background = new THREE.Color(0x070a0f);
  state.bootProgress = 0;
  overlayEl.classList.add('hidden');
  desktopJarvisBar.classList.remove('hidden');
  audio.playBoot();
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const clock = new THREE.Clock();
const targetCamPos = new THREE.Vector3();
const targetCamQuat = new THREE.Quaternion();
const prevCamQuat = new THREE.Quaternion();
const deltaQuat = new THREE.Quaternion();
const euler = new THREE.Euler(0, 0, 0, 'YXZ');
const deltaEuler = new THREE.Euler(0, 0, 0, 'YXZ');
let firstFrame = true;
const HUD_FRAME = 1 / 30; // canvas 2048×1152 se kreslí max 30×/s (šetří GPU/baterii na Questu)
let lastHudDraw = -1;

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

  if (renderer.xr.isPresenting) {
    pollXRButtons();
  } else {
    camera.rotation.order = 'YXZ';
    camera.rotation.y = simYaw;
    camera.rotation.x = simPitch;
  }

  const xrCam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  xrCam.getWorldPosition(targetCamPos);
  xrCam.getWorldQuaternion(targetCamQuat);

  hudAnchor.position.copy(targetCamPos);
  hudAnchor.quaternion.slerp(targetCamQuat, 1 - Math.exp(-18 * dt));

  if (!firstFrame) {
    deltaQuat.copy(prevCamQuat).invert().multiply(targetCamQuat);
    deltaEuler.setFromQuaternion(deltaQuat, 'YXZ');
    const k = 1 - Math.exp(-14 * dt); // vyhlazení šumu
    state.gyroRate.x += (deltaEuler.x / dt - state.gyroRate.x) * k;
    state.gyroRate.y += (deltaEuler.y / dt - state.gyroRate.y) * k;
    state.gyroRate.z += (deltaEuler.z / dt - state.gyroRate.z) * k;
    const totalRadPerSec = Math.hypot(state.gyroRate.x, state.gyroRate.y, state.gyroRate.z);
    state.angularVelDeg = THREE.MathUtils.radToDeg(totalRadPerSec);
  }
  prevCamQuat.copy(targetCamQuat);
  firstFrame = false;

  euler.setFromQuaternion(targetCamQuat, 'YXZ');
  state.rawYawDeg = -THREE.MathUtils.radToDeg(euler.y);
  state.pitch = euler.x;
  state.roll = euler.z;
  state.pitchDeg = THREE.MathUtils.radToDeg(euler.x);
  state.rollDeg = THREE.MathUtils.radToDeg(euler.z);

  if (state.magHeading !== null) {
    const diff = ((state.magHeading - state.heading + 540) % 360) - 180; // nejkratší cesta přes 0°/360°
    state.heading = (state.heading + diff * (1 - Math.exp(-8 * dt)) + 360) % 360;
  } else {
    state.heading = (((state.rawYawDeg + state.northOffsetDeg) % 360) + 360) % 360;
  }
  if (state.heartRate > 0 && performance.now() - lastHrTime > 6000) state.heartRate = 0; // ztráta signálu

  if (vrEnvironment.visible) {
    spatialTarget.rotation.y += dt * 0.8;
    spatialTarget.rotation.x += dt * 0.4;
  }

  if (elapsed - lastHudDraw >= HUD_FRAME) {
    lastHudDraw = elapsed;
    renderHudCanvas(elapsed);
  }
  renderer.render(scene, camera);
});
