import * as C from './core.js';
import * as Clips from './clips.js';

const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3';
const MODELS = {
  lite: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
  full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
};
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sgn = (v) => (v > 0 ? '+' + v : v < 0 ? '−' + Math.abs(v) : '0');
const pct = (v) => (v == null ? '–' : Math.round(v * 100) + '%');

// ---------- storage ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

// ---------- settings ----------
const DEF = {
  hand: 'auto', baseN: 5, scale: 5, reveal: 'each', revealN: 5, detail: 'standard', labels: 'better', fault: 'ee',
  metric: 'combined', audio: true, skipSilent: false, voice: true, voiceRate: false, height: '', units: 'in', model: 'lite',
};
const S = { ...DEF, ...store.get('fvr.settings', {}) };
const SETTINGS = [
  ['hand', 'Handedness', 'select', [['auto', 'Detect automatically'], ['right', 'Right-handed'], ['left', 'Left-handed']]],
  ['baseN', 'Baseline swings', 'select', [[3, '3'], [5, '5'], [8, '8'], [10, '10']]],
  ['scale', 'Feel scale', 'select', [[5, '5 levels (−2 … +2)'], [3, '3 levels (worse / same / better)']]],
  ['reveal', 'Show the real result', 'select', [['each', 'After every swing'], ['batch', 'After every few swings'], ['end', 'Only at session end (blind)']]],
  ['revealN', 'Swings per reveal (batch mode)', 'select', [[3, '3'], [5, '5'], [10, '10']]],
  ['detail', 'Result detail', 'select', [['simple', 'Simple'], ['standard', 'Standard'], ['detailed', 'Detailed']]],
  ['labels', 'Rating words', 'select', [['better', 'Better / worse'], ['fault', 'Name the fault (e.g. more / less stuck)']]],
  ['metric', 'Early extension: what counts as "real"', 'select', [['combined', 'Hips + spine angle'], ['hip', 'Hip movement only'], ['spine', 'Spine angle only']]],
  ['model', 'Pose model', 'select', [['lite', 'Lite (faster)'], ['full', 'Full (more accurate)']]],
  ['units', 'Units', 'select', [['in', 'inches'], ['cm', 'cm']]],
  ['height', 'Your height (in your units, optional)', 'number'],
  ['audio', 'Use impact sound', 'check'],
  ['skipSilent', 'Ignore swings with no impact sound', 'check'],
  ['voice', 'Voice prompts', 'check'],
  ['voiceRate', 'Rate by voice (experimental)', 'check'],
];
function renderSettings() {
  $('#settings').innerHTML = SETTINGS.map(([k, label, type, opts]) => {
    if (type === 'check') return `<label class="check"><input type="checkbox" data-k="${k}" ${S[k] ? 'checked' : ''}> ${label}</label>`;
    if (type === 'number') return `<label>${label}<input type="number" inputmode="decimal" data-k="${k}" value="${esc(S[k])}"></label>`;
    return `<label>${label}<select data-k="${k}">${opts.map(([v, t]) => `<option value="${v}" ${String(S[k]) === String(v) ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`;
  }).join('');
}
function onSetting(e) {
  const el = e.target, k = el.dataset.k;
  if (!k) return;
  const v = el.type === 'checkbox' ? el.checked : el.value;
  S[k] = typeof DEF[k] === 'number' ? Number(v) : v;
  store.set('fvr.settings', S);
  if (k === 'model') { pose = null; loadPose(); }
  if (k === 'fault') renderFault();
}

// ---------- speech ----------
let lastSpoken = { text: '', t: 0 };
function speak(text, force) {
  if (!S.voice || !window.speechSynthesis) return;
  const now = performance.now();
  if (!force && text === lastSpoken.text && now - lastSpoken.t < 9000) return;
  lastSpoken = { text, t: now };
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.05;
    speechSynthesis.speak(u);
  } catch {}
}

// ---------- pose model ----------
let pose = null, poseLoading = null;
async function fetchWithProgress(url, onP) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('Model download failed (' + res.status + ')');
  const total = +res.headers.get('content-length') || 0;
  if (!res.body || !total) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader(), parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onP(got / total);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function loadPose() {
  const st = $('#loadStatus');
  const model = S.model;
  poseLoading = (async () => {
    try {
      st.textContent = 'Loading pose engine…';
      const vision = await import(MP + '/vision_bundle.mjs');
      const fileset = await vision.FilesetResolver.forVisionTasks(MP + '/wasm');
      const buf = await fetchWithProgress(MODELS[model], (p) => { st.textContent = `Downloading pose model… ${Math.round(p * 100)}%`; });
      const mk = (delegate) => vision.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: buf, delegate }, runningMode: 'VIDEO', numPoses: 1,
        minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
      });
      let p;
      try { p = await mk('GPU'); } catch { p = await mk('CPU'); }
      if (model !== S.model) return;
      pose = p;
      st.textContent = 'Pose model ready.';
    } catch (e) {
      console.error(e);
      st.textContent = 'Could not load the pose model: ' + e.message + '. Check your connection and reload.';
    }
  })();
  return poseLoading;
}

// ---------- audio impact detection ----------
class ImpactAudio {
  constructor(stream) {
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    this.an = this.ctx.createAnalyser();
    this.an.fftSize = 1024;
    this.buf = new Float32Array(this.an.fftSize);
    this.ctx.createMediaStreamSource(stream).connect(this.an);
    this.bg = 0.005;
    this.peaks = [];
    this.last = 0;
    this.ctx.resume?.();
  }
  poll(now) {
    this.an.getFloatTimeDomainData(this.buf);
    let pk = 0, ss = 0;
    for (let i = 0; i < this.buf.length; i++) { const v = this.buf[i], a = Math.abs(v); if (a > pk) pk = a; ss += v * v; }
    const rms = Math.sqrt(ss / this.buf.length);
    if (pk > Math.max(0.2, this.bg * 10) && now - this.last > 350) {
      this.last = now;
      this.peaks.push(now - 12);
      if (this.peaks.length > 60) this.peaks.shift();
    }
    this.bg = this.bg * 0.97 + rms * 0.03;
  }
  close() { try { this.ctx.close(); } catch {} }
}

// ---------- clip recorder (starts at address, so the pre-roll is free) ----------
const Rec = {
  r: null, chunks: [], t0: 0,
  start() {
    if (this.r || !window.MediaRecorder || !stream) return;
    try {
      const mt = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
      const vs = new MediaStream(stream.getVideoTracks());
      this.r = new MediaRecorder(vs, mt ? { mimeType: mt, videoBitsPerSecond: 3e6 } : undefined);
      this.chunks = [];
      this.r.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
      this.t0 = performance.now();
      this.r.onstart = () => { this.t0 = performance.now(); };
      this.r.start(250);
      $('#rec').hidden = false;
    } catch (e) { console.warn('recorder', e); this.r = null; }
  },
  stop(keep) {
    $('#rec').hidden = true;
    const r = this.r;
    this.r = null;
    if (!r) return Promise.resolve(null);
    return new Promise((res) => {
      const chunks = this.chunks, t0 = this.t0;
      r.onstop = () => res(keep ? { blob: new Blob(chunks, { type: r.mimeType || 'video/mp4' }), t0 } : null);
      try { r.stop(); } catch { res(null); }
    });
  },
};

// ---------- device level ----------
const level = { roll: null, pitch: null };
function onMotion(e) {
  const g = e.accelerationIncludingGravity;
  if (!g || g.x == null) return;
  const n = Math.hypot(g.x, g.y, g.z) || 1;
  const a = (Math.atan2(g.x, g.y) * 180) / Math.PI;
  level.roll = ((((a % 90) + 135) % 90) + 90) % 90 - 45; // deviation from nearest upright/landscape
  level.pitch = (Math.asin(Math.max(-1, Math.min(1, g.z / n))) * 180) / Math.PI;
}

// ---------- session state ----------
let stream = null, audio = null, det = null, session = null, wake = null;
let mode = 'off'; // off | setup | live
let loopOn = false, lastTs = 0, lastLms = null, lastF = null;
let lumaT = 0, luma = null, setupGoodSince = 0, setupHintT = 0;
let pendingSwing = null;
const video = $('#video'), overlay = $('#overlay');
const lumaCanvas = document.createElement('canvas');
lumaCanvas.width = lumaCanvas.height = 24;

function newSession() {
  return {
    id: Date.now().toString(36), start: Date.now(), end: null, cue: $('#cue').value.trim(),
    settings: { ...S }, fault: S.fault, phase: 'baseline', round: 1, base: null, swings: [], dir: null,
  };
}
const faultOf = (sess) => sess?.fault || 'ee';
const isHead = (f) => f === 'headDip' || f === 'headRise';
const F = () => C.FAULTS[faultOf(session)];
const dirFor = () => (S.hand === 'right' ? 1 : S.hand === 'left' ? -1 : null);
const liveSwings = () => session.swings.filter((s) => !s.discarded);
const baseSwings = () => liveSwings().filter((s) => s.phase === 'baseline' && s.round === session.round);
const practiceSwings = () => liveSwings().filter((s) => s.phase === 'practice');

async function startSession() {
  const btn = $('#startBtn');
  btn.disabled = true;
  try {
    // iOS needs these permission prompts from a tap.
    if (window.DeviceMotionEvent?.requestPermission) { try { await DeviceMotionEvent.requestPermission(); } catch {} }
    window.addEventListener('devicemotion', onMotion);
    if (S.voice && window.speechSynthesis) speak('Camera starting', true);
    const v = { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } };
    const a = S.audio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: v, audio: a }); }
    catch (e) { if (!a) throw e; stream = await navigator.mediaDevices.getUserMedia({ video: v, audio: false }); }
    video.srcObject = stream;
    await video.play();
    if (stream.getAudioTracks().length) { try { audio = new ImpactAudio(stream); } catch (e) { console.warn(e); audio = null; } }
    try { wake = await navigator.wakeLock?.request('screen'); } catch {}
    session = newSession();
    det = new C.SwingDetector();
    show('session');
    enterSetup();
    if (!loopOn) { loopOn = true; tick(); }
  } catch (e) {
    console.error(e);
    alertMsg('Camera unavailable: ' + e.message + '. Allow camera access and open this page over https.');
  } finally {
    btn.disabled = false;
  }
}
function alertMsg(m) { $('#loadStatus').textContent = m; }

function stopCamera() {
  loopOn = false;
  mode = 'off';
  Rec.stop(false);
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  audio?.close();
  audio = null;
  try { wake?.release(); } catch {}
  wake = null;
  window.removeEventListener('devicemotion', onMotion);
  speechSynthesis?.cancel?.();
}

function show(id) {
  for (const s of ['home', 'session', 'insights']) $('#' + s).hidden = s !== id;
  window.scrollTo(0, 0);
}

// ---------- main loop ----------
function tick() {
  if (!loopOn) return;
  const next = () => (video.requestVideoFrameCallback ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick));
  let now = performance.now();
  if (now <= lastTs) now = lastTs + 0.01;
  lastTs = now;
  let lms = null, f = null;
  if (pose && video.readyState >= 2 && video.videoWidth) {
    try {
      const r = pose.detectForVideo(video, now);
      lms = r.landmarks?.[0] || null;
    } catch (e) { console.warn(e); }
    if (lms) {
      const bf = C.bodyFrame(C.toPx(lms, video.videoWidth, video.videoHeight));
      if (bf.vis > 0.5 && bf.torso > 8) f = bf;
    }
  }
  lastLms = lms;
  lastF = f;
  if (audio) {
    audio.poll(now);
    $('#snd').hidden = now - audio.last > 600;
  }
  if (now - lumaT > 1000 && video.videoWidth) { lumaT = now; luma = measureLuma(); }

  if (mode === 'setup') updateSetup(lms, f, now);
  else if (mode === 'live') {
    for (const ev of det.push({ t: now, f, raw: lms })) onEvent(ev);
    if (det.state === 'address' && Rec.r && now - Rec.t0 > 25000) { Rec.stop(false); Rec.start(); }
  }
  if (!pose) $('#status').textContent = $('#loadStatus').textContent;
  draw(lms, f);
  next();
}

function measureLuma() {
  const c = lumaCanvas.getContext('2d', { willReadFrequently: true });
  c.drawImage(video, 0, 0, 24, 24);
  const d = c.getImageData(0, 0, 24, 24).data;
  let s = 0;
  for (let i = 0; i < d.length; i += 4) s += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  return s / (d.length / 4);
}

// ---------- overlay drawing ----------
const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [0, 11], [0, 12]];
function fitRect(vw, vh, cw, ch) {
  const s = Math.min(cw / vw, ch / vh);
  return { x: (cw - vw * s) / 2, y: (ch - vh * s) / 2, w: vw * s, h: vh * s };
}
function prepCanvas(cv, vid) {
  const dpr = window.devicePixelRatio || 1;
  const cw = cv.clientWidth, ch = cv.clientHeight;
  if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) { cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  return { ctx, r: fitRect(vid.videoWidth || 16, vid.videoHeight || 9, cw, ch) };
}
function drawSkeleton(ctx, r, lms, color = 'rgba(255,255,255,.9)') {
  const P = (i) => [r.x + lms[i].x * r.w, r.y + lms[i].y * r.h];
  ctx.lineWidth = 3;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  for (const [a, b] of BONES) {
    if ((lms[a].visibility ?? 1) < 0.3 || (lms[b].visibility ?? 1) < 0.3) continue;
    ctx.beginPath(); ctx.moveTo(...P(a)); ctx.lineTo(...P(b)); ctx.stroke();
  }
  ctx.fillStyle = color;
  for (const i of C.KEEP) { const [x, y] = P(i); ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 7); ctx.fill(); }
}
function drawRefs(ctx, r, addr, vw, vh, dir, curLms) {
  // address hip line (vertical) and address spine line
  const hx = r.x + (addr.hpX / vw) * r.w, hy = r.y + (addr.hpY / vh) * r.h;
  const sx = r.x + (addr.shX / vw) * r.w, sy = r.y + (addr.shY / vh) * r.h;
  const off = -dir * (addr.torso / vw) * r.w * 0.18; // a little behind the hip joint: the "butt line"
  ctx.setLineDash([8, 8]);
  ctx.strokeStyle = 'rgba(255,210,63,.9)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(hx + off, r.y); ctx.lineTo(hx + off, r.y + r.h); ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(sx, sy); ctx.stroke();
  if (curLms) {
    const m = (a, b) => [r.x + ((curLms[a].x + curLms[b].x) / 2) * r.w, r.y + ((curLms[a].y + curLms[b].y) / 2) * r.h];
    ctx.strokeStyle = 'rgba(255,255,255,.95)';
    ctx.beginPath(); ctx.moveTo(...m(23, 24)); ctx.lineTo(...m(11, 12)); ctx.stroke();
  }
}
function drawGhost(ctx, r, dir) {
  // A golfer-at-address outline showing where to stand.
  const u = r.h, x0 = r.x + r.w * (0.5 - dir * 0.08), y0 = r.y + r.h * 0.92;
  const p = (dx, dy) => [x0 + dir * dx * u, y0 + dy * u];
  ctx.strokeStyle = 'rgba(255,210,63,.45)';
  ctx.lineWidth = Math.max(6, u * 0.025);
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(...p(0, 0)); ctx.lineTo(...p(0.03, -0.17)); ctx.lineTo(...p(-0.03, -0.32)); ctx.lineTo(...p(0.09, -0.47));
  ctx.moveTo(...p(0.09, -0.47)); ctx.lineTo(...p(0.12, -0.29)); ctx.lineTo(...p(0.22, -0.02));
  ctx.stroke();
  ctx.beginPath(); ctx.arc(...p(0.14, -0.53), u * 0.04, 0, 7); ctx.stroke();
}
function draw(lms, f) {
  const { ctx, r } = prepCanvas(overlay, video);
  const vw = video.videoWidth, vh = video.videoHeight;
  if (mode === 'setup') {
    const dir = dirFor() || (f ? C.facingDir(f) : 1);
    drawGhost(ctx, r, dir);
  }
  if (lms) drawSkeleton(ctx, r, lms);
  if (mode === 'live' && det?.addr && vw) {
    const dir = dirFor() || session.dir || C.snapDir(det.addr);
    const ad = det.swing?.addr || det.addr, live = ['backswing', 'through', 'finishing'].includes(det.state) ? lms : null;
    if (isHead(faultOf(session))) drawHead(ctx, r, ad, vw, vh, live);
    else drawRefs(ctx, r, ad, vw, vh, dir, live);
  }
}

// ---------- setup assistant ----------
function setupChecks(lms, f) {
  const out = [];
  const vis = (i) => lms && (lms[i].visibility ?? 1) > 0.5;
  const body = !!(lms && f && vis(0) && (vis(27) || vis(28)) && Math.max(lms[27].y, lms[28].y) < 0.985 && lms[0].y > 0.02);
  out.push({ id: 'body', label: 'Whole body in view', ok: body, msg: 'Step into the frame. I need to see you from head to feet.' });
  if (body) {
    const vw = video.videoWidth, vh = video.videoHeight;
    const torsoN = f.torso / vh;
    const ankleY = Math.max(lms[27].y, lms[28].y);
    const hgt = ankleY - lms[0].y;
    out.push({ id: 'size', label: 'Distance', ok: hgt > 0.38 && hgt < 0.78, msg: hgt <= 0.38 ? 'Move the camera closer.' : 'Move the camera farther back.' });
    out.push({ id: 'room', label: 'Room above head for the club', ok: lms[0].y - torsoN * 0.85 > 0, msg: 'Move the camera back. I need room above your head for the club at the top.' });
    const spread = (Math.abs(lms[11].x - lms[12].x) * vw) / f.torso;
    const hspread = (Math.abs(lms[23].x - lms[24].x) * vw) / f.torso;
    out.push({ id: 'angle', label: 'Down-the-line angle', ok: spread < 0.5 && hspread < 0.45, msg: 'Move the camera directly behind you, looking down your target line.' });
    const wy = (lms[15].y + lms[16].y) / 2;
    out.push({ id: 'height', label: 'Camera at hand height', ok: wy > 0.42 && wy < 0.8, msg: wy >= 0.8 ? 'Lower the camera to about hand height.' : 'Raise the camera to about hand height.' });
  }
  if (level.roll == null) out.push({ id: 'level', label: 'Level (no sensor)', ok: null });
  else out.push({ id: 'level', label: `Level (${Math.abs(level.roll).toFixed(1)}°)`, ok: Math.abs(level.roll) < 3 && Math.abs(level.pitch) < 10, msg: Math.abs(level.roll) >= 3 ? 'The camera is tilted. Level the phone.' : 'Point the camera straight ahead, not up or down.' });
  if (luma == null) out.push({ id: 'light', label: 'Light', ok: null });
  else out.push({ id: 'light', label: 'Light', ok: luma > 45 && luma < 225, msg: luma <= 45 ? 'It is too dark. Find more light.' : 'It is too bright. Avoid facing the sun.' });
  if (S.audio) out.push({ id: 'sound', label: audio ? (audio.peaks.length ? 'Impact sound heard' : 'Clap once to test impact sound') : 'No microphone', ok: audio && audio.peaks.length ? true : null });
  return out;
}
function enterSetup() {
  mode = 'setup';
  setupGoodSince = 0;
  $('#setupPanel').hidden = false;
  $('#hud').hidden = true;
  $('#phase').textContent = 'Setup';
  hideSheets();
  speak('Set up the camera behind you, down the line.', true);
}
function updateSetup(lms, f, now) {
  if (!pose) return;
  const cs = setupChecks(lms, f);
  $('#checks').innerHTML = cs.map((c) => `<li class="${c.ok === true ? 'ok' : c.ok === null ? 'na' : ''}"><span class="dot"></span>${esc(c.label)}</li>`).join('');
  const bad = cs.find((c) => c.ok === false);
  $('#setupHint').textContent = bad ? bad.msg : 'Looks good. Hold still…';
  if (bad) {
    setupGoodSince = 0;
    if (now - setupHintT > 3500) { setupHintT = now; speak(bad.msg); }
  } else {
    if (!setupGoodSince) setupGoodSince = now;
    if (now - setupGoodSince > 1800) goLive();
  }
}
function goLive() {
  mode = 'live';
  det.resume();
  $('#setupPanel').hidden = true;
  $('#hud').hidden = false;
  updatePhase();
  setStatus('Take your address');
  if (session.phase === 'baseline') speak(`Setup good. Hit ${S.baseN} normal swings for your baseline. Don't think about the fix yet.`, true);
  else speak('Setup good. Keep working on your feel.', true);
}
function updatePhase() {
  const p = session.phase === 'baseline' ? `Baseline ${baseSwings().length}/${S.baseN}` : `Practice · ${practiceSwings().length}`;
  $('#phase').textContent = p;
}
function setStatus(t) { $('#status').textContent = t; }

// ---------- swing events ----------
function onEvent(ev) {
  if (ev.type === 'address') { Rec.start(); setStatus('Address ✓ Swing when ready'); }
  else if (ev.type === 'addressLost') { Rec.stop(false); setStatus('Take your address'); }
  else if (ev.type === 'swingStart') { $('#resultCard').hidden = true; setStatus('Swinging…'); }
  else if (ev.type === 'abort') { Rec.stop(false); setStatus('Take your address'); }
  else if (ev.type === 'complete') handleSwing(ev.swing);
}
async function handleSwing(s) {
  setStatus('Measuring…');
  const clip = await Rec.stop(true);
  const m = C.analyzeSwing(s, { dir: dirFor() || session.dir, audioPeaks: audio?.peaks });
  if (!m || m.vis < 0.4) { toast("Couldn't see that swing clearly. Not counted."); return resumeDetect(); }
  if (S.audio && S.skipSilent && audio && !m.hasSound) { toast('No impact sound: counted as a practice swing and skipped.'); return resumeDetect(); }
  if (faultOf(session) === 'elbow' && (m.elbowGap == null || m.elbowVis < 0.4)) {
    toast("Couldn't see your trail elbow on the way down. Not counted.");
    return resumeDetect();
  }
  if (isHead(faultOf(session)) && (m.headDip == null || m.headVis < 0.5)) {
    toast("Couldn't see your head clearly in the backswing. Not counted.");
    return resumeDetect();
  }
  if (!session.dir) session.dir = m.dir;
  const sw = {
    i: session.swings.length + 1, phase: session.phase, round: session.round, t: Date.now(), m, feel: null, real: null,
    frames: s.frames, clip, manual: !!s.manual, revealed: false,
  };
  session.swings.push(sw);
  storeClip(session, sw);
  if (session.phase === 'baseline') {
    const n = baseSwings().length;
    updatePhase();
    if (n >= S.baseN) finishBaseline();
    else { toast(`Baseline ${n} of ${S.baseN} ✓`); speak(`${n}`, true); resumeDetect(); }
  } else {
    sw.real = C.realScore(m, session.base, { fault: faultOf(session), metric: S.metric });
    if (!sw.real) { sw.discarded = true; dropClip(session, sw); toast("Couldn't measure that swing. Not counted."); return resumeDetect(); }
    pendingSwing = sw;
    openFeel();
  }
  saveSession();
}
function resumeDetect() { det.resume(); setStatus('Take your address'); }
function finishBaseline() {
  session.base = C.baselineStats(baseSwings().map((s) => s.m));
  session.phase = 'practice';
  updatePhase();
  const b = session.base;
  const card = $('#resultCard');
  card.innerHTML = `<h3>Baseline set</h3>
    <p class="words">${baselineText(b, faultOf(session), '<br>')}</p>
    <p class="detail">${session.cue ? `Now work on: <b>${esc(session.cue)}</b>. ` : ''}After each swing, rate how it felt compared with these baseline swings.</p>
    <div class="row"><button class="btn primary" type="button" data-go>Start practicing</button></div>`;
  card.hidden = false;
  card.querySelector('[data-go]').onclick = () => { card.hidden = true; };
  speak('Baseline set. Now work on your feel, and rate each swing.', true);
  resumeDetect();
}

function elbowWhere(v) { return `${fmtLen(Math.abs(v))} ${v >= 0 ? 'in front of' : 'behind'} your trail hip`; }
function headWhere(v, word) { return `${fmtLen(Math.abs(v))} ${word}`; }
function baselineText(b, fault, sep = ' ') {
  if (isHead(fault)) {
    const st = b[fault], w = fault === 'headDip' ? 'down' : 'up';
    return st ? `Normal head movement ${w} in the backswing: <b>${headWhere(st.mean, '')}</b> (± ${fmtLen(st.sd)})` : 'Head not measured.';
  }
  if (fault === 'elbow') return b.elbow ? `Normal trail elbow at delivery: <b>${elbowWhere(b.elbow.mean)}</b> (± ${fmtLen(b.elbow.sd)})` : 'Trail elbow not measured.';
  return `Normal hip movement toward the ball: <b>${fmtLen(b.hip.mean)}</b> (± ${fmtLen(b.hip.sd)})${sep}Normal spine angle lost: <b>${b.spine.mean.toFixed(1)}°</b> (± ${b.spine.sd.toFixed(1)}°)`;
}

// ---------- feel input ----------
function feelOptions() {
  const better = S.labels === 'better', f = F();
  if (S.scale === 3) return [[-1, better ? 'Worse' : f.more], [0, 'Same'], [1, better ? 'Better' : f.less]];
  return [[-2, better ? 'Much worse' : 'Much ' + f.more.toLowerCase()], [-1, better ? 'Worse' : f.more], [0, 'Same'], [1, better ? 'Better' : f.less], [2, better ? 'Much better' : 'Much ' + f.less.toLowerCase()]];
}
let recog = null;
function openFeel() {
  const opts = feelOptions();
  const box = $('#feelBtns');
  box.style.setProperty('--n', opts.length);
  box.innerHTML = opts.map(([v, l]) => `<button type="button" data-v="${v}" class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${sgn(v)}<small>${l}</small></button>`).join('');
  $('#feelSheet').querySelector('h3').textContent = S.labels === 'better' ? `${F().name}: how did that feel vs baseline?` : `${F().name} vs baseline felt…`;
  $('#feelSheet').hidden = false;
  $('#resultCard').hidden = true;
  setStatus('Rate that swing');
  speak('How did that feel?', true);
  if (S.voiceRate) listenFeel();
}
function listenFeel() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return;
  try {
    recog = new SR();
    recog.lang = 'en-US';
    recog.interimResults = false;
    recog.onresult = (e) => {
      const t = (e.results[0][0].transcript || '').toLowerCase();
      const map = [[/minus two|negative two|much worse|much more/, -2], [/plus two|much better|much less/, 2], [/minus one|negative one|worse|more/, -1], [/plus one|better|less/, 1], [/zero|same|nothing/, 0], [/\btwo\b|\b2\b/, 2], [/\bone\b|\b1\b/, 1]];
      const hit = map.find(([re]) => re.test(t));
      if (hit && !$('#feelSheet').hidden) setFeel(Math.max(-(S.scale === 3 ? 1 : 2), Math.min(S.scale === 3 ? 1 : 2, hit[1])));
    };
    setTimeout(() => { try { recog.start(); } catch {} }, 900); // let the prompt finish first
  } catch {}
}
function closeFeel() {
  $('#feelSheet').hidden = true;
  try { recog?.abort(); } catch {}
  recog = null;
}
function setFeel(v) {
  const sw = pendingSwing;
  if (!sw) return;
  sw.feel = v;
  pendingSwing = null;
  closeFeel();
  updatePhase();
  saveSession();
  reveal(sw);
  resumeDetect();
}

// ---------- results ----------
function fmtLen(torsoUnits) {
  const h = parseFloat(S.height);
  if (h > 0) {
    const v = torsoUnits * h * 0.3; // shoulder-to-hip joints ≈ 30% of height
    return (S.units === 'cm' ? v.toFixed(1) + ' cm' : v.toFixed(1) + ' in');
  }
  return Math.round(torsoUnits * 100) + '% of torso';
}
function scaleBand(b) { return S.scale === 3 ? Math.sign(b) : b; }
function reveal(sw) {
  if (S.reveal === 'end') { toast('Saved. Results at the end of the session.'); return; }
  if (S.reveal === 'batch') {
    const pend = practiceSwings().filter((s) => s.feel != null && !s.revealed);
    if (pend.length < S.revealN) { toast(`Locked: ${S.revealN - pend.length} more swing${S.revealN - pend.length > 1 ? 's' : ''} until reveal`); return; }
    return showBatch(pend);
  }
  showResult(sw);
}
function cls(v) { return v > 0 ? 'pos-c' : v < 0 ? 'neg-c' : ''; }
function describe(sw, sess = session) {
  const b = sess.base, m = sw.m;
  if (!b) return '';
  const fk = faultOf(sess);
  if (isHead(fk)) {
    const d = m[fk] - b[fk].mean, w = fk === 'headDip' ? 'dip' : 'rise';
    const ch = Math.abs(d) < b[fk].sd * 0.5 ? 'About the same as baseline'
      : `${fmtLen(Math.abs(d))} ${d > 0 ? 'more' : 'less'} ${w} than baseline`;
    const top = m.headAtTop;
    const at = top == null ? '' : Math.abs(top) < 0.015 ? ' At the top your head was at about the same height as at address.'
      : ` At the top your head was ${fmtLen(Math.abs(top))} ${top > 0 ? 'lower' : 'higher'} than at address.`;
    return `${ch}.${at}`;
  }
  if (fk === 'elbow') {
    const d = m.elbowGap - b.elbow.mean;
    const ch = Math.abs(d) < b.elbow.sd * 0.5 ? 'About the same as baseline'
      : `${fmtLen(Math.abs(d))} ${d > 0 ? 'more in front' : 'more stuck'} than baseline`;
    return `${ch}. At delivery your trail elbow was ${elbowWhere(m.elbowGap)}.`;
  }
  const dh = m.hipThrust - b.hip.mean, ds = m.spineLoss - b.spine.mean;
  const hip = Math.abs(dh) < b.hip.sd * 0.5 ? 'Hip movement about the same as baseline'
    : `Hips moved ${fmtLen(Math.abs(dh))} ${dh < 0 ? 'less' : 'more'} toward the ball`;
  const sp = Math.abs(ds) < b.spine.sd * 0.5 ? 'spine angle about the same'
    : ds < 0 ? `kept ${Math.abs(ds).toFixed(1)}° more spine angle` : `stood up ${ds.toFixed(1)}° more`;
  return `${hip}; ${sp}.`;
}
function trendLine() {
  const ins = C.insights(session.swings);
  if (ins.n < 4 || ins.ratio == null) return '';
  const top = S.scale === 3 ? 1 : 2;
  return `Lately a feel of ${sgn(top)} gives about ${ins.ratio * top >= 0 ? '+' : '−'}${Math.abs(ins.ratio * top).toFixed(1)} real.`;
}
function resultInner(sw) {
  const rb = scaleBand(sw.real.band);
  let h = `<div class="pair">
    <div><div class="lbl">Felt</div><div class="big ${cls(sw.feel)}">${sgn(sw.feel ?? 0)}</div></div>
    <div><div class="lbl">Real</div><div class="big ${cls(rb)}">${sgn(rb)}</div></div></div>`;
  if (sw.real.outlier) h += `<p class="detail">That reading looks impossible (mishit or tracking glitch?). Left out of your calibration.</p>`;
  if (S.detail !== 'simple') {
    h += `<p class="words">${esc(describe(sw))}</p>`;
    const t = trendLine();
    if (t) h += `<p class="detail" style="text-align:center">${t}</p>`;
  }
  if (S.detail === 'detailed') {
    const b = session.base, m = sw.m;
    const fk = faultOf(session);
    if (isHead(fk)) {
      h += `<table><tr><th>Measure</th><th>This swing</th><th>Baseline</th><th>z</th></tr>
      <tr><td>Head ${fk === 'headDip' ? 'dip' : 'rise'} (peak)</td><td>${fmtLen(m[fk])}</td><td>${fmtLen(b[fk].mean)} ± ${fmtLen(b[fk].sd)}</td><td>${sw.real.zd.toFixed(2)}</td></tr>
      <tr><td>Head at top</td><td colspan="3">${fmtLen(Math.abs(m.headAtTop))} ${m.headAtTop > 0 ? 'lower' : 'higher'}; ${fmtLen(Math.abs(m.headFwd))} ${m.headFwd > 0 ? 'toward' : 'away from'} the ball</td></tr>
      <tr><td>Head confidence</td><td colspan="3">${Math.round((m.headVis ?? 0) * 100)}%</td></tr></table>`;
      return h;
    }
    if (fk === 'elbow') {
      h += `<table><tr><th>Measure</th><th>This swing</th><th>Baseline</th><th>z</th></tr>
      <tr><td>Trail elbow vs hip</td><td>${fmtLen(m.elbowGap)}</td><td>${fmtLen(b.elbow.mean)} ± ${fmtLen(b.elbow.sd)}</td><td>${sw.real.ze.toFixed(2)}</td></tr>
      <tr><td>Elbow confidence</td><td colspan="3">${Math.round((m.elbowVis ?? 0) * 100)}%</td></tr>
      <tr><td>Hip toward ball (info)</td><td colspan="3">${fmtLen(m.hipThrust)}</td></tr></table>`;
      return h;
    }
    h += `<table><tr><th>Measure</th><th>This swing</th><th>Baseline</th><th>z</th></tr>
      <tr><td>Hip toward ball</td><td>${fmtLen(m.hipThrust)}</td><td>${fmtLen(b.hip.mean)} ± ${fmtLen(b.hip.sd)}</td><td>${sw.real.zh.toFixed(2)}</td></tr>
      <tr><td>Spine angle lost</td><td>${m.spineLoss.toFixed(1)}°</td><td>${b.spine.mean.toFixed(1)}° ± ${b.spine.sd.toFixed(1)}°</td><td>${sw.real.zs.toFixed(2)}</td></tr>
      <tr><td>Real score</td><td colspan="3">${sw.real.z.toFixed(2)} baseline variations (${S.metric})</td></tr>
      <tr><td>Impact from</td><td colspan="3">${m.impactSrc}${m.hasSound ? ' (strike heard)' : ''}</td></tr></table>`;
  }
  return h;
}
function showResult(sw) {
  sw.revealed = true;
  const card = $('#resultCard');
  card.innerHTML = resultInner(sw) + `<div class="row">
    ${sw.clip ? '<button class="btn" type="button" data-replay>Replay</button><button class="btn" type="button" data-compare>Compare</button>' : ''}
    <button class="btn ghost-btn" type="button" data-close>Close</button></div>`;
  card.hidden = false;
  card.querySelector('[data-replay]')?.addEventListener('click', () => openReplay(sw));
  card.querySelector('[data-compare]')?.addEventListener('click', () => openCompare(sw, session));
  card.querySelector('[data-close]').onclick = () => { card.hidden = true; };
  const rb = scaleBand(sw.real.band);
  speak(`Felt ${spoken(sw.feel)}. Real ${spoken(rb)}.`, true);
  saveSession();
}
function spoken(v) { return v > 0 ? 'plus ' + v : v < 0 ? 'minus ' + Math.abs(v) : 'zero'; }
function showBatch(list) {
  list.forEach((s) => (s.revealed = true));
  const card = $('#resultCard');
  card.innerHTML = `<h3>Last ${list.length} swings</h3><table><tr><th>#</th><th>Felt</th><th>Real</th></tr>
    ${list.map((s) => `<tr><td>${s.i}</td><td class="${cls(s.feel)}">${sgn(s.feel)}</td><td class="${cls(s.real.band)}">${sgn(scaleBand(s.real.band))}</td></tr>`).join('')}</table>
    <p class="detail">${trendLine()}</p><div class="row"><button class="btn ghost-btn" type="button" data-close>Close</button></div>`;
  card.hidden = false;
  card.querySelector('[data-close]').onclick = () => { card.hidden = true; };
  const match = list.filter((s) => Math.sign(s.real.band) === Math.sign(s.feel)).length;
  speak(`Results are in. ${match} of ${list.length} matched your feel.`, true);
  saveSession();
}

function hideSheets() { $('#feelSheet').hidden = true; $('#resultCard').hidden = true; $('#menu').hidden = true; }
let toastT = 0;
function toast(t) {
  const el = $('#toast');
  el.textContent = t;
  el.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => (el.hidden = true), 2800);
}

// ---------- manual save, undo, re-baseline ----------
function manualSave() {
  if (mode !== 'live' || !det) return;
  if (det.state === 'cooldown') { toast('Rate the last swing first.'); return; }
  const s = det.fromHistory();
  if (!s) { toast("Couldn't find a swing in the last few seconds."); return; }
  det.state = 'cooldown';
  Rec.stop(false);
  handleSwing(s);
}
function undoLast() {
  const sw = [...session.swings].reverse().find((s) => !s.discarded);
  if (!sw) return toast('Nothing to undo.');
  sw.discarded = true;
  dropClip(session, sw);
  if (sw === pendingSwing) { pendingSwing = null; closeFeel(); }
  if (sw.phase === 'baseline' && session.phase === 'practice' && !practiceSwings().length) { session.phase = 'baseline'; session.base = null; }
  hideSheets();
  updatePhase();
  saveSession();
  toast(`Swing ${sw.i} removed.`);
  resumeDetect();
}
function rebaseline() {
  session.round++;
  session.phase = 'baseline';
  session.base = null;
  pendingSwing = null;
  hideSheets();
  updatePhase();
  speak(`New baseline. Hit ${S.baseN} normal swings.`, true);
  resumeDetect();
}

// ---------- replay ----------
let rp = null;
const rvideo = $('#rvideo'), roverlay = $('#roverlay');
// Save a swing's clip and pose frames on the device so it can be replayed later.
async function storeClip(sess, sw) {
  if (!sw.clip) return;
  Clips.persist();
  const rec = { blob: sw.clip.blob, t0: sw.clip.t0, vw: video.videoWidth, vh: video.videoHeight, frames: C.packFrames(sw.frames, 0), saved: Date.now() };
  try { await Clips.put(sess.id, sw.i, rec); }
  catch (e) {
    // Out of space: drop the oldest other session's clips once and try again.
    try {
      const ks = (await Clips.keys()).map(Clips.sessionOf).filter((id) => id !== sess.id);
      if (ks.length) { await Clips.delSession(ks.sort()[0]); await Clips.put(sess.id, sw.i, rec); toast('Storage was full: removed your oldest saved clips.'); return; }
    } catch {}
    console.warn('clip not saved', e);
    toast('Phone storage is full. This clip was not saved.');
  }
}
function dropClip(sess, sw) { Clips.del(sess.id, sw.i).catch(() => {}); }
async function loadClip(sess, sw) {
  if (sw.clip && sw.frames) return sw;
  const rec = await Clips.get(sess.id, sw.i).catch(() => null);
  if (!rec) return null;
  return { ...sw, clip: { blob: rec.blob, t0: rec.t0 }, frames: C.unpackFrames(rec.frames, rec.vw, rec.vh) };
}
async function openReplay(swIn, sess = session || insSess) {
  const sw = await loadClip(sess, swIn);
  if (!sw) { toast('That clip is no longer saved on this phone.'); return; }
  const url = URL.createObjectURL(sw.clip.blob);
  rp = { sw, url, raf: 0, sess };
  const rb = sw.real ? (sess.settings?.scale === 3 ? Math.sign(sw.real.band) : sw.real.band) : null;
  $('#rinfo').innerHTML = `<div class="rpair"><b>Swing ${sw.i}</b>${sw.phase === 'baseline' ? ' · baseline' : ''}
    ${sw.feel != null ? `<span>Felt <b class="${cls(sw.feel)}">${sgn(sw.feel)}</b></span>` : ''}
    ${rb != null ? `<span>Real <b class="${cls(rb)}">${sgn(rb)}</b></span>` : ''}</div>
    ${sw.phase === 'practice' ? `<div class="muted small">${esc(describe(sw, sess))}</div>` : ''}`;
  rvideo.src = url;
  rvideo.playbackRate = +$('#rspeed').value;
  $('#replay').hidden = false;
  primeVideo(rvideo);
  rvideo.onloadedmetadata = () => {
    // Chrome's recorded webm reports no duration until we seek to the end once.
    if (!isFinite(rvideo.duration)) { rvideo.currentTime = 1e7; rvideo.ontimeupdate = () => { rvideo.ontimeupdate = null; seekTo('addr'); }; }
    else seekTo('addr');
  };
  const loop = () => { drawReplay(); rp && (rp.raf = requestAnimationFrame(loop)); };
  loop();
}
function seekTo(k) {
  if (!rp) return;
  const m = rp.sw.m, t0 = rp.sw.clip.t0;
  const t = { addr: m.addrT, top: m.topT, delivery: m.deliveryT ?? m.impactT, impact: m.impactT }[k];
  rvideo.pause();
  rvideo.currentTime = Math.max(0, (t - t0) / 1000);
}
function drawReplay() {
  if (rp) drawPoseOverlay(roverlay, rvideo, rp.sw, faultOf(rp.sess));
}
// Draw a stored swing's pose and the fault's reference lines over its video.
function drawPoseOverlay(cv, vid, sw, fk) {
  const { ctx, r } = prepCanvas(cv, vid);
  const t = sw.clip.t0 + vid.currentTime * 1000;
  let best = null;
  for (const fr of sw.frames) if (fr.raw && (!best || Math.abs(fr.t - t) < Math.abs(best.t - t))) best = fr;
  const vw = vid.videoWidth, vh = vid.videoHeight;
  const a = sw.frames.length ? findAddr(sw) : null;
  const cur = best && Math.abs(best.t - t) < 120 ? best.raw : null;
  if (a && vw) drawRefs(ctx, r, a, vw, vh, sw.m.dir, cur);
  if (cur && fk === 'elbow') drawTrail(ctx, r, cur, sw.m.dir);
  if (a && vw && isHead(fk)) drawHead(ctx, r, a, vw, vh, cur);
  if (best && Math.abs(best.t - t) < 120) drawSkeleton(ctx, r, best.raw, 'rgba(255,255,255,.75)');
}
function drawHead(ctx, r, addr, vw, vh, lms) {
  // Horizontal line at the head's address height, and the current head position.
  if (addr.headY == null) return;
  const y = r.y + (addr.headY / vh) * r.h;
  ctx.setLineDash([8, 8]);
  ctx.strokeStyle = 'rgba(120,220,255,.95)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(r.x, y); ctx.lineTo(r.x + r.w, y); ctx.stroke();
  ctx.setLineDash([]);
  if (lms) {
    const pts = [0, 2, 5, 7, 8].map((i) => lms[i]).filter((q) => (q.visibility ?? 1) > 0.5);
    if (pts.length) {
      const hx = pts.reduce((a, q) => a + q.x, 0) / pts.length, hy = pts.reduce((a, q) => a + q.y, 0) / pts.length;
      ctx.fillStyle = 'rgba(120,220,255,1)';
      ctx.beginPath(); ctx.arc(r.x + hx * r.w, r.y + hy * r.h, 8, 0, 7); ctx.fill();
    }
  }
}
function drawTrail(ctx, r, lms, dir) {
  // Vertical line through the trail hip, and the trail elbow highlighted.
  const side = C.trailSide(dir), e = lms[side ? 14 : 13], hp = lms[side ? 24 : 23];
  const hx = r.x + hp.x * r.w;
  ctx.strokeStyle = 'rgba(120,220,255,.9)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(hx, r.y); ctx.lineTo(hx, r.y + r.h); ctx.stroke();
  ctx.fillStyle = 'rgba(120,220,255,1)';
  ctx.beginPath(); ctx.arc(r.x + e.x * r.w, r.y + e.y * r.h, 8, 0, 7); ctx.fill();
}
function findAddr(sw) {
  // Address snapshot in pixel units of the clip (same camera stream as analysis).
  if (sw._addr) return sw._addr;
  const near = sw.frames.filter((x) => x.f && x.t <= sw.m.addrT && x.t > sw.m.addrT - 450);
  if (!near.length) return null;
  const avg = (fn) => near.reduce((s, x) => s + fn(x.f), 0) / near.length;
  sw._addr = { hpX: avg((f) => f.hp.x), hpY: avg((f) => f.hp.y), shX: avg((f) => f.sh.x), shY: avg((f) => f.sh.y), torso: avg((f) => f.torso), headY: avg((f) => f.head?.y ?? f.nose.y) };
  return sw._addr;
}
function saveVideo() {
  if (!rp) return;
  const b = rp.sw.clip.blob, ext = /mp4/.test(b.type) ? 'mp4' : 'webm';
  const d = new Date(rp.sw.t || Date.now());
  download(`swing-${d.toISOString().slice(0, 10)}-${rp.sw.i}.${ext}`, b, b.type);
}
function closeReplay() {
  if (!rp) return;
  cancelAnimationFrame(rp.raf);
  rvideo.pause();
  rvideo.removeAttribute('src');
  rvideo.load();
  URL.revokeObjectURL(rp.url);
  rp = null;
  $('#replay').hidden = true;
}
$('#replay').addEventListener('click', (e) => {
  const k = e.target.dataset?.r;
  if (!k) return;
  const step = 1 / 30;
  if (k === 'play') { rvideo.paused ? rvideo.play() : rvideo.pause(); }
  else if (k === 'back') { rvideo.pause(); rvideo.currentTime = Math.max(0, rvideo.currentTime - step); }
  else if (k === 'fwd') { rvideo.pause(); rvideo.currentTime += step; }
  else if (k === 'close') closeReplay();
  else if (k === 'save') saveVideo();
  else if (k === 'compare') { const { sw, sess } = rp; closeReplay(); openCompare(sw, sess); }
  else seekTo(k);
});
$('#rspeed').addEventListener('change', (e) => { rvideo.playbackRate = +e.target.value; });


// ---------- side-by-side compare ----------
// Two swings synced by swing position: address, top, delivery and impact are lined up
// separately and time is stretched between them, so different tempos still match.
let cmp = null;
const CMP_ANCH = ['start', 'addr', 'top', 'delivery', 'impact', 'end'];
function primeVideo(v) {
  // iOS Safari may not paint a paused, never-played video after a seek.
  try { const p = v.play(); p?.then?.(() => v.pause()).catch(() => {}); } catch {}
}
function prepVideo(vid, blob) {
  return new Promise((res) => {
    const url = URL.createObjectURL(blob);
    vid.src = url;
    vid.onloadedmetadata = () => {
      if (isFinite(vid.duration)) return res(url);
      // Chrome's recorded webm reports no duration until we seek to the end once.
      vid.currentTime = 1e7;
      vid.ontimeupdate = () => { vid.ontimeupdate = null; vid.currentTime = 0; res(url); };
    };
    vid.onerror = () => res(url);
    primeVideo(vid);
  });
}
function swingAnchors(sw, durMs) {
  const m = sw.m, t0 = sw.clip.t0, end = t0 + durMs;
  const A = m.addrT, T = Math.max(A + 1, m.topT), I = Math.max(T + 2, m.impactT);
  const D = m.deliveryT != null && m.deliveryT > T && m.deliveryT < I ? m.deliveryT : (T + I) / 2;
  const S = Math.min(A, Math.max(t0, A - 500));
  const F = Math.max(I + 1, Math.min(end - 30, I + 800));
  return [S, A, T, D, I, F];
}
function typicalSwing(sess, sw, have) {
  const fk = faultOf(sess), metric = sess.settings?.metric || S.metric;
  const others = sess.swings.filter((s) => s !== sw && s.i !== sw.i && !s.discarded && have(s));
  let pool = others.filter((s) => s.phase === 'baseline' && s.round === sw.round);
  if (!pool.length) pool = others.filter((s) => s.phase === 'baseline');
  if (!pool.length) pool = others;
  if (!pool.length) return null;
  const dev = (s) => { const r = sess.base && C.realScore(s.m, sess.base, { fault: fk, metric }); return r ? Math.abs(r.z) : 0; };
  return pool.slice().sort((a, b) => dev(a) - dev(b))[0];
}
function swingLabel(sw, sess) {
  const rb = sw.real ? (sess.settings?.scale === 3 ? Math.sign(sw.real.band) : sw.real.band) : null;
  return `Swing ${sw.i}${sw.phase === 'baseline' ? ' · baseline' : ''}${sw.feel != null ? ` · felt <b class="${cls(sw.feel)}">${sgn(sw.feel)}</b>` : ''}${rb != null ? ` · real <b class="${cls(rb)}">${sgn(rb)}</b>` : ''}`;
}
async function openCompare(sw, sess, refSw) {
  const ks = new Set((await Clips.keys(sess.id).catch(() => [])).map(Clips.swingNo));
  const have = (s) => !!s.clip || ks.has(s.i);
  const ref = refSw || typicalSwing(sess, sw, have);
  if (!ref) { toast('Save at least one other swing to compare with.'); return; }
  const [a, b] = await Promise.all([loadClip(sess, ref), loadClip(sess, sw)]);
  if (!a || !b) { toast('One of those clips is no longer saved on this phone.'); return; }
  closeCompare();
  const panes = [...document.querySelectorAll('#compare .cmp-pane')].map((el, i) => ({
    el, vid: el.querySelector('video'), cv: el.querySelector('canvas'), sw: i ? b : a,
  }));
  cmp = { sess, panes, playing: false, raf: 0, last: 0, t: 0, urls: [] };
  $('#cmpL0').innerHTML = 'Reference: ' + swingLabel(ref, sess);
  $('#cmpL1').innerHTML = 'This swing: ' + swingLabel(sw, sess);
  const opts = sess.swings.filter((s) => s.i !== sw.i && !s.discarded && have(s));
  $('#cmpRef').innerHTML = opts.map((s) => `<option value="${s.i}" ${s.i === ref.i ? 'selected' : ''}>Swing ${s.i}${s.phase === 'baseline' ? ' (baseline)' : s.feel != null ? ` (felt ${sgn(s.feel)})` : ''}</option>`).join('');
  $('#cmpRef').onchange = (e) => openCompare(sw, sess, sess.swings.find((s) => s.i === +e.target.value));
  $('#compare').hidden = false;
  for (const p of panes) {
    p.vid.onseeked = () => { if (p.pending != null) { const t = p.pending; p.pending = null; p.vid.currentTime = t; } };
    cmp.urls.push(await prepVideo(p.vid, p.sw.clip.blob));
    p.anc = swingAnchors(p.sw, (isFinite(p.vid.duration) ? p.vid.duration : 4) * 1000);
  }
  const land = panes[0].vid.videoWidth > panes[0].vid.videoHeight;
  $('#cmpStage').classList.toggle('stacked', land);
  cmpJump(1);
  const loop = (ts) => {
    if (!cmp) return;
    if (cmp.playing) {
      const dt = cmp.last ? ts - cmp.last : 0;
      const anc = cmp.panes[0].anc;
      cmp.t += dt * +$('#cmpSpeed').value;
      if (cmp.t >= anc[5]) { cmp.t = anc[5]; cmpPlay(false); }
      cmpRender();
    }
    cmp.last = ts;
    for (const p of cmp.panes) drawPoseOverlay(p.cv, p.vid, p.sw, faultOf(sess));
    cmp.raf = requestAnimationFrame(loop);
  };
  cmp.raf = requestAnimationFrame(loop);
}
function cmpSeek(p, sec) {
  sec = Math.max(0, Math.min(sec, (isFinite(p.vid.duration) ? p.vid.duration : 1e9) - 0.01));
  if (p.vid.seeking) { p.pending = sec; return; }
  if (Math.abs(p.vid.currentTime - sec) > 0.003) p.vid.currentTime = sec;
}
function cmpRender() {
  const [r, o] = cmp.panes;
  cmpSeek(r, (cmp.t - r.sw.clip.t0) / 1000);
  cmpSeek(o, (C.mapAnchors(cmp.t, r.anc, o.anc) - o.sw.clip.t0) / 1000);
  const anc = r.anc;
  $('#cmpScrub').value = Math.round(((cmp.t - anc[0]) / (anc[5] - anc[0])) * 1000);
}
function cmpJump(k) { if (!cmp) return; cmpPlay(false); cmp.t = cmp.panes[0].anc[k]; cmpRender(); }
function cmpPlay(on) {
  if (!cmp) return;
  cmp.playing = on;
  cmp.last = 0;
  if (on && cmp.t >= cmp.panes[0].anc[5] - 1) cmp.t = cmp.panes[0].anc[0];
  $('#compare [data-c="play"]').textContent = on ? 'Pause' : 'Play';
}
function closeCompare() {
  if (!cmp) return;
  cancelAnimationFrame(cmp.raf);
  for (const p of cmp.panes) { p.vid.pause(); p.vid.onseeked = null; p.vid.removeAttribute('src'); p.vid.load(); }
  cmp.urls.forEach((u) => URL.revokeObjectURL(u));
  cmp = null;
  $('#compare').hidden = true;
}
$('#compare').addEventListener('click', (e) => {
  const c = e.target.dataset?.c;
  if (!c || !cmp) return;
  const step = 1000 / 30;
  if (c === 'play') cmpPlay(!cmp.playing);
  else if (c === 'back' || c === 'fwd') { cmpPlay(false); cmp.t += c === 'fwd' ? step : -step; cmp.t = Math.max(cmp.panes[0].anc[0], Math.min(cmp.panes[0].anc[5], cmp.t)); cmpRender(); }
  else if (c === 'close') closeCompare();
  else cmpJump(+c);
});
$('#cmpScrub').addEventListener('input', (e) => {
  if (!cmp) return;
  cmpPlay(false);
  const anc = cmp.panes[0].anc;
  cmp.t = anc[0] + (+e.target.value / 1000) * (anc[5] - anc[0]);
  cmpRender();
});

// ---------- persistence and export ----------
const round = (o) => JSON.parse(JSON.stringify(o, (k, v) => (typeof v === 'number' ? +v.toFixed(4) : v)));
function summary(sess) {
  return {
    id: sess.id, start: sess.start, end: sess.end, cue: sess.cue, fault: faultOf(sess), settings: sess.settings, base: sess.base, dir: sess.dir, round: sess.round,
    swings: sess.swings.map((s) => round({ i: s.i, phase: s.phase, round: s.round, t: s.t, m: s.m, feel: s.feel, real: s.real, manual: s.manual, discarded: !!s.discarded })),
  };
}
function saveSession() {
  if (!session) return;
  const all = store.get('fvr.sessions', []).filter((s) => s.id !== session.id);
  all.unshift(summary(session));
  if (!store.set('fvr.sessions', all.slice(0, 60))) store.set('fvr.sessions', all.slice(0, 15));
}
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(text instanceof Blob ? text : new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
function exportJSON(sess) {
  const full = summary(sess);
  if (sess === session) full.swings.forEach((s, i) => { const src = sess.swings[i]; if (src.frames) s.frames = C.packFrames(src.frames, src.frames[0]?.t || 0); });
  full.landmarkOrder = C.KEEP;
  download(`feel-vs-real-${sess.id}.json`, JSON.stringify(full), 'application/json');
}
function exportCSV(sess) {
  const head = ['fault', 'swing', 'phase', 'round', 'time', 'feel', 'real_band', 'real_z', 'hip_thrust_torso', 'spine_loss_deg', 'elbow_gap_torso', 'head_dip_torso', 'head_rise_torso', 'head_fwd_torso', 'impact_src', 'sound', 'outlier', 'discarded'];
  const rows = sess.swings.map((s) => [faultOf(sess), s.i, s.phase, s.round, new Date(s.t).toISOString(), s.feel ?? '', s.real?.band ?? '', s.real?.z?.toFixed(3) ?? '',
    s.m.hipThrust.toFixed(4), s.m.spineLoss.toFixed(2), s.m.elbowGap?.toFixed(4) ?? '', s.m.headDip?.toFixed(4) ?? '', s.m.headRise?.toFixed(4) ?? '', s.m.headFwd?.toFixed(4) ?? '', s.m.impactSrc, s.m.hasSound ? 1 : 0, s.real?.outlier ? 1 : 0, s.discarded ? 1 : 0]);
  download(`feel-vs-real-${sess.id}.csv`, [head, ...rows].map((r) => r.join(',')).join('\n'), 'text/csv');
}

// ---------- insights ----------
let insSess = null;
function openInsights(sess) {
  insSess = sess;
  show('insights');
  const d = new Date(sess.start);
  $('#insTitle').textContent = `${C.FAULTS[faultOf(sess)].name} · ${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${sess.cue ? ' · ' + sess.cue : ''}`;
  const ins = C.insights(sess.swings);
  const top = (sess.settings?.scale || S.scale) === 3 ? 1 : 2;
  const tiles = [];
  if (ins.ratio != null) {
    const r = ins.ratio * top;
    tiles.push([`${r >= 0 ? '+' : '−'}${Math.abs(r).toFixed(1)}`, `baseline variations of real change when you feel ${sgn(top)}.${ins.ratio > 0.05 && ins.ratio * top < top ? ` You need to feel about ${(1 / ins.ratio).toFixed(1)}× the change you want.` : ''}`]);
  }
  if (ins.match != null) tiles.push([pct(ins.match), 'of swings where you felt a change actually moved in that direction.']);
  if (ins.sameButWorse != null) tiles.push([pct(ins.sameButWorse), 'of "same" swings were actually worse than baseline.']);
  if (ins.betterButNothing != null) tiles.push([pct(ins.betterButNothing), 'of swings that felt better showed no real improvement.']);
  const sw = sess.swings;
  // Columns: the session's own fault first, so it stays on screen on a phone.
  const COL = {
    hip: ['Hips', (m) => fmtLen(m.hipThrust)],
    spine: ['Spine', (m) => m.spineLoss.toFixed(1) + '°'],
    elbow: ['Elbow', (m) => (m.elbowGap == null ? '–' : fmtLen(m.elbowGap))],
    head: ['Head ↓ / ↑', (m) => (m.headDip == null ? '–' : `${fmtLen(m.headDip)} / ${fmtLen(m.headRise)}`)],
  };
  const fo = faultOf(sess);
  const cols = (fo === 'elbow' ? ['elbow', 'hip', 'spine', 'head'] : isHead(fo) ? ['head', 'hip', 'elbow'] : ['hip', 'spine', 'elbow', 'head']).map((k) => COL[k]);
  $('#insBody').innerHTML = `
    ${ins.n ? `<div class="tiles">${tiles.map(([n, p]) => `<div class="tile"><div class="num">${n}</div><p>${p}</p></div>`).join('')}</div>`
      : '<p class="muted">No rated practice swings yet. Finish a baseline, then rate a few swings to see your calibration.</p>'}
    ${ins.n ? `<div class="chart-wrap"><h3>Felt vs real</h3><canvas id="scatter"></canvas>
      <p class="muted small">Each dot is a swing. Shaded band: within normal baseline variation. Dashed line: feel matches real.</p></div>` : ''}
    ${sess.base ? `<p class="muted">Baseline. ${baselineText(sess.base, faultOf(sess))}.</p>` : ''}
    <div class="scroll"><table class="swings"><thead><tr><th>#</th><th>Phase</th><th>Felt</th><th>Real</th><th>z</th>${cols.map((c) => `<th>${c[0]}</th>`).join('')}<th></th></tr></thead><tbody>
    ${sw.map((s, i) => `<tr class="${s.discarded || s.real?.outlier ? 'off' : ''}"><td>${s.i}</td><td>${s.phase === 'baseline' ? 'base' : 'prac'}${s.discarded ? ' ✕' : ''}</td>
      <td class="${cls(s.feel)}">${s.feel == null ? '–' : sgn(s.feel)}</td><td class="${cls(s.real?.band)}">${s.real ? sgn(s.real.band) : '–'}</td>
      <td>${s.real ? s.real.z.toFixed(2) : '–'}</td>${cols.map((c) => `<td>${c[1](s.m)}</td>`).join('')}
      <td data-cell="${i}">${s.clip && !s.discarded ? `<button class="btn small" type="button" data-rep="${i}">Replay</button>` : ''}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="row"><button class="btn" type="button" id="exJ">Export JSON</button><button class="btn" type="button" id="exC">Export CSV</button>
      <button class="btn ghost-btn" type="button" id="delClips" hidden>Delete this session's clips</button></div>`;
  $('#exJ').onclick = () => exportJSON(sess);
  $('#exC').onclick = () => exportCSV(sess);
  const bindRep = () => $('#insBody').querySelectorAll('[data-rep]').forEach((b) => (b.onclick = () => openReplay(sw[+b.dataset.rep], sess)));
  bindRep();
  // Past sessions: add Replay buttons for clips saved on this phone.
  Clips.keys(sess.id).then((ks) => {
    if (insSess !== sess) return;
    const have = new Set(ks.map(Clips.swingNo));
    sw.forEach((s, i) => {
      const cell = $('#insBody').querySelector(`[data-cell="${i}"]`);
      if (cell && !cell.firstChild && have.has(s.i) && !s.discarded) cell.innerHTML = `<button class="btn small" type="button" data-rep="${i}">Replay</button>`;
    });
    bindRep();
    const del = $('#delClips');
    if (ks.length && del) {
      del.hidden = false;
      del.onclick = async () => {
        if (!del.dataset.armed) { del.dataset.armed = '1'; del.textContent = `Tap again to delete ${ks.length} clip${ks.length > 1 ? 's' : ''}`; return; }
        await Clips.delSession(sess.id).catch(() => {});
        sw.forEach((s) => { delete s.clip; });
        openInsights(sess);
      };
    }
  }).catch(() => {});
  const cv = $('#scatter');
  if (cv) {
    const drawS = () => drawScatter(cv, sw, top);
    drawS();
    new ResizeObserver(drawS).observe(cv);
  }
}
function drawScatter(cv, swings, top) {
  const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const pad = { l: 44, r: 12, t: 12, b: 34 };
  const X = (v) => pad.l + ((v + top + 0.5) / (2 * top + 1)) * (W - pad.l - pad.r);
  const Y = (z) => pad.t + ((4 - Math.max(-4, Math.min(4, z))) / 8) * (H - pad.t - pad.b);
  c.fillStyle = 'rgba(255,255,255,.07)';
  c.fillRect(pad.l, Y(1), W - pad.l - pad.r, Y(-1) - Y(1));
  c.strokeStyle = 'rgba(255,255,255,.2)';
  c.fillStyle = '#a9bfb3';
  c.font = '13px Barlow, sans-serif';
  c.textAlign = 'center';
  for (let v = -top; v <= top; v++) { c.fillText(sgn(v), X(v), H - 12); }
  c.textAlign = 'right';
  for (const z of [-4, -2, 0, 2, 4]) { c.fillText(sgn(z), pad.l - 8, Y(z) + 4); c.beginPath(); c.moveTo(pad.l, Y(z)); c.lineTo(W - pad.r, Y(z)); c.stroke(); }
  c.save(); c.translate(12, H / 2); c.rotate(-Math.PI / 2); c.textAlign = 'center'; c.fillText('real', 0, 0); c.restore();
  c.setLineDash([6, 6]);
  c.strokeStyle = 'rgba(255,210,63,.6)';
  c.beginPath(); c.moveTo(X(-top), Y(-top * (2 / top))); c.lineTo(X(top), Y(top * (2 / top))); c.stroke();
  c.setLineDash([]);
  const pts = swings.filter((s) => s.phase === 'practice' && s.feel != null && s.real && !s.discarded);
  pts.forEach((s, i) => {
    const jx = (((i * 37) % 11) / 11 - 0.5) * 0.35;
    c.fillStyle = s.real.outlier ? 'rgba(255,255,255,.3)' : s.real.band > 0 ? '#ffd23f' : s.real.band < 0 ? '#ff6b4a' : '#f2f6f0';
    c.beginPath(); c.arc(X(s.feel + jx), Y(s.real.z), 6, 0, 7); c.fill();
  });
  const by = C.insights(swings).byFeel || {};
  c.strokeStyle = '#f2f6f0';
  c.lineWidth = 3;
  for (const k in by) { const x = X(+k), y = Y(by[k].mean); c.beginPath(); c.moveTo(x - 16, y); c.lineTo(x + 16, y); c.stroke(); }
  c.lineWidth = 1;
}

// ---------- home ----------
function renderHistory() {
  const all = store.get('fvr.sessions', []);
  $('#history').innerHTML = all.length ? all.map((s, i) => {
    const ins = C.insights(s.swings);
    const d = new Date(s.start);
    return `<div class="hist-item"><div class="what"><b>${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</b>
      · ${C.FAULTS[faultOf(s)].short}${s.cue ? ' · ' + esc(s.cue) : ''}<br><span class="muted small">${s.swings.filter((x) => !x.discarded).length} swings · ${ins.n} rated${ins.match != null ? ' · feel matched ' + pct(ins.match) : ''}</span></div>
      <button class="btn small" type="button" data-open="${i}">View</button><button class="btn small" type="button" data-csv="${i}">CSV</button></div>`;
  }).join('') : '<p class="muted">No sessions yet.</p>';
  $('#history').querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => openInsights(all[+b.dataset.open])));
  $('#history').querySelectorAll('[data-csv]').forEach((b) => (b.onclick = () => exportCSV(all[+b.dataset.csv])));
  Clips.usage().then((u) => {
    $('#clipUsage').textContent = u.n ? `${u.n} swing clip${u.n > 1 ? 's' : ''} saved on this phone (${(u.bytes / 1048576).toFixed(0)} MB).` : 'No swing clips saved yet.';
    $('#clearClips').hidden = !u.n;
  }).catch(() => { $('#clipUsage').textContent = 'Clip storage is not available in this browser.'; });
}

