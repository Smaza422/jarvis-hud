import * as THREE from 'three';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';

const statusEl = document.getElementById('status');
const startBtn = document.getElementById('start');
const ui = document.getElementById('ui');

const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x000000, 0);
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = null;
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 20);
scene.add(new THREE.HemisphereLight(0xffffff, 0x223344, 2.2));
const sun = new THREE.DirectionalLight(0xffffff, 2.5);
sun.position.set(1, 2, 1);
scene.add(sun);

// --- Chytré zpracování rukou ---
// Adaptivní vyhlazení (1€ princip): pomalý pohyb = silné vyhlazení proti chvění,
// rychlý pohyb = slabé vyhlazení, takže ruka nezaostává. Plus krátká predikce,
// odmítnutí fyzikálně nemožných skoků a podržení poslední dobré pózy při zakrytí.
const FINGERS = ['index', 'middle', 'ring', 'pinky'];

function patchHandModel(handModel) {
  const mc = handModel.motionController;
  if (!mc || mc.__patched) return;
  mc.__patched = true;
  const state = new Map(); // jointName -> {pos, quat, vel, lastGood, missingSince}
  let lastTime = performance.now();

  mc.updateMesh = () => {
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;
    const joints = mc.controller.joints;
    if (!joints) return;

    // Detekce pěsti: konečky prstů blízko zápěstí oproti kloubům prstů.
    let fist = false;
    const wrist = joints['wrist'];
    if (wrist && wrist.visible) {
      let curled = 0;
      for (const f of FINGERS) {
        const tip = joints[`${f}-finger-tip`];
        const knuckle = joints[`${f}-finger-phalanx-proximal`];
        if (tip && knuckle && tip.visible && knuckle.visible) {
          const tipDist = tip.position.distanceTo(wrist.position);
          const knuckleDist = knuckle.position.distanceTo(wrist.position);
          if (tipDist < knuckleDist * 1.15) curled++;
        }
      }
      fist = curled >= 3;
    }

    for (const bone of mc.bones) {
      if (!bone) continue;
      const joint = joints[bone.jointName];
      let s = state.get(bone.jointName);
      if (!s) {
        s = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), vel: new THREE.Vector3(), init: false, missingSince: 0 };
        state.set(bone.jointName, s);
      }
      const isFinger = bone.jointName.includes('finger') || bone.jointName.includes('thumb');

      if (!joint || !joint.visible) {
        // Zakrytá ruka/prst: podrž poslední dobrou pózu, nic si nevymýšlej.
        if (!s.missingSince) s.missingSince = now;
        if (s.init) { bone.position.copy(s.pos); bone.quaternion.copy(s.quat); }
        continue;
      }
      s.missingSince = 0;

      if (!s.init) {
        s.pos.copy(joint.position); s.quat.copy(joint.quaternion); s.vel.set(0, 0, 0); s.init = true;
        bone.position.copy(s.pos); bone.quaternion.copy(s.quat);
        continue;
      }

      // Odmítnutí nemožného skoku (chyba trackingu při zakrytí).
      const jump = joint.position.distanceTo(s.pos);
      const maxJump = 0.35 * dt * 60 / 60 + 0.08; // ~8 cm + pohyb za snímek
      if (jump > 0.25) {
        // Velký skok = pravděpodobně znovu nalezená ruka jinde; přesuň se plynule rychle.
        s.pos.lerp(joint.position, 0.5);
        s.quat.slerp(joint.quaternion, 0.5);
        s.vel.set(0, 0, 0);
        bone.position.copy(s.pos); bone.quaternion.copy(s.quat);
        continue;
      }

      // Rychlost z vyhlazené pozice.
      const rawVel = joint.position.clone().sub(s.pos).divideScalar(dt);
      s.vel.lerp(rawVel, 0.35);
      const speed = s.vel.length();

      // Adaptivní faktor: klid -> 0.25 (hladké), rychlý pohyb -> 0.85 (bez zpoždění).
      let alpha = THREE.MathUtils.clamp(0.25 + speed * 1.6, 0.25, 0.85);
      if (fist && isFinger) alpha *= 0.35; // v pěsti prsty skoro zmraz, ať se nerozhodí
      if (!isFinger) alpha = Math.min(1, alpha * 1.3); // zápěstí reaguje rychleji

      // Krátká predikce dopředu podle rychlosti (max ~12 ms), ať model nezaostává.
      const predicted = joint.position.clone().addScaledVector(s.vel, 0.012);
      s.pos.lerp(predicted, alpha);
      s.quat.slerp(joint.quaternion, Math.min(1, alpha * 1.1));

      bone.position.copy(s.pos);
      bone.quaternion.copy(s.quat);
    }
  };
}

