// Pure logic for the swing analyzer: geometry, swing detection, metrics,
// baseline scoring and feel-vs-real calibration. No DOM access here, so it
// can be unit-tested in Node.

// MediaPipe Pose landmark indices we care about.
export const KEEP = [0, 2, 5, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, v: Math.min(a.v, b.v) });
const avg = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
export const mean = avg;
export function sd(a) {
  if (a.length < 2) return 0;
  const m = avg(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}

// Normalized MediaPipe landmarks -> pixel space (so angles are not skewed by aspect ratio).
export function toPx(lms, w, h) {
  return lms.map((p) => ({ x: p.x * w, y: p.y * h, v: p.visibility ?? 1 }));
}

// Head position: the average of whichever of nose, eyes and ears are clearly visible
// (from down the line the far side is often hidden). Falls back to the nose.
const HEAD = [0, 2, 5, 7, 8];
function headPoint(p) {
  const pts = HEAD.map((i) => p[i]).filter((q) => (q.v ?? 1) > 0.5);
  if (!pts.length) return { x: p[0].x, y: p[0].y, v: p[0].v ?? 0 };
  return { x: avg(pts.map((q) => q.x)), y: avg(pts.map((q) => q.y)), v: Math.max(...pts.map((q) => q.v ?? 1)) };
}

// Summarize a pixel-space pose into the points the analysis uses.
export function bodyFrame(p) {
  const sh = mid(p[11], p[12]);
  const hp = mid(p[23], p[24]);
  const wr = mid(p[15], p[16]);
  const an = mid(p[27], p[28]);
  const torso = Math.hypot(sh.x - hp.x, sh.y - hp.y);
  return {
    sh, hp, wr, an, nose: p[0], torso, vis: Math.min(sh.v, hp.v),
    // Individual sides, for trail-arm measurements. Index 0 = left, 1 = right.
    elb: [p[13], p[14]], hip: [p[23], p[24]],
    head: headPoint(p),
  };
}

// Trail side for a down-the-line view: a golfer facing right is right-handed, so the
// trail (right) side is nearest the camera. Returns 1 (right) or 0 (left).
export const trailSide = (dir) => (dir > 0 ? 1 : 0);

// The faults the app can measure, and what makes each one "better".
export const FAULTS = {
  ee: { name: 'Early extension', short: 'early extension', more: 'More extension', less: 'Less extension' },
  elbow: { name: 'Trail elbow: stuck vs in front', short: 'trail elbow', more: 'More stuck', less: 'More in front' },
  headDip: { name: 'Head dips in backswing', short: 'head dip', more: 'More dip', less: 'Less dip' },
  headRise: { name: 'Head rises in backswing', short: 'head rise', more: 'More rise', less: 'Less rise' },
};

// Forward spine tilt from vertical, in degrees. dir = +1 if golfer faces right in frame.
export function spineTilt(f, dir) {
  return (Math.atan2(dir * (f.sh.x - f.hp.x), f.hp.y - f.sh.y) * 180) / Math.PI;
}

// Facing direction from an address pose: the head sits forward of the hips, toward the ball.
export function facingDir(f) {
  return f.nose.x >= f.hp.x ? 1 : -1;
}

// Hands height relative to hips, in torso lengths (positive = hands above hips).
const handH = (f, torso) => (f.hp.y - f.wr.y) / torso;

function snapshot(frames) {
  const torso = avg(frames.map((x) => x.f.torso));
  return {
    t: frames[frames.length - 1].t,
    hpX: avg(frames.map((x) => x.f.hp.x)),
    hpY: avg(frames.map((x) => x.f.hp.y)),
    shX: avg(frames.map((x) => x.f.sh.x)),
    shY: avg(frames.map((x) => x.f.sh.y)),
    noseX: avg(frames.map((x) => x.f.nose.x)),
    wrH: avg(frames.map((x) => handH(x.f, torso))),
    headX: avg(frames.map((x) => x.f.head?.x ?? x.f.nose.x)),
    headY: avg(frames.map((x) => x.f.head?.y ?? x.f.nose.y)),
    torso,
  };
}
const snapFrame = (s) => ({ sh: { x: s.shX, y: s.shY }, hp: { x: s.hpX, y: s.hpY }, nose: { x: s.noseX } });
export const snapTilt = (s, dir) => spineTilt(snapFrame(s), dir);
export const snapDir = (s) => facingDir(snapFrame(s));

// Frame-by-frame state machine: idle -> address -> backswing -> through -> finishing -> cooldown.
// Push frames {t (ms), f (bodyFrame) | null}; it returns events.
export class SwingDetector {
  constructor(opts = {}) {
    this.o = {
      stillTime: 450, // ms of stillness that makes an address
      stillTol: 0.07, // max wander of hands/hips during stillness, torso lengths
      lostTime: 1200, // ms without a body before address is dropped
      wanderTime: 5000, // ms moving at address without a swing before giving up
      topTimeout: 4000, // ms from takeaway to hands coming back down
      finishTime: 1400, // ms after hands pass the bottom before we call it finished
      tail: 500, // ms of follow-through kept after finish
      keep: 8000, // ms of frames kept in history
      ...opts,
    };
    this.reset();
  }
  reset() {
    this.state = 'idle';
    this.hist = [];
    this.addr = null;
    this.swing = null;
    this.lastOk = 0;
    this.lastStill = 0;
  }
  resume() {
    this.state = 'idle';
    this.addr = null;
    this.swing = null;
  }
  isStill(now) {
    const w = this.hist.filter((x) => x.f && now - x.t <= this.o.stillTime);
    if (w.length < 4 || now - w[0].t < this.o.stillTime * 0.7) return null;
    const torso = avg(w.map((x) => x.f.torso));
    const span = (k) => {
      const xs = w.map((x) => x.f[k].x), ys = w.map((x) => x.f[k].y);
      return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / torso;
    };
    return span('wr') < this.o.stillTol && span('hp') < this.o.stillTol * 0.7 ? w : null;
  }
  push(fr) {
    const ev = [];
    const { t, f } = fr;
    this.hist.push(fr);
    while (this.hist.length && t - this.hist[0].t > this.o.keep) this.hist.shift();
    if (this.state === 'cooldown') return ev;
    if (f) this.lastOk = t;

    if (this.state === 'idle') {
      if (!f) return ev;
      const w = this.isStill(t);
      if (w && handH(f, f.torso) < 0.2) {
        this.addr = snapshot(w);
        this.addrStart = t;
        this.lastStill = t;
        this.state = 'address';
        ev.push({ type: 'address', addr: this.addr });
      }
      return ev;
    }

    if (this.state === 'address') {
      if (!f) {
        if (t - this.lastOk > this.o.lostTime) this.drop(ev);
        return ev;
      }
      const w = this.isStill(t);
      const h = handH(f, this.addr.torso);
      if (w && handH(f, f.torso) < 0.2) {
        this.addr = snapshot(w); // keep the latest still pose before takeaway
        this.lastStill = t;
      }
      const shH = (this.addr.hpY - this.addr.shY) / this.addr.torso;
      if (h > shH + 0.1) {
        this.state = 'backswing';
        const from = this.addr.t - 800;
        this.swing = { addr: this.addr, start: t, frames: this.hist.filter((x) => x.t >= from), topT: t, topH: h };
        ev.push({ type: 'swingStart' });
      } else if (t - this.lastStill > this.o.wanderTime) {
        this.drop(ev);
      }
      return ev;
    }

    const s = this.swing;
    s.frames.push(fr);
    const h = f ? handH(f, s.addr.torso) : null;
    const shH = (s.addr.hpY - s.addr.shY) / s.addr.torso;

    if (this.state === 'backswing') {
      if (h != null && h > s.topH) { s.topH = h; s.topT = t; }
      if (h != null && h < s.addr.wrH + 0.45) {
        this.state = 'through';
        s.downT = t;
        ev.push({ type: 'down' });
      } else if (t - s.start > this.o.topTimeout) {
        this.state = 'idle';
        this.swing = null;
        ev.push({ type: 'abort', reason: 'no downswing' });
      }
      return ev;
    }

    if (this.state === 'through') {
      if ((h != null && h > shH && t - s.downT > 150) || t - s.downT > this.o.finishTime) {
        this.state = 'finishing';
        s.finishT = t;
        ev.push({ type: 'finish' });
      }
      return ev;
    }

    if (this.state === 'finishing' && t - s.finishT >= this.o.tail) {
      this.state = 'cooldown';
      s.end = t;
      ev.push({ type: 'complete', swing: s });
    }
    return ev;
  }
  drop(ev) {
    this.state = 'idle';
    this.addr = null;
    ev.push({ type: 'addressLost' });
  }
  // Manual save: look back through history for the most recent swing shape.
  fromHistory() {
    const fr = this.hist.filter((x) => x.f);
    if (fr.length < 10) return null;
    const torso = avg(fr.map((x) => x.f.torso));
    let top = -1, topH = -Infinity;
    fr.forEach((x, i) => { const h = handH(x.f, torso); if (h > topH) { topH = h; top = i; } });
    if (top < 3 || topH < 0.6) return null;
    // Address: the stillest low-hands stretch before the top.
    let best = null;
    for (let i = top - 1; i >= 3; i--) {
      const w = fr.slice(Math.max(0, i - 6), i + 1);
      if (handH(fr[i].f, torso) > 0.2) continue;
      const span = Math.max(...w.map((x) => x.f.wr.y)) - Math.min(...w.map((x) => x.f.wr.y));
      if (span / torso < this.o.stillTol * 1.5) { best = w; break; }
    }
    if (!best) return null;
    const addr = snapshot(best);
    const frames = fr.filter((x) => x.t >= addr.t - 800);
    return { addr, start: fr[top].t, frames, topT: fr[top].t, topH, manual: true, end: fr[fr.length - 1].t };
  }
}

// Delivery position: on the way down, the moment the hands drop to hip height. The arm
// moves fast here, so interpolate between the two frames that straddle that moment.
// Returns the trail elbow's position relative to the trail hip, toward the ball, in torso lengths.
export function delivery(fr, from, to, torso, dir, level = 0) {
  const side = trailSide(dir);
  const gap = (x) => (dir * (x.f.elb[side].x - x.f.hip[side].x)) / torso;
  for (let i = Math.max(1, from + 1); i <= to && i < fr.length; i++) {
    const a = fr[i - 1], b = fr[i];
    const ha = handH(a.f, torso), hb = handH(b.f, torso);
    if (ha > level && hb <= level) {
      const k = (ha - level) / (ha - hb || 1);
      return {
        t: a.t + (b.t - a.t) * k,
        gap: gap(a) + (gap(b) - gap(a)) * k,
        vis: Math.min(a.f.elb[side].v ?? 1, b.f.elb[side].v ?? 1),
        hipX: a.f.hip[side].x + (b.f.hip[side].x - a.f.hip[side].x) * k,
      };
    }
  }
  return null;
}

// Head movement through the backswing (address to top), smoothed over 3 frames so one
// jittery frame can't set the peak. Image y points down, so + dy = head lower.
export function headMotion(fr, addr, ti, torso, dir) {
  const seg = fr.filter((x) => x.t >= addr.t && x.t <= fr[ti].t && x.f.head && (x.f.head.v ?? 1) > 0.5);
  if (seg.length < 3) return null;
  const dy = seg.map((x) => (x.f.head.y - addr.headY) / torso);
  const sm = dy.map((_, i) => avg(dy.slice(Math.max(0, i - 1), i + 2)));
  const last = seg.slice(-2);
  return {
    dip: Math.max(...sm),
    rise: Math.max(...sm.map((v) => -v)),
    atTop: avg(last.map((x) => (x.f.head.y - addr.headY) / torso)),
    fwd: avg(last.map((x) => (dir * (x.f.head.x - addr.headX)) / torso)),
    vis: avg(seg.map((x) => x.f.head.v ?? 1)),
  };
}

// Turn a captured swing into measurements for every fault the app knows.
// opts: { dir (+1/-1 or null for auto), audioPeaks: [ms timestamps] }
export function analyzeSwing(s, opts = {}) {
  const dir = opts.dir || snapDir(s.addr);
  const fr = s.frames.filter((x) => x.f);
  const torso = s.addr.torso;
  const ti = fr.findIndex((x) => x.t >= s.topT);
  if (ti < 0) return null;
  const after = fr.slice(ti);
  // Impact by pose: lowest hands after the top, before they rise above the shoulders again.
  let lo = 0;
  after.forEach((x, i) => { if (handH(x.f, torso) < handH(after[lo].f, torso)) lo = i; });
  let impact = ti + lo, src = 'pose';
  const loT = fr[impact].t;
  // Impact by sound: a strike near the pose estimate wins (more precise timing).
  const peak = (opts.audioPeaks || []).filter((p) => p > s.topT && p < loT + 100 && p > loT - 150)
    .sort((a, b) => Math.abs(a - loT) - Math.abs(b - loT))[0];
  if (peak != null) {
    let bi = impact;
    fr.forEach((x, i) => { if (Math.abs(x.t - peak) < Math.abs(fr[bi].t - peak)) bi = i; });
    impact = bi;
    src = 'sound';
  }
  // Smooth over neighbours only when they're close in time (high frame rate); at low
  // frame rates a neighbour can be mid-downswing and would bias the reading.
  const ti0 = fr[impact].t;
  const win = fr.slice(Math.max(0, impact - 1), impact + 2).filter((x) => Math.abs(x.t - ti0) <= 40);
  const hpX = avg(win.map((x) => x.f.hp.x));
  const tilt = avg(win.map((x) => spineTilt(x.f, dir)));
  const addrTilt = snapTilt(s.addr, dir);
  const dl = delivery(fr, ti, impact, torso, dir);
  const hd = headMotion(fr, s.addr, ti, torso, dir);
  return {
    dir,
    hipThrust: (dir * (hpX - s.addr.hpX)) / torso, // + = hips moved toward the ball (torso lengths)
    spineLoss: addrTilt - tilt, // + = stood up (degrees)
    addrTilt,
    impactTilt: tilt,
    addrT: s.addr.t,
    topT: s.topT,
    impactT: fr[impact].t,
    impactSrc: src,
    hasSound: peak != null,
    vis: avg(win.map((x) => x.f.vis)),
    torsoPx: torso,
    // + = trail elbow in front of the trail hip (toward the ball) at delivery; null if not seen.
    elbowGap: dl ? dl.gap : null,
    elbowVis: dl ? dl.vis : null,
    deliveryT: dl ? dl.t : null,
    deliveryHipX: dl ? dl.hipX : null,
    // Head, address to top, in torso lengths. Dip/rise are the largest excursions down/up.
    headDip: hd ? hd.dip : null,
    headRise: hd ? hd.rise : null,
    headAtTop: hd ? hd.atTop : null, // + = lower than at address
    headFwd: hd ? hd.fwd : null, // + = toward the ball, at top
    headVis: hd ? hd.vis : null,
  };
}

// Baseline statistics, with floors so a very consistent baseline doesn't make noise look huge.
export const FLOORS = { hip: 0.04, spine: 1.5, elbow: 0.04, head: 0.03 };
function stat(vals, floor) {
  const v = vals.filter((x) => x != null && isFinite(x));
  return v.length ? { mean: avg(v), sd: Math.max(sd(v), floor), n: v.length } : null;
}
export function baselineStats(ms) {
  return {
    n: ms.length,
    hip: stat(ms.map((m) => m.hipThrust), FLOORS.hip),
    spine: stat(ms.map((m) => m.spineLoss), FLOORS.spine),
    elbow: stat(ms.map((m) => m.elbowGap), FLOORS.elbow),
    headDip: stat(ms.map((m) => m.headDip), FLOORS.head),
    headRise: stat(ms.map((m) => m.headRise), FLOORS.head),
  };
}

// Readings no real swing produces: these point to a mishit or a tracking glitch.
// Big intentional changes are what practice is for, so they are NOT outliers.
export function implausible(m, fault) {
  if (fault === 'elbow') return Math.abs(m.elbowGap) > 1;
  if (fault === 'headDip' || fault === 'headRise') return Math.abs(m[fault]) > 0.8;
  return Math.abs(m.hipThrust) > 0.8 || Math.abs(m.spineLoss) > 30;
}

// Real change vs baseline in "baseline variations". Positive = better.
// opts: { fault: 'ee' | 'elbow' | 'headDip' | 'headRise', metric: 'combined' | 'hip' | 'spine' (early extension only), bands }
// Returns null when the swing lacks the measurement this fault needs.
export function realScore(m, base, opts = {}) {
  const { fault = 'ee', metric = 'combined', bands = [1, 2] } = opts;
  let z, out;
  if (fault === 'headDip' || fault === 'headRise') {
    if (m[fault] == null || !base[fault]) return null;
    const zd = (m[fault] - base[fault].mean) / base[fault].sd; // + = more dip/rise = worse
    z = -zd;
    out = { zd, outlier: implausible(m, fault) || Math.abs(zd) > 12 };
  } else if (fault === 'elbow') {
    if (m.elbowGap == null || !base.elbow) return null;
    const ze = (m.elbowGap - base.elbow.mean) / base.elbow.sd; // + = more in front = better
    z = ze;
    out = { ze, outlier: implausible(m, 'elbow') || Math.abs(ze) > 12 };
  } else {
    const zh = (m.hipThrust - base.hip.mean) / base.hip.sd;
    const zs = (m.spineLoss - base.spine.mean) / base.spine.sd;
    z = -(metric === 'hip' ? zh : metric === 'spine' ? zs : (zh + zs) / 2);
    out = { zh, zs, outlier: implausible(m, 'ee') || Math.abs(zh) > 12 || Math.abs(zs) > 12 };
  }
  const a = Math.abs(z);
  const band = Math.sign(z) * (a < bands[0] ? 0 : a < bands[1] ? 1 : 2) || 0;
  return { z, band, ...out };
}

// Calibration across rated practice swings.
export function insights(swings) {
  const r = swings.filter((s) => s.phase === 'practice' && s.feel != null && s.real && !s.real.outlier && !s.discarded);
  const out = { n: r.length };
  if (!r.length) return out;
  const nz = r.filter((s) => s.feel !== 0);
  const sff = nz.reduce((a, s) => a + s.feel * s.feel, 0);
  out.ratio = sff ? nz.reduce((a, s) => a + s.feel * s.real.z, 0) / sff : null; // real per unit of feel
  out.match = nz.length ? nz.filter((s) => Math.sign(s.real.band) === Math.sign(s.feel)).length / nz.length : null;
  const zero = r.filter((s) => s.feel === 0);
  out.sameButWorse = zero.length ? zero.filter((s) => s.real.band < 0).length / zero.length : null;
  out.sameButBetter = zero.length ? zero.filter((s) => s.real.band > 0).length / zero.length : null;
  const pos = r.filter((s) => s.feel > 0);
  out.betterButNothing = pos.length ? pos.filter((s) => s.real.band <= 0).length / pos.length : null;
  out.byFeel = {};
  for (const s of r) (out.byFeel[s.feel] ||= []).push(s.real.z);
  for (const k in out.byFeel) out.byFeel[k] = { n: out.byFeel[k].length, mean: avg(out.byFeel[k]) };
  return out;
}

// Compact per-frame keypoints for export/logging.
export function packFrames(frames, t0) {
  return frames.map((x) => ({ t: Math.round(x.t - t0), p: x.raw ? KEEP.map((i) => [+x.raw[i].x.toFixed(4), +x.raw[i].y.toFixed(4), +(x.raw[i].visibility ?? 1).toFixed(2)]) : null }));
}

// Rebuild frames saved with packFrames into full 33-point poses (missing points have
// visibility 0) plus the summarized body frame, for replaying a stored clip.
export function unpackFrames(packed, vw, vh, t0 = 0) {
  return packed.filter((x) => x.p).map((x) => {
    const raw = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 0 }));
    KEEP.forEach((idx, j) => { const q = x.p[j]; raw[idx] = { x: q[0], y: q[1], visibility: q[2] }; });
    return { t: x.t + t0, raw, f: bodyFrame(toPx(raw, vw, vh)) };
  });
}

// Map a time between two sets of matching anchor times (piecewise linear, clamped at the ends).
// Used to sync two swings by swing position instead of clock time.
export function mapAnchors(t, from, to) {
  if (t <= from[0]) return to[0];
  const n = from.length - 1;
  if (t >= from[n]) return to[n];
  let k = 0;
  while (k < n - 1 && t > from[k + 1]) k++;
  const f = (t - from[k]) / (from[k + 1] - from[k] || 1);
  return to[k] + (to[k + 1] - to[k]) * f;
}
