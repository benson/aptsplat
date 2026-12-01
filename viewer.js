import * as pc from './vendor/playcanvas.min.mjs';

const els = {
  canvas: document.getElementById('splat-canvas'),
  loadingOverlay: document.getElementById('loading-overlay'),
  loadingBar: document.getElementById('loading-bar'),
  loadingStatus: document.getElementById('loading-status'),
  bookmarksBar: document.getElementById('bookmarks-bar'),
  toast: document.getElementById('toast'),
  hintLine: document.getElementById('hint-line'),
};

let app = null;
let cameraEntity = null;
let splatEntity = null;
let sceneConfig = null;

// Locked max-fidelity defaults: max resolution, max LOD detail, 70° FOV, drone speed 1.0, walls off
const state = {
  moveSpeed: 1.0,
  dpr: 2.0,
  lodScale: 4.0,
  fov: 70,
  pos: new pc.Vec3(-0.913, 1.593, -0.291),
  vel: new pc.Vec3(0, 0, 0),
  yaw: 0,
  pitch: 0,
  targetYaw: 0,
  targetPitch: 0,
  roll: 0,
  tween: null,
  keys: new Set(),
  pointerLocked: false,
  dragging: false,
  lastX: 0,
  lastY: 0,
  touches: new Map(),
  lastPinchDist: 0,
};

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => els.toast.classList.add('hidden'), 1800);
}

function setLoading(visible, status = '', progress = null) {
  if (status) els.loadingStatus.textContent = status;
  if (progress !== null) {
    els.loadingBar.style.width = `${Math.max(8, Math.min(100, progress))}%`;
  }
  els.loadingOverlay.classList.toggle('hidden', !visible);
}

function getThemeClearColor() {
  const theme = document.documentElement.getAttribute('data-theme');
  return theme === 'light'
    ? new pc.Color(0.925, 0.922, 0.91, 1)
    : new pc.Color(0.047, 0.047, 0.055, 1);
}

function lookAtAngles(from, to) {
  const dir = new pc.Vec3().sub2(to, from);
  const dist = Math.max(0.05, dir.length());
  dir.scale(1 / dist);
  const yaw = Math.atan2(-dir.x, -dir.z) * pc.math.RAD_TO_DEG;
  const pitch = Math.asin(pc.math.clamp(dir.y, -0.999, 0.999)) * pc.math.RAD_TO_DEG;
  return { yaw, pitch };
}

function getForwardVec() {
  const q = new pc.Quat().setFromEulerAngles(state.pitch, state.yaw, 0);
  return q.transformVector(new pc.Vec3(0, 0, -1));
}

function getRightVec() {
  const q = new pc.Quat().setFromEulerAngles(0, state.yaw, 0);
  return q.transformVector(new pc.Vec3(1, 0, 0));
}

function applyCameraTransform() {
  if (!cameraEntity) return;
  cameraEntity.setLocalPosition(state.pos);
  cameraEntity.setLocalEulerAngles(state.pitch, state.yaw, state.roll);
}

function setCameraPose(posArr, targetArr, instant = false) {
  const newPos = new pc.Vec3(posArr[0], posArr[1], posArr[2]);
  const newTarget = new pc.Vec3(targetArr[0], targetArr[1], targetArr[2]);

  if (instant) {
    state.tween = null;
    state.pos.copy(newPos);
    state.vel.set(0, 0, 0);
    const { yaw, pitch } = lookAtAngles(newPos, newTarget);
    state.yaw = state.targetYaw = yaw;
    state.pitch = state.targetPitch = pitch;
    state.roll = 0;
    applyCameraTransform();
    return;
  }

  const startPos = state.pos.clone();
  const startTarget = state.pos.clone().add(getForwardVec().scale(2.0));
  state.tween = {
    t: 0,
    duration: 0.75,
    startPos,
    endPos: newPos,
    startTarget,
    endTarget: newTarget,
  };
}

function applyMaxFidelity() {
  if (!app || !cameraEntity) return;
  app.graphicsDevice.maxPixelRatio = state.dpr;
  app.resizeCanvas();
  cameraEntity.camera.fov = state.fov;

  const sceneGsplat = app.scene && app.scene.gsplat;
  if (sceneGsplat) {
    if ('lodUpdateDistance' in sceneGsplat) sceneGsplat.lodUpdateDistance = 0.2;
    if ('splatBudget' in sceneGsplat) sceneGsplat.splatBudget = 0;
  }
  if (splatEntity && splatEntity.gsplat) {
    const g = splatEntity.gsplat;
    if ('lodBaseDistance' in g) g.lodBaseDistance = 2.5 * state.lodScale;
    if ('lodMultiplier' in g) g.lodMultiplier = 3.8;
  }
}

