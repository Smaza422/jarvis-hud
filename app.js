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
