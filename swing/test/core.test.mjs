// Run: node --test swing/test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { SwingDetector, analyzeSwing, bodyFrame, baselineStats, realScore, insights, mapAnchors, packFrames, unpackFrames } from '../core.js';

// Synthetic down-the-line golfer facing `dir`, 30 fps. thrust: hip move toward ball at
// impact (torso lengths); loss: spine-angle degrees lost at impact.
function synthSwing({ dir = 1, thrust = 0, loss = 0, elbow = 0.1, headDy = 0, noise = 0.5, t0 = 0, addrMs = 1500, seed = 1 } = {}) {
  let r = seed;
  const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * noise;
  const T = 200, frames = [];
  const lerp = (a, b, k) => a + (b - a) * Math.min(1, Math.max(0, k));
  const end = addrMs + 2200;
  for (let ms = 0; ms <= end; ms += 33) {
    let h, k = 0;
    const bs = addrMs, top = bs + 900, imp = top + 250, fin = imp + 350;
    if (ms < bs) h = -0.5;
    else if (ms < top) h = lerp(-0.5, 1.6, (ms - bs) / 900);
    else if (ms < imp) { h = lerp(1.6, -0.5, (ms - top) / 250); k = (ms - top) / 250; }
    else if (ms < fin) { h = lerp(-0.5, 1.4, (ms - imp) / 350); k = 1; }
    else { h = 1.4; k = 1; }
    const hp = { x: 400 + dir * thrust * T * k + rnd(), y: 600 + rnd() };
    const a = ((40 - loss * k) * Math.PI) / 180;
    const sh = { x: hp.x + dir * Math.sin(a) * T + rnd(), y: hp.y - Math.cos(a) * T + rnd() };
    const p = Array.from({ length: 33 }, () => ({ x: 0, y: 0, v: 1 }));
    // Head moves headDy torso lengths (+ = down) over the backswing, peaking at the top.
    const kb = ms < bs ? 0 : ms < bs + 900 ? (ms - bs) / 900 : 1;
    p[0] = { x: sh.x + dir * 40, y: sh.y - 30 + headDy * T * kb, v: 1 };
    for (const i of [2, 5, 7, 8]) p[i] = { ...p[0], v: i === 2 || i === 7 ? 0.9 : 0.3 };
    p[11] = p[12] = { ...sh, v: 1 };
    p[23] = p[24] = { ...hp, v: 1 };
    p[15] = p[16] = { x: hp.x + dir * 120 + rnd(), y: hp.y - h * T + rnd(), v: 1 };
    // Trail elbow: at address it hangs near the hip; through the downswing it sits `elbow`
    // torso lengths in front of the trail hip.
    const tr = dir > 0 ? 14 : 13, ld = dir > 0 ? 13 : 14;
    p[tr] = { x: hp.x + dir * (ms > bs + 900 ? elbow : 0.3) * T, y: hp.y - 0.3 * T, v: 0.9 };
    p[ld] = { x: hp.x + dir * 0.6 * T, y: hp.y - 0.4 * T, v: 0.6 };
    p[27] = p[28] = { x: 400, y: 950, v: 1 };
    frames.push({ t: t0 + ms, f: bodyFrame(p) });
  }
  return frames;
}

function run(frames, det = new SwingDetector()) {
  const evs = [];
  for (const fr of frames) for (const e of det.push(fr)) evs.push(e);
  return evs;
}

test('detects one swing and measures known early extension (facing right)', () => {
  const evs = run(synthSwing({ thrust: 0.2, loss: 8 }));
  assert.deepEqual(evs.map((e) => e.type), ['address', 'swingStart', 'down', 'finish', 'complete']);
  const m = analyzeSwing(evs.at(-1).swing);
  assert.equal(m.dir, 1);
  assert.ok(Math.abs(m.hipThrust - 0.2) < 0.03, `hipThrust ${m.hipThrust}`);
  assert.ok(Math.abs(m.spineLoss - 8) < 1.2, `spineLoss ${m.spineLoss}`);
  assert.equal(m.impactSrc, 'pose');
});

test('works mirrored (left-handed / facing left)', () => {
  const evs = run(synthSwing({ dir: -1, thrust: 0.15, loss: 5 }));
  const m = analyzeSwing(evs.at(-1).swing);
  assert.equal(m.dir, -1);
  assert.ok(Math.abs(m.hipThrust - 0.15) < 0.03);
  assert.ok(Math.abs(m.spineLoss - 5) < 1.2);
});

test('audio peak near impact is used for impact timing', () => {
  const evs = run(synthSwing({ thrust: 0.1 }));
  const s = evs.at(-1).swing;
  const m0 = analyzeSwing(s);
  const m = analyzeSwing(s, { audioPeaks: [m0.impactT - 20, 100] });
  assert.equal(m.impactSrc, 'sound');
  assert.ok(m.hasSound);
});

test('waggle without full backswing does not trigger a swing', () => {
  const det = new SwingDetector();
  const frames = synthSwing({ addrMs: 3000 }).filter((x) => x.t < 2900);
  // add a waggle: hands up to hip height and back
  frames.forEach((x) => { if (x.t > 1600 && x.t < 2000) x.f.wr.y -= 120; });
  const evs = run(frames, det);
  assert.ok(!evs.some((e) => e.type === 'swingStart'));
  assert.equal(det.state, 'address');
});