function updateHintLine() {
  if (state.pointerLocked) {
    els.hintLine.textContent = 'flying drone · mouse steer · wasd move · space/q up & down · shift boost · esc cursor';
  } else {
    els.hintLine.textContent = 'click to fly · wasd move · space/q up & down · shift boost · esc cursor';
  }
}

function loadSplat(url) {
  setLoading(true, 'loading 3d gaussian splat…', 25);
  const filename = url.split('/').pop() || 'apartment.sog';
  const asset = new pc.Asset(filename, 'gsplat', { url, filename });

  asset.on('progress', (received, total) => {
    if (total > 0) {
      setLoading(true, 'streaming splat data…', 25 + Math.round((received / total) * 70));
    }
  });

  asset.on('error', (err) => {
    console.error('[viewer] Failed to load splat:', err);
    setLoading(true, 'failed to load scene', 100);
  });

  asset.on('load', () => {
    splatEntity = new pc.Entity('apartment-splat');
    splatEntity.addComponent('gsplat', { asset, unified: true });
    const rot = (sceneConfig && sceneConfig.rotationEuler) || [0, 0, 180];
    splatEntity.setLocalEulerAngles(rot[0], rot[1], rot[2]);
    app.root.addChild(splatEntity);
    applyMaxFidelity();
    setLoading(false, 'ready', 100);
  });

  app.assets.add(asset);
  app.assets.load(asset);
}

function renderBookmarks(bookmarks) {
  els.bookmarksBar.innerHTML = '';
  bookmarks.forEach((bm, idx) => {
    const btn = document.createElement('button');
    btn.className = 'bookmark-btn' + (idx === 0 ? ' active' : '');
    btn.type = 'button';
    btn.textContent = bm.name;
    btn.addEventListener('click', () => {
      document.querySelectorAll('.bookmark-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      setCameraPose(bm.position, bm.target, false);
    });
    els.bookmarksBar.appendChild(btn);
  });
}

function bindInputEvents() {
  const canvas = els.canvas;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  document.addEventListener('pointerlockchange', () => {
    state.pointerLocked = document.pointerLockElement === canvas;
    if (state.pointerLocked) {
      showToast('drone flight active — press esc for cursor');
    }
    updateHintLine();
  });

  canvas.addEventListener('pointerdown', (e) => {
    canvas.focus();
    state.tween = null;

    if (e.pointerType === 'touch') {
      canvas.setPointerCapture(e.pointerId);
      state.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (state.touches.size === 2) {
        const pts = [...state.touches.values()];
        state.lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
      return;
    }

    if (e.button === 0 && !state.pointerLocked) {
      try {
        const res = canvas.requestPointerLock?.();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch (_) {}
      return;
    }

    canvas.setPointerCapture(e.pointerId);
    state.dragging = true;
    state.lastX = e.clientX;
    state.lastY = e.clientY;
  });

  window.addEventListener('mousemove', (e) => {
    if (!state.pointerLocked) return;
    state.tween = null;
    const sens = 0.14;
    state.targetYaw -= e.movementX * sens;
    state.targetPitch = pc.math.clamp(state.targetPitch - e.movementY * sens, -85, 85);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (state.pointerLocked) return;

    if (e.pointerType === 'touch') {
      const prev = state.touches.get(e.pointerId);
      if (!prev) return;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      state.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (state.touches.size === 1) {
        state.targetYaw -= dx * 0.2;
        state.targetPitch = pc.math.clamp(state.targetPitch - dy * 0.2, -85, 85);
      } else if (state.touches.size === 2) {
        const pts = [...state.touches.values()];
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        const delta = (dist - state.lastPinchDist) * 0.014 * state.moveSpeed;
        state.lastPinchDist = dist;
        state.pos.add(getForwardVec().scale(delta));
        applyCameraTransform();
      }
      return;
    }

    if (!state.dragging) return;
    const dx = e.clientX - state.lastX;
    const dy = e.clientY - state.lastY;
    state.lastX = e.clientX;
    state.lastY = e.clientY;
    state.targetYaw -= dx * 0.2;
    state.targetPitch = pc.math.clamp(state.targetPitch - dy * 0.2, -85, 85);
  });

  const endPointer = (e) => {
    state.touches.delete(e.pointerId);
    if (state.touches.size < 2) state.lastPinchDist = 0;
    if (e.pointerType !== 'touch') state.dragging = false;
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      state.tween = null;
      const delta = -Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY), 120) * 0.003 * state.moveSpeed;
      state.pos.add(getForwardVec().scale(delta));
      applyCameraTransform();
    },
    { passive: false }
  );

  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k === ' ') e.preventDefault();
    state.keys.add(k);
    if (['w', 'a', 's', 'd', 'q', 'e', ' ', 'control', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
      state.tween = null;
    }
  });

  window.addEventListener('keyup', (e) => {
    state.keys.delete(e.key.toLowerCase());
  });

  window.addEventListener('blur', () => {
    state.keys.clear();
  });
}

