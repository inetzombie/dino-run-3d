import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';
import { RGBELoader } from 'three/addons/RGBELoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SoundEngine } from './audio.js';
import { DustSystem } from './particles.js';
import { createSaguaro, createCactusCluster, createRockCluster, createPterosaur, animatePterosaur } from './props.js';
import { TRexController } from './trex.js';
import { DesertEnvironment } from './environment.js';

const STORAGE_HI_KEY = 'dino_run_3d_hi_score_v1';
const LANES = [-3.2, 0, 3.2];
const BASE_SPEED = 17.5;
const MAX_SPEED = 40.0;
const GRAVITY = -38.0;
const JUMP_VEL = 17.2;
const FAST_FALL_GRAVITY = -92.0;

const isTouchDevice = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0) || window.matchMedia('(pointer: coarse)').matches;
const isMobile = isTouchDevice || window.innerWidth < 768;

// Custom Arizona Desert Grade + Subtle Vignette + Distant Horizon Heat Shimmer
const DesertGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uHeatStrength: { value: 0.0012 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uHeatStrength;
    varying vec2 vUv;
    void main() {
      vec2 uv = vUv;
      // Subtle desert heat shimmer band near the distant horizon (y ~ 0.44..0.60)
      float band = exp(-pow((uv.y - 0.52) / 0.09, 2.0));
      uv.x += sin(uv.y * 95.0 + uTime * 5.5) * uHeatStrength * band;

      vec4 tex = texture2D(tDiffuse, uv);
      vec3 col = tex.rgb;

      // Subtle warm Arizona desert grade (richer sunlit highlights, slight filmic contrast)
      col *= vec3(1.035, 1.005, 0.965);
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.14);

      // Soft cinematic vignette
      vec2 d = vUv - 0.5;
      float vig = 1.0 - dot(d, d) * 0.42;
      col *= clamp(vig, 0.72, 1.0);

      gl_FragColor = vec4(col, tex.a);
    }
  `,
};

// DOM refs
const canvas = document.getElementById('game-canvas');
const loadingScreen = document.getElementById('loading-screen');
const loadingStatus = document.getElementById('loading-status');
const hud = document.getElementById('hud');
const todPill = document.getElementById('tod-pill');
const fpsPill = document.getElementById('fps-pill');
const scoreVal = document.getElementById('score-val');
const hiScoreVal = document.getElementById('hi-score-val');
const milestoneToast = document.getElementById('milestone-toast');
const startScreen = document.getElementById('start-screen');
const startHi = document.getElementById('start-hi');
const startHiVal = document.getElementById('start-hi-val');
const pauseScreen = document.getElementById('pause-screen');
const gameoverScreen = document.getElementById('gameover-screen');
const finalScoreEl = document.getElementById('final-score');
const finalHiEl = document.getElementById('final-hi');
const finalSpeedEl = document.getElementById('final-speed');
const newRecordBadge = document.getElementById('new-record-badge');
const touchBar = document.getElementById('touch-bar');

const btnStart = document.getElementById('btn-start');
const btnRestart = document.getElementById('btn-restart');
const btnPause = document.getElementById('btn-pause');
const btnResume = document.getElementById('btn-resume');
const btnPauseRestart = document.getElementById('btn-pause-restart');
const btnSound = document.getElementById('btn-sound');
const btnQuality = document.getElementById('btn-quality');
const touchDuck = document.getElementById('touch-duck');
const touchJump = document.getElementById('touch-jump');

// Three.js Renderer
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: !isMobile,
  powerPreference: 'high-performance',
});
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.04;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.2, 440);

// Post-processing pipeline (auto-off on LOW quality or if FPS dips on mobile!)
const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(scene, camera);
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(Math.floor(window.innerWidth / 2), Math.floor(window.innerHeight / 2)),
  0.18, // gentle bloom on sun highlights
  0.45,
  0.86
);
const gradePass = new ShaderPass(DesertGradeShader);
const outputPass = new OutputPass();
composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(gradePass);
composer.addPass(outputPass);

let qualityMode = 'AUTO'; // AUTO | HIGH | LOW
let usePostFX = !isMobile;

function applyQuality() {
  let cap = isMobile ? 1.5 : 2.0;
  if (qualityMode === 'HIGH') {
    cap = 2.0;
    usePostFX = true;
  } else if (qualityMode === 'LOW') {
    cap = 1.0;
    usePostFX = false;
  } else {
    usePostFX = !isMobile;
  }
  const pr = Math.min(window.devicePixelRatio || 1, cap);
  renderer.setPixelRatio(pr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.shadowMap.enabled = qualityMode !== 'LOW';
  composer.setPixelRatio(pr);
  composer.setSize(window.innerWidth, window.innerHeight);
  bloomPass.resolution.set(Math.floor(window.innerWidth / 2), Math.floor(window.innerHeight / 2));
  btnQuality.textContent = qualityMode;
}
applyQuality();

// Core subsystems
const sound = new SoundEngine();
const dust = new DustSystem(scene, isMobile ? 70 : 120, isMobile ? 100 : 180);
const env = new DesertEnvironment(scene, renderer, isMobile);
const trex = new TRexController();

// Obstacle Pool (zero GC allocations during gameplay)
const obstaclePools = { saguaro: [], cluster: [], rock: [], ptero: [] };
const activeObstacles = [];

function buildObstaclePools(rockPrototypes) {
  for (let i = 0; i < 10; i++) {
    const mesh = createSaguaro(2.25, true, i % 2 === 0 ? 2 : 1);
    mesh.visible = false;
    scene.add(mesh);
    obstaclePools.saguaro.push({
      type: 'saguaro', mesh, active: false, lane: 1,
      hw: 0.52, hd: 0.52, yMin: 0, yMax: 2.15, speedMult: 1.0,
    });
  }
  for (let i = 0; i < 8; i++) {
    const mesh = createCactusCluster(0.92);
    mesh.visible = false;
    scene.add(mesh);
    obstaclePools.cluster.push({
      type: 'cluster', mesh, active: false, lane: 1,
      hw: 0.85, hd: 0.62, yMin: 0, yMax: 1.9, speedMult: 1.0,
    });
  }
  for (let i = 0; i < 10; i++) {
    const mesh = createRockCluster(rockPrototypes, 0.92);
    mesh.visible = false;
    scene.add(mesh);
    obstaclePools.rock.push({
      type: 'rock', mesh, active: false, lane: 1,
      hw: 0.82, hd: 0.72, yMin: 0, yMax: 1.4, speedMult: 1.0,
    });
  }
  for (let i = 0; i < 6; i++) {
    const mesh = createPterosaur(0.95, true);
    mesh.visible = false;
    scene.add(mesh);
    obstaclePools.ptero.push({
      type: 'ptero', mesh, active: false, lane: 1,
      hw: 1.15, hd: 0.85, yMin: 1.88, yMax: 2.95, speedMult: 1.18,
    });
  }
}

function acquireObstacle(type) {
  const pool = obstaclePools[type];
  for (let i = 0; i < pool.length; i++) {
    if (!pool[i].active) {
      pool[i].active = true;
      pool[i].mesh.visible = true;
      activeObstacles.push(pool[i]);
      return pool[i];
    }
  }
  return null;
}

function clearObstacles() {
  for (let i = activeObstacles.length - 1; i >= 0; i--) {
    const o = activeObstacles[i];
    o.active = false;
    o.mesh.visible = false;
  }
  activeObstacles.length = 0;
}

// Game state
let gameState = 'loading';
let distance = 0;
let highScore = 0;
try { highScore = parseInt(localStorage.getItem(STORAGE_HI_KEY) || '0', 10) || 0; } catch {}
let worldSpeed = BASE_SPEED;
let maxSpeedMult = 1.0;
let nextMilestone = 100;
let toastTimer = 0;

// Player physics
let targetLane = 1;
let playerX = 0;
let playerY = 0;
let playerVy = 0;
let isJumping = false;
let duckHeldKey = false;
let duckHeldTouch = false;
let duckSwipeTimer = 0;
let laneTilt = 0;
let spawnTimer = 1.4;
let camShake = 0;
let stepShake = 0;
let introAngle = 0;
let elapsed = 0;
let strideCheckMode = false;

const _camTarget = new THREE.Vector3();
const _camLook = new THREE.Vector3();

let fpsFrames = 0;
let fpsAccum = 0;
let currentFps = 60;
let lowFpsSeconds = 0;

function isDucking() {
  return !isJumping && (duckHeldKey || duckHeldTouch || duckSwipeTimer > 0);
}

function formatScore(n) {
  return String(Math.floor(n)).padStart(5, '0');
}

function updateHighScoreUI() {
  hiScoreVal.textContent = formatScore(highScore);
  if (highScore > 0) {
    startHi.classList.remove('hidden');
    startHiVal.textContent = Math.floor(highScore).toString();
  }
}

function showToast(text) {
  milestoneToast.textContent = text;
  milestoneToast.classList.remove('hidden');
  toastTimer = 2.0;
}

function spawnWave() {
  const z = -98;
  const roll = Math.random();

  if (distance > 80 && roll < 0.27) {
    const lanesToUse = Math.random() < 0.45 ? [0, 1, 2] : [targetLane, (targetLane + 1) % 3];
    for (const ln of lanesToUse) {
      const o = acquireObstacle('ptero');
      if (o) {
        o.lane = ln;
        o.mesh.position.set(LANES[ln], 2.38, z - (ln === targetLane ? 0 : Math.random() * 4));
      }
    }
    return;
  }

  const types = ['saguaro', 'cluster', 'rock'];
  const pattern = Math.random();
  if (pattern < 0.42) {
    const t = types[Math.floor(Math.random() * types.length)];
    const o = acquireObstacle(t);
    if (o) {
      o.lane = targetLane;
      o.mesh.position.set(LANES[targetLane], 0, z);
      o.mesh.rotation.y = Math.random() * Math.PI * 2;
    }
  } else if (pattern < 0.78) {
    const openLane = Math.floor(Math.random() * 3);
    for (let ln = 0; ln < 3; ln++) {
      if (ln === openLane) continue;
      const t = types[Math.floor(Math.random() * types.length)];
      const o = acquireObstacle(t);
      if (o) {
        o.lane = ln;
        o.mesh.position.set(LANES[ln], 0, z + (Math.random() - 0.5) * 1.2);
        o.mesh.rotation.y = Math.random() * Math.PI * 2;
      }
    }
  } else {
    const t = Math.random() < 0.5 ? 'rock' : 'cluster';
    for (let ln = 0; ln < 3; ln++) {
      const o = acquireObstacle(t);
      if (o) {
        o.lane = ln;
        o.mesh.position.set(LANES[ln], 0, z);
        o.mesh.rotation.y = Math.random() * Math.PI * 2;
      }
    }
  }
}

function triggerJump() {
  if (gameState !== 'playing') return;
  sound.unlock();
  if (!isJumping) {
    isJumping = true;
    playerVy = JUMP_VEL;
    duckSwipeTimer = 0;
    trex.triggerRoar(0.85);
    sound.playJump();
    dust.emitBurst(playerX, 0, 0, worldSpeed);
  }
}

function triggerDuckPulse() {
  if (gameState !== 'playing') return;
  sound.unlock();
  if (isJumping) playerVy = Math.min(playerVy, -14);
  else {
    duckSwipeTimer = 0.68;
    sound.playDuck();
  }
}

function shiftLane(dir) {
  if (gameState !== 'playing') return;
  sound.unlock();
  const next = Math.max(0, Math.min(2, targetLane + dir));
  if (next !== targetLane) targetLane = next;
}

function startGame() {
  sound.unlock();
  strideCheckMode = false;
  clearObstacles();
  dust.reset();
  trex.reset();

  gameState = 'playing';
  distance = 0;
  worldSpeed = BASE_SPEED;
  maxSpeedMult = 1.0;
  nextMilestone = 100;
  targetLane = 1;
  playerX = 0;
  playerY = 0;
  playerVy = 0;
  isJumping = false;
  duckHeldKey = false;
  duckHeldTouch = false;
  duckSwipeTimer = 0;
  laneTilt = 0;
  spawnTimer = 1.25;
  camShake = 0;
  stepShake = 0;

  trex.root.position.set(0, 0, 0);
  env.updateTimeOfDay(0, dust);

  startScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  gameoverScreen.classList.add('hidden');
  hud.classList.remove('hidden');
  if (isTouchDevice) touchBar.classList.remove('hidden');
  scoreVal.textContent = formatScore(0);
  todPill.textContent = 'NOON · 1.0×';
}

function triggerGameOver() {
  gameState = 'gameover';
  camShake = 0.6;
  sound.playCrash();
  dust.emitBurst(playerX, 0, 0, worldSpeed * 0.4);

  const finalDist = Math.floor(distance);
  let isNewRecord = false;
  if (finalDist > highScore) {
    highScore = finalDist;
    isNewRecord = true;
    try { localStorage.setItem(STORAGE_HI_KEY, String(highScore)); } catch {}
  }
  updateHighScoreUI();

  finalScoreEl.textContent = String(finalDist);
  finalHiEl.textContent = String(Math.floor(highScore));
  finalSpeedEl.textContent = maxSpeedMult.toFixed(1);
  newRecordBadge.classList.toggle('hidden', !isNewRecord);

  touchBar.classList.add('hidden');
  gameoverScreen.classList.remove('hidden');
}

function togglePause() {
  if (gameState === 'playing') {
    gameState = 'paused';
    pauseScreen.classList.remove('hidden');
    touchBar.classList.add('hidden');
  } else if (gameState === 'paused') {
    gameState = 'playing';
    pauseScreen.classList.add('hidden');
    if (isTouchDevice) touchBar.classList.remove('hidden');
  }
}

// Keyboard input
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
    e.preventDefault();
    if (gameState === 'start' || gameState === 'gameover') startGame();
    else if (gameState === 'playing') triggerJump();
  } else if (e.code === 'ArrowDown' || e.code === 'KeyS') {
    e.preventDefault();
    if (!duckHeldKey && gameState === 'playing') {
      if (isJumping) playerVy = Math.min(playerVy, -14);
      else sound.playDuck();
    }
    duckHeldKey = true;
  } else if (e.code === 'ArrowLeft' || e.code === 'KeyA') {
    e.preventDefault(); shiftLane(-1);
  } else if (e.code === 'ArrowRight' || e.code === 'KeyD') {
    e.preventDefault(); shiftLane(1);
  } else if (e.code === 'KeyP' || e.code === 'Escape') {
    if (gameState === 'playing' || gameState === 'paused') togglePause();
  } else if (e.code === 'KeyR' && gameState === 'gameover') {
    startGame();
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'ArrowDown' || e.code === 'KeyS') duckHeldKey = false;
});

// Touch gestures
let touchStartX = 0, touchStartY = 0, touchHandled = false;
canvas.addEventListener('touchstart', (e) => {
  if (e.touches.length === 0) return;
  sound.unlock();
  touchStartX = e.touches[0].clientX;
  touchStartY = e.touches[0].clientY;
  touchHandled = false;
}, { passive: true });

canvas.addEventListener('touchmove', (e) => {
  if (touchHandled || e.touches.length === 0 || gameState !== 'playing') return;
  const dx = e.touches[0].clientX - touchStartX;
  const dy = e.touches[0].clientY - touchStartY;
  const absX = Math.abs(dx), absY = Math.abs(dy);
  if (Math.max(absX, absY) > 28) {
    touchHandled = true;
    if (absX > absY) shiftLane(dx > 0 ? 1 : -1);
    else if (dy > 0) triggerDuckPulse();
    else triggerJump();
  }
}, { passive: true });

canvas.addEventListener('touchend', () => {
  if (!touchHandled && gameState === 'playing') triggerJump();
}, { passive: true });

touchJump.addEventListener('pointerdown', (e) => { e.preventDefault(); triggerJump(); });
touchDuck.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  duckHeldTouch = true;
  if (isJumping) playerVy = Math.min(playerVy, -14);
  else sound.playDuck();
});
touchDuck.addEventListener('pointerup', () => { duckHeldTouch = false; });
touchDuck.addEventListener('pointercancel', () => { duckHeldTouch = false; });
touchDuck.addEventListener('pointerleave', () => { duckHeldTouch = false; });

btnStart.addEventListener('click', startGame);
btnRestart.addEventListener('click', startGame);
btnPause.addEventListener('click', togglePause);
btnResume.addEventListener('click', togglePause);
btnPauseRestart.addEventListener('click', startGame);

btnSound.addEventListener('click', () => {
  sound.unlock();
  sound.setMuted(!sound.muted);
  btnSound.textContent = sound.muted ? '🔇' : '🔊';
});

btnQuality.addEventListener('click', () => {
  qualityMode = qualityMode === 'AUTO' ? 'HIGH' : qualityMode === 'HIGH' ? 'LOW' : 'AUTO';
  applyQuality();
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  applyQuality();
});

function renderFrame() {
  if (usePostFX) {
    gradePass.uniforms.uTime.value = elapsed;
    composer.render();
  } else {
    renderer.render(scene, camera);
  }
}

let lastTime = performance.now();

const MAX_FRAME_DT = 0.25;
const MAX_STEP_DT = 1 / 60;

function step(dt) {
  elapsed += dt;
  if (strideCheckMode) return;

  if (toastTimer > 0) {
    toastTimer -= dt;
    if (toastTimer <= 0) milestoneToast.classList.add('hidden');
  }

  if (gameState === 'start') {
    introAngle += dt * 0.22;
    env.update(dt, 0);
    trex.update(dt, 'idle', 0, 0, null);
    dust.update(dt);

    const cx = Math.sin(introAngle) * 3.4 + 3.6;
    const cz = Math.cos(introAngle) * 1.8 - 5.4;
    camera.fov = 48;
    camera.updateProjectionMatrix();
    camera.position.set(cx, 2.35, cz);
    camera.lookAt(0, 1.85, 0.2);
    return;
  }

  if (gameState === 'paused') {
    return;
  }

  if (gameState === 'playing') {
    worldSpeed = Math.min(MAX_SPEED, BASE_SPEED + distance * 0.0115);
    const speedMult = worldSpeed / BASE_SPEED;
    if (speedMult > maxSpeedMult) maxSpeedMult = speedMult;

    distance += worldSpeed * dt * 0.65;
    scoreVal.textContent = formatScore(distance);

    const todName = env.updateTimeOfDay(distance, dust);
    todPill.textContent = `${todName} · ${speedMult.toFixed(1)}×`;

    if (distance >= nextMilestone) {
      sound.playMilestone();
      showToast(`${nextMilestone} m!`);
      nextMilestone += nextMilestone < 500 ? 100 : 250;
    }

    const targetX = LANES[targetLane];
    const dx = targetX - playerX;
    playerX += dx * Math.min(1, dt * 13);
    laneTilt += (THREE.MathUtils.clamp(dx * 0.45, -1, 1) - laneTilt) * Math.min(1, dt * 10);

    if (isJumping) {
      const g = (duckHeldKey || duckHeldTouch) ? FAST_FALL_GRAVITY : GRAVITY;
      playerVy += g * dt;
      playerY += playerVy * dt;
      if (playerY <= 0) {
        playerY = 0;
        playerVy = 0;
        isJumping = false;
        stepShake = 0.22;
        sound.playStep(1.4);
        dust.emitBurst(playerX, 0, 0, worldSpeed);
      }
    }

    if (duckSwipeTimer > 0) duckSwipeTimer -= dt;
    trex.root.position.set(playerX, playerY, 0);

    const animState = isJumping ? 'jump' : (isDucking() ? 'duck' : 'run');
    trex.update(dt, animState, worldSpeed, laneTilt, (side) => {
      stepShake = Math.max(stepShake, 0.075);
      sound.playStep(1.0);
      dust.emitFootstep(playerX + side * 0.48, 0, 0.35, worldSpeed, 1.05);
    });

    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      spawnWave();
      const minGap = Math.max(0.68, 1.55 - (worldSpeed - BASE_SPEED) * 0.032);
      spawnTimer = minGap + Math.random() * 0.65;
    }

    const pMinX = playerX - 0.66;
    const pMaxX = playerX + 0.66;
    const pMinY = playerY + 0.14;
    const pMaxY = playerY + (isDucking() ? 1.58 : 2.82);
    const pMinZ = -0.92;
    const pMaxZ = 0.85;

    for (let i = activeObstacles.length - 1; i >= 0; i--) {
      const o = activeObstacles[i];
      o.mesh.position.z += worldSpeed * o.speedMult * dt;
      if (o.type === 'ptero') animatePterosaur(o.mesh, dt, 0);

      const ox = o.mesh.position.x;
      const oz = o.mesh.position.z;
      if (
        pMaxX > ox - o.hw && pMinX < ox + o.hw &&
        pMaxZ > oz - o.hd && pMinZ < oz + o.hd &&
        pMaxY > o.yMin && pMinY < o.yMax
      ) {
        triggerGameOver();
        break;
      }

      if (oz > 18) {
        o.active = false;
        o.mesh.visible = false;
        activeObstacles.splice(i, 1);
      }
    }

    env.update(dt, worldSpeed);
    dust.update(dt);

    // Heroic lower, closer 3/4 chase camera (T. rex bigger in frame, open jaw & legs clearly visible, track readable!)
    const isPortrait = window.innerHeight > window.innerWidth;
    const camDist = isPortrait ? 10.2 : 7.5;
    const camSide = isPortrait ? 2.5 : 3.65;
    const camHeight = (isPortrait ? 3.55 : 2.75) + playerY * 0.28 - (isDucking() ? 0.35 : 0);

    // Speed-linked FOV kick + subtle footfall micro-shake
    const targetFov = (isPortrait ? 56 : 50) + Math.min(7.5, (speedMult - 1.0) * 6.5);
    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 6);
      camera.updateProjectionMatrix();
    }

    stepShake = Math.max(0, stepShake - dt * 0.9);
    const sx = stepShake > 0 ? (Math.random() - 0.5) * stepShake * 0.35 : 0;
    const sy = stepShake > 0 ? (Math.random() - 0.5) * stepShake * 0.45 : 0;

    _camTarget.set(playerX * 0.58 + camSide + sx, camHeight + sy, camDist);
    camera.position.lerp(_camTarget, Math.min(1, dt * 8.0));
    _camLook.set(playerX * 0.32, 1.85 + playerY * 0.24, -7.2);
    camera.lookAt(_camLook);
  } else if (gameState === 'gameover') {
    trex.update(dt, 'gameover', 0, laneTilt, null);
    env.update(dt, 0);
    dust.update(dt);
    if (camShake > 0) {
      camShake = Math.max(0, camShake - dt * 1.4);
      // Random-walk shake: scale by sqrt(time) to keep its variance time-consistent.
      const shakeScale = Math.sqrt(Math.max(0, dt) * 60) * camShake;
      camera.position.x += (Math.random() - 0.5) * shakeScale * 0.5;
      camera.position.y += (Math.random() - 0.5) * shakeScale * 0.35;
    }
    camera.lookAt(playerX * 0.4, 1.7, -3.5);
  }

}

function advanceGame(frameDt) {
  // Consume the whole frame in equal, stable simulation steps.
  const steps = frameDt > MAX_STEP_DT ? Math.ceil(frameDt / MAX_STEP_DT) : 1;
  const dt = frameDt / steps;
  for (let i = 0; i < steps; i++) step(dt);
}

function tick(now) {
  requestAnimationFrame(tick);
  const frameDt = Math.min(MAX_FRAME_DT, (now - lastTime) / 1000);
  lastTime = now;

  fpsFrames++;
  fpsAccum += frameDt;
  if (fpsAccum >= 0.5) {
    currentFps = Math.round(fpsFrames / fpsAccum);
    fpsFrames = 0;
    fpsAccum = 0;
    fpsPill.textContent = `${currentFps} FPS`;
    fpsPill.classList.remove('hidden');

    if (qualityMode === 'AUTO' && gameState === 'playing') {
      if (currentFps < 26) {
        lowFpsSeconds += 0.5;
        if (lowFpsSeconds >= 1.5) {
          if (usePostFX) {
            usePostFX = false;
          } else if (renderer.getPixelRatio() > 1.0) {
            renderer.setPixelRatio(1.0);
            renderer.setSize(window.innerWidth, window.innerHeight, false);
          }
        }
      } else {
        lowFpsSeconds = 0;
      }
    }
  }

  if (strideCheckMode) {
    advanceGame(frameDt);
    renderFrame();
    return;
  }

  advanceGame(frameDt);
  renderFrame();
}

// Debug / verification hook
window.__DINO_DEBUG__ = {
  getState: () => ({
    gameState,
    distance: Math.floor(distance),
    highScore: Math.floor(highScore),
    worldSpeed: Number(worldSpeed.toFixed(2)),
    fps: currentFps,
    isJumping,
    isDucking: isDucking(),
    lane: targetLane,
    playerY: Number(playerY.toFixed(2)),
    activeObstacles: activeObstacles.length,
    todName: env.todName,
    boundBones: trex.boundCount,
    usePostFX,
  }),
  startGame,
  triggerJump,
  setDuck: (v) => { duckHeldKey = !!v; },
  shiftLane,
  setDistance: (m) => { distance = m; env.updateTimeOfDay(distance, dust); },
  spawnTestObstacle: (type, z = -12, lane = 1) => {
    const o = acquireObstacle(type);
    if (o) {
      o.lane = lane;
      o.mesh.position.set(LANES[lane], type === 'ptero' ? 2.38 : 0, z);
    }
    return !!o;
  },
  clearObstacles,
  // Deterministic close-up side-3/4 stride contact sheet helper
  setStrideFrame: (phase) => {
    strideCheckMode = true;
    startScreen.classList.add('hidden');
    hud.classList.add('hidden');
    clearObstacles();
    trex.root.position.set(0, 0, 0);
    trex.applyRunPose(phase, 0, 0, 0);
    dust.emitFootstep(0, 0, 0.3, 18, 0.65);
    dust.update(0.14);
    camera.fov = 44;
    camera.updateProjectionMatrix();
    camera.position.set(6.2, 2.15, -1.6);
    camera.lookAt(0, 1.65, -0.35);
    renderFrame();
  },
  exitStrideCheck: () => {
    strideCheckMode = false;
    hud.classList.remove('hidden');
  },
};

async function boot() {
  const gltfLoader = new GLTFLoader();
  const rgbeLoader = new RGBELoader();
  const texLoader = new THREE.TextureLoader();

  try {
    loadingStatus.textContent = 'Loading T. rex & desert rocks…';
    const [_, rocksGltf] = await Promise.all([
      trex.load(gltfLoader, './assets/trex.glb'),
      gltfLoader.loadAsync('./assets/rocks/namaqualand_rocks_01_1k.gltf').catch(() => null),
    ]);

    const rockPrototypes = [];
    if (rocksGltf) {
      rocksGltf.scene.traverse((obj) => {
        if (obj.isMesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
          if (obj.material) {
            obj.material = obj.material.clone();
            obj.material.color.setHex(0xb8865c);
            obj.material.roughness = 0.94;
            obj.material.metalness = 0.0;
          }
          rockPrototypes.push(obj);
        }
      });
    }

    loadingStatus.textContent = 'Loading Arizona sky, sand & mesas…';
    await env.loadAssets(rgbeLoader, texLoader, rockPrototypes);

    scene.add(trex.root);
    buildObstaclePools(rockPrototypes);
    updateHighScoreUI();

    gameState = 'start';
    loadingScreen.classList.add('hidden');
    startScreen.classList.remove('hidden');

    lastTime = performance.now();
    requestAnimationFrame(tick);
  } catch (err) {
    console.error('Boot failed:', err);
    loadingStatus.textContent = 'Failed to load assets: ' + err.message;
  }
}

boot();