test('detector ignores frames in cooldown until resumed, then catches the next swing', () => {
  const det = new SwingDetector();
  const a = run(synthSwing({ seed: 2 }), det);
  assert.equal(a.at(-1).type, 'complete');
  const b = run(synthSwing({ t0: 10000, seed: 3 }), det);
  assert.equal(b.length, 0);
  det.resume();
  const c = run(synthSwing({ t0: 20000, seed: 4 }), det);
  assert.equal(c.at(-1).type, 'complete');
});

test('manual save finds a swing in history', () => {
  const det = new SwingDetector({ topTimeout: 100 }); // force auto-detection to give up
  run(synthSwing({ thrust: 0.2, loss: 6 }), det);
  const s = det.fromHistory();
  assert.ok(s);
  const m = analyzeSwing(s);
  assert.ok(Math.abs(m.hipThrust - 0.2) < 0.04);
});

test('trail elbow gap at delivery, both handednesses', () => {
  for (const dir of [1, -1]) {
    for (const elbow of [0.25, -0.1]) {
      const evs = run(synthSwing({ dir, elbow }));
      const m = analyzeSwing(evs.at(-1).swing);
      assert.ok(Math.abs(m.elbowGap - elbow) < 0.03, `dir ${dir} elbow ${elbow}: got ${m.elbowGap}`);
      assert.ok(m.deliveryT > m.topT && m.deliveryT <= m.impactT);
    }
  }
});

test('elbow scoring: more in front than baseline is better', () => {
  const base = baselineStats([0.0, 0.05, -0.03, 0.02, 0.01].map((e) => ({ hipThrust: 0.2, spineLoss: 7, elbowGap: e })));
  assert.ok(realScore({ elbowGap: 0.25 }, base, { fault: 'elbow' }).band === 2);
  assert.ok(realScore({ elbowGap: -0.12 }, base, { fault: 'elbow' }).band < 0);
  assert.equal(realScore({ elbowGap: null }, base, { fault: 'elbow' }), null);
  // A big deliberate change is not an outlier; an impossible reading is.
  assert.equal(realScore({ elbowGap: 0.3 }, base, { fault: 'elbow' }).outlier, false);
  assert.equal(realScore({ elbowGap: 1.6 }, base, { fault: 'elbow' }).outlier, true);
});

test('head dip and rise through the backswing', () => {
  for (const headDy of [0.15, -0.12, 0]) {
    const evs = run(synthSwing({ headDy, thrust: 0.1 }));
    const m = analyzeSwing(evs.at(-1).swing);
    const dip = Math.max(headDy, 0), rise = Math.max(-headDy, 0);
    assert.ok(Math.abs(m.headDip - dip) < 0.02, `headDy ${headDy}: dip ${m.headDip}`);
    assert.ok(Math.abs(m.headRise - rise) < 0.02, `headDy ${headDy}: rise ${m.headRise}`);
  }
  const base = baselineStats([0.1, 0.12, 0.08, 0.11, 0.09].map((d) => ({ hipThrust: 0.2, spineLoss: 7, headDip: d, headRise: 0 })));
  assert.equal(realScore({ headDip: 0.0 }, base, { fault: 'headDip' }).band, 2); // much less dip = better
  assert.ok(realScore({ headDip: 0.2 }, base, { fault: 'headDip' }).band < 0);
});

test('scoring against baseline and calibration insights', () => {
  const base = baselineStats([0.18, 0.2, 0.22, 0.19, 0.21].map((h, i) => ({ hipThrust: h, spineLoss: 7 + i * 0.5 })));
  const better = realScore({ hipThrust: 0.05, spineLoss: 3 }, base);
  assert.ok(better.z > 2 && better.band === 2);
  const same = realScore({ hipThrust: 0.2, spineLoss: 8 }, base);
  assert.equal(same.band, 0);
  const worse = realScore({ hipThrust: 0.3, spineLoss: 10 }, base);
  assert.ok(worse.band < 0);
  const sw = [
    { phase: 'practice', feel: 2, real: better },
    { phase: 'practice', feel: 2, real: same },
    { phase: 'practice', feel: 0, real: worse },
  ];
  const ins = insights(sw);
  assert.equal(ins.n, 3);
  assert.equal(ins.match, 0.5);
  assert.equal(ins.sameButWorse, 1);
  assert.ok(ins.ratio > 0);
});

test('phase sync maps each anchor onto the other swing and stretches between them', () => {
  const ref = [0, 500, 1400, 1550, 1650, 2400];   // start, address, top, delivery, impact, end
  const slow = [100, 600, 1700, 1880, 2000, 2800]; // slower backswing
  ref.forEach((t, k) => assert.equal(mapAnchors(t, ref, slow), slow[k]));
  assert.equal(mapAnchors(950, ref, slow), 1150); // halfway address->top
  assert.equal(mapAnchors(-50, ref, slow), 100);
  assert.equal(mapAnchors(9999, ref, slow), 2800);
});

test('stored frames unpack to the same body measurements', () => {
  const raw = Array.from({ length: 33 }, (_, i) => ({ x: 0.3 + i * 0.01, y: 0.2 + i * 0.015, visibility: 0.9 }));
  const packed = packFrames([{ t: 1234, raw }], 0);
  const [u] = unpackFrames(packed, 1280, 720);
  const a = bodyFrame(raw.map((p) => ({ x: p.x * 1280, y: p.y * 720, v: p.visibility })));
  assert.equal(u.t, 1234);
  assert.ok(Math.abs(u.f.torso - a.torso) < 0.2 && Math.abs(u.f.head.y - a.head.y) < 0.2);
});