function updateLoop(dt) {
  const safeDt = Math.min(dt, 0.05);

  if (state.tween) {
    state.tween.t += safeDt / state.tween.duration;
    const u = Math.min(1, state.tween.t);
    const ease = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    const p = new pc.Vec3().lerp(state.tween.startPos, state.tween.endPos, ease);
    const tgt = new pc.Vec3().lerp(state.tween.startTarget, state.tween.endTarget, ease);
    state.pos.copy(p);
    const { yaw, pitch } = lookAtAngles(p, tgt);
    state.yaw = state.targetYaw = yaw;
    state.pitch = state.targetPitch = pitch;
    state.roll = 0;
    applyCameraTransform();
    if (u >= 1) state.tween = null;
    return;
  }

  const rotDamp = 1 - Math.exp(-18 * safeDt);
  const yawDelta = state.targetYaw - state.yaw;
  state.yaw += yawDelta * rotDamp;
  state.pitch += (state.targetPitch - state.pitch) * rotDamp;

  const move = new pc.Vec3(0, 0, 0);
  const fwd = getForwardVec();
  const right = getRightVec();
  let strafeInput = 0;

  if (state.keys.has('w') || state.keys.has('arrowup')) move.add(fwd);
  if (state.keys.has('s') || state.keys.has('arrowdown')) move.sub(fwd);
  if (state.keys.has('d') || state.keys.has('arrowright')) {
    move.add(right);
    strafeInput += 1;
  }
  if (state.keys.has('a') || state.keys.has('arrowleft')) {
    move.sub(right);
    strafeInput -= 1;
  }
  if (state.keys.has(' ') || state.keys.has('e')) move.y += 1;
  if (state.keys.has('q') || state.keys.has('control')) move.y -= 1;

  const boost = state.keys.has('shift') ? 2.2 : 1.0;
  if (move.lengthSq() > 0) {
    move.normalize().scale(2.4 * state.moveSpeed * boost);
  }

  const moveDamp = 1 - Math.exp(-7.5 * safeDt);
  state.vel.lerp(state.vel, move, moveDamp);

  const targetRoll = -strafeInput * 2.2;
  state.roll += (targetRoll - state.roll) * (1 - Math.exp(-8 * safeDt));

  let changed = Math.abs(yawDelta) > 1e-4 || Math.abs(state.targetPitch - state.pitch) > 1e-4 || Math.abs(state.roll) > 1e-3;
  if (state.vel.lengthSq() > 1e-6) {
    state.pos.add(state.vel.clone().scale(safeDt));
    changed = true;
  }
  if (changed) applyCameraTransform();
}

async function init() {
  bindInputEvents();

  setLoading(true, 'loading config…', 10);
  const res = await fetch('./config.json', { cache: 'no-store' });
  sceneConfig = await res.json();

  setLoading(true, 'initializing webgpu / webgl2…', 18);
  const graphicsDevice = await pc.createGraphicsDevice(els.canvas, {
    deviceTypes: [pc.DEVICETYPE_WEBGPU, pc.DEVICETYPE_WEBGL2],
    antialias: false,
    powerPreference: 'high-performance',
  });

  app = new pc.Application(els.canvas, { graphicsDevice });
  app.setCanvasFillMode(pc.FILLMODE_FILL_WINDOW);
  app.setCanvasResolution(pc.RESOLUTION_AUTO);
  app.start();
  window.addEventListener('resize', () => app.resizeCanvas());

  cameraEntity = new pc.Entity('main-camera');
  cameraEntity.addComponent('camera', {
    clearColor: getThemeClearColor(),
    fov: state.fov,
    nearClip: 0.03,
    farClip: 250,
  });
  app.root.addChild(cameraEntity);

  if (sceneConfig.bookmarks && sceneConfig.bookmarks.length > 0) {
    renderBookmarks(sceneConfig.bookmarks);
    setCameraPose(sceneConfig.bookmarks[0].position, sceneConfig.bookmarks[0].target, true);
  }

  applyMaxFidelity();
  updateHintLine();
  app.on('update', updateLoop);

  loadSplat(sceneConfig.sceneUrl || './assets/apartment.sog');
}

init().catch((err) => {
  console.error(err);
  setLoading(true, `error initializing viewer: ${err.message}`, 100);
});
