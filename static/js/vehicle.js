// Ego vehicle: simplified but physically plausible longitudinal + kinematic-bicycle lateral model.
import { clamp, rad, TAU } from './util.js';

const WHEELBASE = 2.7;
const STEER_RATIO = 15;          // steering-wheel degrees per road-wheel degree
const GEARS = [3.55, 2.25, 1.6, 1.2, 0.95, 0.78];
const FINAL = 3.6, WHEEL_R = 0.33;
export const MAX_SPEED = 36;     // m/s (130 km/h)

export class Ego {
  constructor(x = 0, z = 0, psi = 0) {
    Object.assign(this, {
      x, z, psi, v: 0, steer: 0, gear: 'P', gearNum: 1, engineOn: false, rpm: 0, odo: 0, fuel: 78,
      throttle: 0, brake: 0, steerTarget: null, steerKey: 0, accel: 0, yawRate: 0, latAccel: 0,
      indicator: 0, lights: false, belt: false, parkBrake: true, crashed: 0, offRoad: false, braking: false,
    });
    this._rpmS = 0;
  }

  get speedKmh() { return Math.abs(this.v) * 3.6; }
  get half() { return { len: 4.6, w: 1.9 }; }

  start() { this.engineOn = true; this.parkBrake = this.gear === 'P'; }
  stop() { this.engineOn = false; this.throttle = 0; }

  setGear(g) {
    if (g === this.gear) return true;
    const moving = Math.abs(this.v) > 0.5;
    if (moving && (g === 'P' || (g === 'R' && this.v > 0) || (g === 'D' && this.v < 0))) return false;
    this.gear = g; this.parkBrake = g === 'P';
    return true;
  }

  maxWheelDeg() { return 450 * clamp(1 - Math.abs(this.v) / 48, 0.3, 1); }

  update(dt) {
    const v0 = this.v;
    // ---- longitudinal
    let a = 0;
    if (this.engineOn && (this.gear === 'D' || this.gear === 'R')) {
      const dir = this.gear === 'D' ? 1 : -1;
      const room = this.gear === 'D' ? 1 - Math.max(0, this.v) / MAX_SPEED : 1 - Math.max(0, -this.v) / 6;
      a += dir * this.throttle * 4.4 * Math.max(0.05, room);
    }
    const drag = 0.0006 * this.v * Math.abs(this.v) + 0.12 * Math.sign(this.v) * (Math.abs(this.v) > 0.05 ? 1 : 0);
    a -= drag;
    if (this.engineOn && this.gear === 'D' && this.throttle < 0.02) a -= 0.25 * Math.min(1, Math.abs(this.v));
    const brakeA = this.brake * 9.2 * (this.offRoad ? 1 : 1);
    this.braking = this.brake > 0.05;
    let v = this.v + a * dt;
    if (this.brake > 0 || this.gear === 'P' || this.parkBrake) {
      const B = this.gear === 'P' || this.parkBrake ? 6 : brakeA;
      const dv = B * dt;
      if (Math.abs(v) <= dv) v = 0; else v -= Math.sign(v) * dv;
    }
    if (!this.engineOn && this.gear === 'D') v -= Math.sign(v) * Math.min(Math.abs(v), 0.3 * dt);
    if (this.gear === 'N' && this.throttle > 0) { /* revving in neutral does nothing */ }
    v = clamp(v, -6, MAX_SPEED);
    this.v = v;
    this.accel += ((v - v0) / dt - this.accel) * Math.min(1, dt * 6);
    // ---- steering (wheel angle in degrees, + = clockwise = right)
    const max = this.maxWheelDeg();
    if (this.steerTarget != null) {
      const tgt = clamp(this.steerTarget, -max, max);
      const maxStep = 420 * dt, d = tgt - this.steer;
      this.steer += clamp(d, -maxStep, maxStep);
    } else if (this.steerKey !== 0) {
      this.steer = clamp(this.steer + this.steerKey * 170 * dt, -max, max);
    } else {
      const back = 260 * dt;
      this.steer = Math.abs(this.steer) <= back ? 0 : this.steer - Math.sign(this.steer) * back;
    }
    this.steer = clamp(this.steer, -max, max);
    // ---- kinematics
    const delta = rad(this.steer / STEER_RATIO);
    this.yawRate = -(v / WHEELBASE) * Math.tan(delta);
    this.latAccel = v * this.yawRate;
    this.psi += this.yawRate * dt;
    if (this.psi > Math.PI * 4 || this.psi < -Math.PI * 4) this.psi %= TAU;
    this.x += Math.sin(this.psi) * v * dt;
    this.z += Math.cos(this.psi) * v * dt;
    this.odo += Math.abs(v) * dt;
    if (this.engineOn) this.fuel = Math.max(0, this.fuel - Math.abs(v) * dt * 0.0009);
    this._updateEngine(dt);
  }

  _updateEngine(dt) {
    if (!this.engineOn) { this._rpmS += (0 - this._rpmS) * Math.min(1, dt * 3); this.rpm = Math.round(this._rpmS); return; }
    const vabs = Math.abs(this.v);
    let target = 800 + this.throttle * 700;
    if (this.gear === 'D' || this.gear === 'R') {
      const rpmFor = (g) => (vabs / (TAU * WHEEL_R)) * GEARS[g] * FINAL * 60;
      let g = this.gearNum - 1;
      while (g < GEARS.length - 1 && rpmFor(g) > 2900 + this.throttle * 1700) g++;
      while (g > 0 && rpmFor(g) < 1300) g--;
      if (this.gear === 'R') g = 0;
      this.gearNum = g + 1;
      target = Math.max(target, rpmFor(g));
    } else this.gearNum = 1;
    if (this.gear === 'N' || this.gear === 'P') target = 800 + this.throttle * 4200;
    this._rpmS += (target - this._rpmS) * Math.min(1, dt * 6);
    this.rpm = Math.round(clamp(this._rpmS, 700, 6800));
  }
}
