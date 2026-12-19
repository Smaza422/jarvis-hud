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

// Detailní mesh model ruky, každá ruka jiná výrazná barva.
function makeFactory(color) {
  return new XRHandModelFactory(null, (object) => {
    object.traverse((node) => {
      if (node.isSkinnedMesh || node.isMesh) {
        node.material = new THREE.MeshStandardMaterial({
          color,
          emissive: color,
          emissiveIntensity: 0.55,
          roughness: 0.25,
          metalness: 0.1,
          transparent: true,
          opacity: 0.92,
        });
        node.castShadow = false;
        node.receiveShadow = false;
      }
    });
  });
}

const factories = [makeFactory(0x00d4ff), makeFactory(0xff2ea6)];

for (let i = 0; i < 2; i++) {
  const hand = renderer.xr.getHand(i);
  hand.add(factories[i].createHandModel(hand, 'mesh'));
  scene.add(hand);
}

renderer.setAnimationLoop(() => renderer.render(scene, camera));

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
