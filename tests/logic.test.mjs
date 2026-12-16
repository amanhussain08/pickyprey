// Run with:  node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { signalDecision, stopAccel, predictCollisions, threatResponse, stoppingDistance, followAccel, fuseSignals, AI } from '../static/js/logic.js';

const straight = (s) => ({ x: 0, z: s, psi: 0 });   // ego drives along +z from the origin

test('stopping distance grows with speed', () => {
  assert.ok(stoppingDistance(14, AI.aComfort) > stoppingDistance(7, AI.aComfort) * 3);
});

test('red signal far away -> stop, close -> hard stop', () => {
  const far = signalDecision({ sig: { color: 'red' }, v: 12, dStop: 80, dClear: 100 });
  assert.equal(far.action, 'stop');
  assert.equal(far.urgency, 'normal');
  const near = signalDecision({ sig: { color: 'red' }, v: 12, dStop: 25, dClear: 45 });
  assert.equal(near.action, 'stop');
  assert.equal(near.urgency, 'hard');
});

test('green turning red within 2 s triggers early controlled braking when it cannot be cleared', () => {
  const d = signalDecision({ sig: { color: 'green', toRed: 2.0 }, v: 12, dStop: 60, dClear: 85 });
  assert.equal(d.action, 'stop');
  assert.match(d.reason, /ABOUT TO TURN RED/);
  assert.equal(d.predicted, true);
});

test('green turning red soon but intersection can be cleared -> proceed', () => {
  const d = signalDecision({ sig: { color: 'green', toRed: 4.5 }, v: 14, dStop: 8, dClear: 40 });
  assert.equal(d.action, 'proceed');
});

test('steady green -> proceed, unknown -> caution', () => {
  assert.equal(signalDecision({ sig: { color: 'green', toRed: null }, v: 12, dStop: 40, dClear: 60 }).action, 'proceed');
  assert.equal(signalDecision({ sig: { color: 'unknown' }, v: 12, dStop: 40, dClear: 60 }).action, 'caution');
});

test('yellow: stop if comfortable, otherwise clear', () => {
  assert.equal(signalDecision({ sig: { color: 'yellow', toRed: 2 }, v: 12, dStop: 60, dClear: 85 }).action, 'stop');
  assert.equal(signalDecision({ sig: { color: 'yellow', toRed: 3 }, v: 12, dStop: 10, dClear: 35 }).action, 'proceed');
});

test('stopAccel brings a simulated car to rest before the point', () => {
  for (const [v0, d0] of [[12.5, 60], [12.5, 30], [8, 15], [4, 5]]) {
    let v = v0, d = d0, t = 0;
    const dt = 0.05;
    while (t < 40 && !(v < 0.05)) {
      const a = Math.max(-AI.aMax, stopAccel(v, d, 12.5));
      v = Math.max(0, v + a * dt); d -= v * dt; t += dt;
    }
    assert.ok(v < 0.1, `did not stop for ${v0},${d0}`);
    assert.ok(d > -0.3 && d < 3.5, `stopped ${d.toFixed(2)} m from target for ${v0},${d0}`);
  }
});

test('stationary obstacle in path -> emergency braking at close range', () => {
  const objects = [{ id: 1, kind: 'obstacle', x: 0, z: 14, vx: 0, vz: 0, r: 0.6 }];
  const { first } = predictCollisions({ pathAt: straight, v: 13, objects });
  assert.ok(first);
  const r = threatResponse({ threat: first, v: 13 });
  assert.equal(r.level, 'emergency');
});

test('obstacle far ahead only alerts or gently brakes', () => {
  const objects = [{ id: 1, kind: 'obstacle', x: 0, z: 48, vx: 0, vz: 0, r: 0.6 }];
  const { first } = predictCollisions({ pathAt: straight, v: 12, objects });
  const r = threatResponse({ threat: first, v: 12 });
  assert.ok(['alert', 'brake'].includes(r.level));
});

test('pedestrian crossing into the path is predicted; one walking away is ignored', () => {
  const crossing = [{ id: 2, kind: 'pedestrian', x: 4, z: 25, vx: -1.6, vz: 0, r: 0.4 }];
  assert.ok(predictCollisions({ pathAt: straight, v: 10, objects: crossing }).first);
  const away = [{ id: 3, kind: 'pedestrian', x: 4, z: 25, vx: 1.6, vz: 0, r: 0.4 }];
  assert.equal(predictCollisions({ pathAt: straight, v: 10, objects: away }).first, null);
});

test('pedestrian that has already crossed is not a threat', () => {
  const o = [{ id: 4, kind: 'pedestrian', x: -6, z: 25, vx: -1.5, vz: 0, r: 0.4 }];
  assert.equal(predictCollisions({ pathAt: straight, v: 10, objects: o }).first, null);
});

test('simulated emergency stop avoids a pedestrian stepping out at 20 m', () => {
  let v = 12.5, z = 0, t = 0, hit = false;
  const ped = { id: 5, kind: 'pedestrian', x: 3.5, z: 28, vx: -1.8, vz: 0, r: 0.4 };
  const dt = 0.05;
  while (t < 12) {
    const p = { ...ped, x: ped.x + ped.vx * t };
    const { first } = predictCollisions({ pathAt: (s) => ({ x: 0, z: z + s, psi: 0 }), v, objects: [{ ...p, z: ped.z }] });
    const resp = threatResponse({ threat: first, v });
    const a = resp.accel === Infinity ? 0 : resp.accel;
    v = Math.max(0, v + a * dt); z += v * dt; t += dt;
    if (Math.hypot(p.x - 0, ped.z - (z + 2.3)) < 0.9 && Math.abs(p.x) < 1.4 && z + 2.3 > ped.z - 0.4) hit = true;
  }
  assert.equal(hit, false);
});

test('car following keeps a gap and brakes behind a slower leader', () => {
  const f = followAccel({ v: 14, gap: 12, vLead: 6 });
  assert.ok(f.active && f.a < -1);
  assert.equal(followAccel({ v: 10, gap: 120, vLead: 10 }).active, false);
});

test('fusion picks the most conservative signal', () => {
  assert.equal(fuseSignals([{ color: 'green' }, { color: 'red' }, null]).color, 'red');
});