function endSession() {
  if (!session) return;
  session.end = Date.now();
  saveSession();
  closeFeel();
  stopCamera();
  openInsights(session);
}

function renderFault() {
  $('#faultPick').innerHTML = Object.entries(C.FAULTS).map(([k, f]) =>
    `<button type="button" role="radio" aria-checked="${S.fault === k}" data-f="${k}" class="seg-btn${S.fault === k ? ' on' : ''}">${f.name}</button>`).join('');
  $('#cue').placeholder = { elbow: 'e.g. elbow to my front pocket', headDip: 'e.g. keep my chin up', headRise: 'e.g. stay down, keep my height' }[S.fault] || 'e.g. keep my butt on the wall';
  const sel = document.querySelector('#settings select[data-k="fault"]');
  if (sel) sel.value = S.fault;
}

// ---------- wiring ----------
renderSettings();
renderFault();
renderHistory();
$('#faultPick').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (!b) return; S.fault = b.dataset.f; store.set('fvr.settings', S); renderFault(); });
$('#settings').addEventListener('change', onSetting);
$('#startBtn').addEventListener('click', startSession);
$('#endBtn').addEventListener('click', endSession);
$('#saveBtn').addEventListener('click', manualSave);
$('#skipSetup').addEventListener('click', () => pose && goLive());
$('#feelBtns').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setFeel(+b.dataset.v); });
$('#discardBtn').addEventListener('click', () => { if (pendingSwing) { pendingSwing.discarded = true; dropClip(session, pendingSwing); pendingSwing = null; } closeFeel(); saveSession(); resumeDetect(); });
$('#skipFeel').addEventListener('click', () => { pendingSwing = null; closeFeel(); saveSession(); resumeDetect(); });
$('#menuBtn').addEventListener('click', () => { $('#menu').hidden = !$('#menu').hidden; });
$('#menu').addEventListener('click', (e) => {
  const a = e.target.dataset.act;
  $('#menu').hidden = true;
  if (a === 'undo') undoLast();
  else if (a === 'rebase') rebaseline();
  else if (a === 'setup') { Rec.stop(false); enterSetup(); }
});
$('#insBack').addEventListener('click', () => { session = null; renderHistory(); show('home'); });
$('#clearClips').addEventListener('click', () => {
  const b = $('#clearClips');
  if (b.dataset.armed) { Clips.clearAll().catch(() => {}).then(renderHistory); b.textContent = 'Delete all clips'; delete b.dataset.armed; }
  else { b.dataset.armed = '1'; b.textContent = 'Tap again to delete every clip'; setTimeout(() => { b.textContent = 'Delete all clips'; delete b.dataset.armed; }, 3000); }
});
$('#exportAll').addEventListener('click', () => download('feel-vs-real-all.json', JSON.stringify(store.get('fvr.sessions', [])), 'application/json'));
$('#clearAll').addEventListener('click', () => {
  const b = $('#clearAll');
  if (b.dataset.armed) { store.set('fvr.sessions', []); Clips.clearAll().catch(() => {}).then(renderHistory); b.textContent = 'Clear history'; delete b.dataset.armed; }
  else { b.dataset.armed = '1'; b.textContent = 'Tap again to delete all'; setTimeout(() => { b.textContent = 'Clear history'; delete b.dataset.armed; }, 3000); }
});
loadPose();

// Test hook: lets an automated check feed synthetic frames without a camera.
window.__fvr = { C, get session() { return session; }, get det() { return det; }, setPose(p) { pose = p; }, get mode() { return mode; }, get cmp() { return cmp; } };