function makeFactory(color) {
  return new XRHandModelFactory(null, (object) => {
    object.traverse((node) => {
      if (node.isSkinnedMesh || node.isMesh) {
        node.material = new THREE.MeshStandardMaterial({
          color, emissive: color, emissiveIntensity: 0.55,
          roughness: 0.25, metalness: 0.1, transparent: true, opacity: 0.92,
        });
        node.castShadow = false;
        node.receiveShadow = false;
      }
    });
  });
}

const factories = [makeFactory(0x00d4ff), makeFactory(0xff2ea6)];
const handModels = [];
for (let i = 0; i < 2; i++) {
  const hand = renderer.xr.getHand(i);
  const model = factories[i].createHandModel(hand, 'mesh');
  hand.add(model);
  scene.add(hand);
  handModels.push(model);
}

renderer.setAnimationLoop(() => {
  for (const m of handModels) patchHandModel(m);
  renderer.render(scene, camera);
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

async function start() {
  if (!navigator.xr) {
    statusEl.textContent = 'Tenhle prohlížeč neumí WebXR. Otevři stránku v prohlížeči na Meta Questu.';
    return;
  }
  const supported = await navigator.xr.isSessionSupported('immersive-ar').catch(() => false);
  if (!supported) {
    statusEl.textContent = 'Passthrough (immersive-ar) tu není podporovaný. Otevři stránku na Meta Questu.';
    return;
  }
  startBtn.disabled = true;
  statusEl.textContent = 'Spouštím…';
  try {
    const session = await navigator.xr.requestSession('immersive-ar', {
      optionalFeatures: ['hand-tracking', 'local-floor'],
    });
    session.addEventListener('end', () => {
      ui.style.display = 'flex';
      startBtn.disabled = false;
      statusEl.textContent = '';
    });
    await renderer.xr.setSession(session);
    ui.style.display = 'none';
  } catch (e) {
    startBtn.disabled = false;
    statusEl.textContent = 'Nepodařilo se spustit: ' + e.message;
  }
}

startBtn.addEventListener('click', start);

// --- Doctor Strange mandala ---
function mandalaTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 1024;
  const x = c.getContext('2d');
  x.translate(512, 512);
  x.strokeStyle = '#ffb347'; x.fillStyle = '#ffb347';
  x.shadowColor = '#ff7a00'; x.shadowBlur = 18;
  for (const [r, w] of [[480, 10], [440, 4], [330, 6], [300, 3], [190, 5], [150, 3]]) {
    x.lineWidth = w; x.beginPath(); x.arc(0, 0, r, 0, Math.PI * 2); x.stroke();
  }
  // runy kolem dokola
  x.font = 'bold 44px serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  const runes = 'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛗᛚᛜᛞᛟ';
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    x.save(); x.rotate(a); x.translate(0, -385); x.fillText(runes[i % runes.length], 0, 0); x.restore();
  }
  // vnitřní geometrie: dva trojúhelníky + čtverec
  x.lineWidth = 5;
  for (const rot of [0, Math.PI]) {
    x.beginPath();
    for (let i = 0; i <= 3; i++) {
      const a = rot + (i / 3) * Math.PI * 2 - Math.PI / 2;
      const px = Math.cos(a) * 300, py = Math.sin(a) * 300;
      i === 0 ? x.moveTo(px, py) : x.lineTo(px, py);
    }
    x.stroke();
  }
  x.beginPath();
  for (let i = 0; i <= 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const px = Math.cos(a) * 190, py = Math.sin(a) * 190;
    i === 0 ? x.moveTo(px, py) : x.lineTo(px, py);
  }
  x.stroke();
  // paprsky
  x.lineWidth = 3;
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    x.beginPath();
    x.moveTo(Math.cos(a) * 330, Math.sin(a) * 330);
    x.lineTo(Math.cos(a) * 440, Math.sin(a) * 440);
    x.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  return tex;
}

