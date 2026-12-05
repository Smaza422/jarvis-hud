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
  get palette() { return PALETTES[this.mode]; },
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
  jarvisResponse: 'Systémy Mark VII připraveny, pane. Klikněte na POVOLIT MIKROFON nebo zadejte dotaz.',
  chatHistory: [],

  targetLocked: false,
  pulseActive: 0,
  isVRMode: false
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

async function callGemini(contents, { temperature = 0.6, noThinking = false, onText = () => {}, tried = [] } = {}) {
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
        systemInstruction: { parts: [{ text: buildJarvisSystemInstruction() }] },
        contents,
        generationConfig
      })
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      const msg = e?.error?.message || `HTTP ${res.status}`;
      if (generationConfig.thinkingConfig && /think/i.test(msg)) {
        return callGemini(contents, { temperature, noThinking: true, onText, tried });
      }
      const next = MODEL_FALLBACKS.find(m => m !== model && !tried.includes(m));
      if (next && (res.status === 429 || res.status === 404 || /quota|not found|not supported/i.test(msg))) {
        console.warn(`Model ${model} nedostupný (${msg}), přepínám na ${next}`);
        state.jarvisResponse = `Model ${model} je nedostupný (limit), přepínám na ${next}...`;
        switchModel(next);
        return callGemini(contents, { temperature, noThinking, onText, tried: [...tried, model] });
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
  return t.replace(/\[CMD:[A-Z0-9_:]*\]/g, '').replace(/\[[^\]]*$/, '')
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
    const spoken = cleanReply(reply);
    const clean = spoken.trim() || 'Rozkaz proveden, pane.';
    // historie vždy v párech user/model a začíná rolí user (Gemini to vyžaduje)
    state.chatHistory = [
      ...state.chatHistory,
      { role: 'user', parts: [{ text: transcript || label }] },
      { role: 'model', parts: [{ text: clean }] }
    ].slice(-8);
    state.jarvisResponse = clean;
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
  const p = (text || '').trim();
  if (!p) return Promise.resolve();
  state.jarvisUserTranscript = p;
  return runJarvis([{ text: p }], p, false);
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
  return runJarvis([
    { inlineData: { mimeType: type, data } },
    { text: 'Odpověz přesně v tomto formátu (dvě řádky):\nPŘEPIS: <doslovný přepis hlasového pokynu pilota>\nODPOVĚĎ: <tvoje odpověď>' }
  ], '[HLASOVÝ VSTUP]', true);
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
  ctx.globalAlpha = 0.55;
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

  if (state.mode === 'SCAN') {
    const scanY = 140 + ((Math.sin(time * 2.2) + 1) / 2) * (HUD_H - 280);
    const grad = ctx.createLinearGradient(0, scanY - 30, 0, scanY + 30);
    grad.addColorStop(0, 'rgba(167, 139, 250, 0)');
    grad.addColorStop(0.5, 'rgba(167, 139, 250, 0.35)');
    grad.addColorStop(1, 'rgba(167, 139, 250, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(150, scanY - 30, HUD_W - 300, 60);
  }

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