const mandala = new THREE.Group();
const mandalaTex = mandalaTexture();
const mandalaLayers = [];
for (const [scale, speed, opacity] of [[1, 0.6, 0.95], [0.72, -1.1, 0.8], [0.45, 1.7, 0.9]]) {
  const mat = new THREE.MeshBasicMaterial({
    map: mandalaTex, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  mesh.scale.setScalar(scale);
  mandala.add(mesh);
  mandalaLayers.push({ mesh, mat, speed, opacity });
}
// jiskry kolem obvodu
const sparkCount = 400;
const sparkPos = new Float32Array(sparkCount * 3);
const sparkSeed = new Float32Array(sparkCount);
for (let i = 0; i < sparkCount; i++) sparkSeed[i] = Math.random();
const sparkGeo = new THREE.BufferGeometry();
sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
const sparkMat = new THREE.PointsMaterial({
  color: 0xffa63d, size: 0.012, transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending, depthWrite: false,
});
const sparks = new THREE.Points(sparkGeo, sparkMat);
mandala.add(sparks);
mandala.visible = false;
scene.add(mandala);

let mandalaState = 'idle'; // idle | ready | active
let readySince = 0;
let mandalaPower = 0;

function palmCenter(hand) {
  const j = hand.joints;
  if (!j || !j['wrist'] || !j['wrist'].visible) return null;
  const pts = ['wrist', 'index-finger-metacarpal', 'middle-finger-metacarpal', 'pinky-finger-metacarpal']
    .map((n) => j[n]).filter((p) => p && p.visible);
  if (pts.length < 3) return null;
  const c = new THREE.Vector3();
  for (const p of pts) c.add(p.position);
  return c.divideScalar(pts.length);
}

function updateMandala(time) {
  const hands = [renderer.xr.getHand(0), renderer.xr.getHand(1)];
  const a = palmCenter(hands[0]);
  const b = palmCenter(hands[1]);
  const now = performance.now();

  if (a && b) {
    const dist = a.distanceTo(b);
    if (mandalaState === 'idle' && dist < 0.16) { mandalaState = 'ready'; readySince = now; }
    if (mandalaState === 'ready') {
      if (dist > 0.28) mandalaState = 'idle';
      else if (now - readySince > 250 && dist > 0.20) mandalaState = 'active';
    }
    if (mandalaState === 'active') {
      if (dist < 0.10) mandalaState = 'idle';
      const mid = a.clone().add(b).multiplyScalar(0.5);
      mandala.position.lerp(mid, 0.35);
      const size = THREE.MathUtils.clamp(dist * 0.55, 0.08, 0.6);
      mandala.scale.setScalar(THREE.MathUtils.lerp(mandala.scale.x || size, size, 0.25));
      mandalaPower = Math.min(1, mandalaPower + 0.04);
    }
  } else if (mandalaState !== 'active') {
    mandalaState = 'idle';
  }
  if (mandalaState !== 'active') mandalaPower = Math.max(0, mandalaPower - 0.03);

  mandala.visible = mandalaPower > 0.01;
  if (!mandala.visible) return;
  // mandala míří k hlavě
  const camPos = new THREE.Vector3();
  camera.getWorldPosition(camPos);
  mandala.lookAt(camPos);
  for (const layer of mandalaLayers) {
    layer.mesh.rotation.z += layer.speed * 0.016;
    layer.mat.opacity = layer.opacity * mandalaPower;
  }
  sparkMat.opacity = mandalaPower;
  for (let i = 0; i < sparkCount; i++) {
    const seed = sparkSeed[i];
    const ang = seed * Math.PI * 2 + time * (0.5 + seed);
    const r = 0.48 + 0.08 * Math.sin(time * 3 + seed * 40);
    sparkPos[i * 3] = Math.cos(ang) * r;
    sparkPos[i * 3 + 1] = Math.sin(ang) * r;
    sparkPos[i * 3 + 2] = (seed - 0.5) * 0.05;
  }
  sparkGeo.attributes.position.needsUpdate = true;
}

// zapoj do render smyčky
const clock = new THREE.Clock();
const prevLoop = renderer.getAnimationLoop ? null : null;
renderer.setAnimationLoop(() => {
  for (const m of handModels) patchHandModel(m);
  updateMandala(clock.getElapsedTime());
  renderer.render(scene, camera);
});

// --- Odhození mandaly ---
// Sleduj rychlost středu mezi rukama; při prudkém pohybu mandala odletí.
let prevMid = null;
let midVel = new THREE.Vector3();
let thrown = null; // {pos, vel, spin}
const _origUpdateMandala = updateMandala;
updateMandala = function (time) {
  const hands = [renderer.xr.getHand(0), renderer.xr.getHand(1)];
  const a = palmCenter(hands[0]);
  const b = palmCenter(hands[1]);
  if (a && b && mandalaState === 'active' && !thrown) {
    const mid = a.clone().add(b).multiplyScalar(0.5);
    if (prevMid) {
      const v = mid.clone().sub(prevMid).divideScalar(1 / 72);
      midVel.lerp(v, 0.4);
      if (midVel.length() > 1.6) {
        thrown = { vel: midVel.clone(), spin: (Math.random() - 0.5) * 6 };
        mandalaState = 'idle';
      }
    }
    prevMid = mid;
  } else if (mandalaState !== 'active') {
    prevMid = null;
    midVel.set(0, 0, 0);
  }

  if (thrown) {
    mandala.visible = true;
    mandalaPower = Math.max(0, mandalaPower - 0.004);
    mandala.position.addScaledVector(thrown.vel, 1 / 72);
    thrown.vel.multiplyScalar(0.985);
    thrown.vel.y -= 0.15 / 72; // mírný pokles
    mandala.rotation.z += thrown.spin / 72;
    for (const layer of mandalaLayers) {
      layer.mesh.rotation.z += layer.speed * 0.016;
      layer.mat.opacity = layer.opacity * mandalaPower;
    }
    sparkMat.opacity = mandalaPower;
    if (mandalaPower <= 0.01 || mandala.position.length() > 8) {
      thrown = null;
      mandala.visible = false;
    }
    return;
  }
  _origUpdateMandala(time);
};

// --- Portál: velká mandala po odhození drží před tebou, dokud držíš ruce od sebe ---
const _updateMandalaV7 = updateMandala;
let portal = null; // {pos, size}
updateMandala = function (time) {
  const hands = [renderer.xr.getHand(0), renderer.xr.getHand(1)];
  const a = palmCenter(hands[0]);
  const b = palmCenter(hands[1]);

  // zachyť odhození velké mandaly -> portál
  if (thrown && !portal && mandala.scale.x > 0.28) {
    const camPos = new THREE.Vector3();
    camera.getWorldPosition(camPos);
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    portal = {
      pos: camPos.clone().addScaledVector(dir, 1.2),
      size: Math.max(mandala.scale.x * 2.2, 0.7),
    };
    thrown = null;
  }
  // malá mandala po odhození rychle zmizí
  if (thrown && mandala.scale.x <= 0.28) {
    mandalaPower = Math.max(0, mandalaPower - 0.05);
  }

  if (portal) {
    const holding = a && b && a.distanceTo(b) > 0.30;
    mandalaPower = THREE.MathUtils.clamp(mandalaPower + (holding ? 0.05 : -0.04), 0, 1);
    mandala.visible = mandalaPower > 0.01;
    mandala.position.lerp(portal.pos, 0.08);
    mandala.scale.setScalar(THREE.MathUtils.lerp(mandala.scale.x, portal.size, 0.06));
    const camPos = new THREE.Vector3();
    camera.getWorldPosition(camPos);
    mandala.lookAt(camPos.x, mandala.position.y, camPos.z); // svisle před tebou
    for (const layer of mandalaLayers) {
      layer.mesh.rotation.z += layer.speed * 0.016;
      layer.mat.opacity = layer.opacity * mandalaPower;
    }
    sparkMat.opacity = mandalaPower;
    if (mandalaPower <= 0.01 && !holding) portal = null;
    return;
  }
  _updateMandalaV7(time);
};

// --- Kreslení kruhu jednou rukou kolem druhé ---
let circleTrail = []; // body dráhy kreslící ruky
let circlePortal = null;
const trailGeo = new THREE.BufferGeometry();
const trailPos = new Float32Array(300 * 3);
trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
const trailMat = new THREE.PointsMaterial({
  color: 0xffb347, size: 0.015, transparent: true, opacity: 0.95,
  blending: THREE.AdditiveBlending, depthWrite: false,
});
const trail = new THREE.Points(trailGeo, trailMat);
trail.visible = false;
trail.frustumCulled = false;
scene.add(trail);

const _updateMandalaV8 = updateMandala;
updateMandala = function (time) {
  const hands = [renderer.xr.getHand(0), renderer.xr.getHand(1)];
  const a = palmCenter(hands[0]);
  const b = palmCenter(hands[1]);

  if (a && b && mandalaState !== 'active' && !portal && !thrown) {
    // jedna ruka v klidu před sebou, druhá kreslí
    const still = a; const drawing = b;
    const last = circleTrail[circleTrail.length - 1];
    if (!last || last.distanceTo(drawing) > 0.02) {
      circleTrail.push(drawing.clone());
      if (circleTrail.length > 300) circleTrail.shift();
    }
    // detekce uzavřeného kruhu: dráha dlouhá a konec blízko začátku
    if (circleTrail.length > 25) {
      const start = circleTrail[0];
      const end = circleTrail[circleTrail.length - 1];
      let pathLen = 0;
      for (let i = 1; i < circleTrail.length; i++) pathLen += circleTrail[i].distanceTo(circleTrail[i - 1]);
      if (pathLen > 0.9 && end.distanceTo(start) < 0.12) {
        const center = new THREE.Vector3();
        for (const p of circleTrail) center.add(p);
        center.divideScalar(circleTrail.length);
        let radius = 0;
        for (const p of circleTrail) radius = Math.max(radius, p.distanceTo(center));
        circlePortal = { pos: center, size: radius * 2 };
        circleTrail = [];
      }
    }
    // vykresli stopu
    trail.visible = circleTrail.length > 1;
    for (let i = 0; i < 300; i++) {
      const p = circleTrail[Math.min(i, circleTrail.length - 1)] || drawing;
      trailPos[i * 3] = p.x; trailPos[i * 3 + 1] = p.y; trailPos[i * 3 + 2] = p.z;
    }
    trailGeo.attributes.position.needsUpdate = true;
  } else {
    trail.visible = false;
    if (!a || !b) circleTrail = [];
  }

  if (circlePortal) {
    mandalaPower = Math.min(1, mandalaPower + 0.05);
    mandala.visible = true;
    mandala.position.lerp(circlePortal.pos, 0.15);
    mandala.scale.setScalar(THREE.MathUtils.lerp(mandala.scale.x, circlePortal.size, 0.1));
    const camPos = new THREE.Vector3();
    camera.getWorldPosition(camPos);
    mandala.lookAt(camPos);
    for (const layer of mandalaLayers) {
      layer.mesh.rotation.z += layer.speed * 0.016;
      layer.mat.opacity = layer.opacity * mandalaPower;
    }
    sparkMat.opacity = mandalaPower;
    return;
  }
  _updateMandalaV8(time);
};

// --- Prázdný kruh místo mandaly po nakreslení ---
const ringMat = new THREE.MeshBasicMaterial({
  color: 0xffa63d, transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
});
const ring = new THREE.Mesh(new THREE.RingGeometry(0.46, 0.5, 96), ringMat);
ring.visible = false;
scene.add(ring);
const ring2Mat = ringMat.clone();
const ring2 = new THREE.Mesh(new THREE.RingGeometry(0.40, 0.42, 96), ring2Mat);
ring2.visible = false;
scene.add(ring2);

const _updateMandalaV9 = updateMandala;
updateMandala = function (time) {
  const hadCircle = !!circlePortal;
  _updateMandalaV9(time);
  if (circlePortal) {
    // schovej mandalu, ukaž jen prázdný kruh
    mandala.visible = false;
    ring.visible = ring2.visible = true;
    ring.position.copy(mandala.position);
    ring2.position.copy(mandala.position);
    ring.scale.setScalar(mandala.scale.x);
    ring2.scale.setScalar(mandala.scale.x);
    const camPos = new THREE.Vector3();
    camera.getWorldPosition(camPos);
    ring.lookAt(camPos);
    ring2.lookAt(camPos);
    ringMat.opacity = 0.95 * mandalaPower;
    ring2Mat.opacity = 0.6 * mandalaPower;
  } else {
    ring.visible = ring2.visible = false;
  }
};

// --- Oprava stopy: tečky jen při kreslení kruhu, pak pravidelný kruh ---
let lastDrawMove = 0;
let prevDrawing = null;
const _updateMandalaV10 = updateMandala;
updateMandala = function (time) {
  const hands = [renderer.xr.getHand(0), renderer.xr.getHand(1)];
  const a = palmCenter(hands[0]);
  const b = palmCenter(hands[1]);
  const now = performance.now();

  if (a && b) {
    if (prevDrawing && b.distanceTo(prevDrawing) > 0.008) lastDrawMove = now;
    prevDrawing = b.clone();
    // když kreslící ruka stojí, stopu smaž
    if (now - lastDrawMove > 600) circleTrail = [];
    // stopa jen když je kreslící ruka blízko druhé ruky (kreslí kolem ní)
    if (a.distanceTo(b) > 0.45) circleTrail = [];
  } else {
    circleTrail = [];
    prevDrawing = null;
  }

  _updateMandalaV10(time);

  // stopu ukazuj jen když se fakt kreslí
  trail.visible = circleTrail.length > 3 && now - lastDrawMove < 600 && !circlePortal;
};

// --- Efekty prázdného kruhu: pulz, záře, jiskry po obvodu, rotující runy ---
const ringGlowMat = new THREE.MeshBasicMaterial({
  color: 0xff7a00, transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
});
const ringGlow = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.56, 96), ringGlowMat);
ringGlow.visible = false;
scene.add(ringGlow);

// runy na kruhu
function ringRunesTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 1024;
  const x = c.getContext('2d');
  x.translate(512, 512);
  x.fillStyle = '#ffb347'; x.shadowColor = '#ff7a00'; x.shadowBlur = 14;
  x.font = 'bold 52px serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  const runes = 'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛗᛚᛜᛞᛟ';
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    x.save(); x.rotate(a); x.translate(0, -462); x.fillText(runes[i % runes.length], 0, 0); x.restore();
  }
  return new THREE.CanvasTexture(c);
}
const ringRunesMat = new THREE.MeshBasicMaterial({
  map: ringRunesTexture(), transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
});
const ringRunes = new THREE.Mesh(new THREE.PlaneGeometry(1.06, 1.06), ringRunesMat);
ringRunes.visible = false;
scene.add(ringRunes);

// jiskry po obvodu kruhu
const ringSparkCount = 260;
const ringSparkPos = new Float32Array(ringSparkCount * 3);
const ringSparkSeed = new Float32Array(ringSparkCount);
for (let i = 0; i < ringSparkCount; i++) ringSparkSeed[i] = Math.random();
const ringSparkGeo = new THREE.BufferGeometry();
ringSparkGeo.setAttribute('position', new THREE.BufferAttribute(ringSparkPos, 3));
const ringSparkMat = new THREE.PointsMaterial({
  color: 0xffc266, size: 0.014, transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending, depthWrite: false,
});
const ringSparks = new THREE.Points(ringSparkGeo, ringSparkMat);
ringSparks.visible = false;
ringSparks.frustumCulled = false;
scene.add(ringSparks);

const _updateMandalaV11 = updateMandala;
updateMandala = function (time) {
  _updateMandalaV11(time);
  if (circlePortal && ring.visible) {
    const pulse = 1 + 0.03 * Math.sin(time * 4);
    ringGlow.visible = ringRunes.visible = ringSparks.visible = true;
    for (const obj of [ringGlow, ringRunes, ringSparks]) {
      obj.position.copy(ring.position);
      obj.quaternion.copy(ring.quaternion);
      obj.scale.setScalar(ring.scale.x * pulse);
    }
    ringRunes.rotation.z = time * 0.35;
    ringGlowMat.opacity = (0.28 + 0.14 * Math.sin(time * 4)) * mandalaPower;
    ringRunesMat.opacity = 0.9 * mandalaPower;
    ringSparkMat.opacity = mandalaPower;
    for (let i = 0; i < ringSparkCount; i++) {
      const seed = ringSparkSeed[i];
      const ang = seed * Math.PI * 2 + time * (0.8 + seed * 1.4);
      const r = 0.48 + 0.035 * Math.sin(time * 5 + seed * 50);
      ringSparkPos[i * 3] = Math.cos(ang) * r;
      ringSparkPos[i * 3 + 1] = Math.sin(ang) * r;
      ringSparkPos[i * 3 + 2] = (seed - 0.5) * 0.04;
    }
    ringSparkGeo.attributes.position.needsUpdate = true;
  } else {
    ringGlow.visible = ringRunes.visible = ringSparks.visible = false;
  }
};
