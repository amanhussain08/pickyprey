// Smart traffic signals (V2I infrastructure). Two phases per intersection:
//   axis 0 = traffic travelling along Z (headings k = 0, 2)      axis 1 = traffic travelling along X (k = 1, 3)
import { hash2, nodeKey } from './util.js';

export const SIG = { green: 14, yellow: 3, allRed: 2 };

export class SignalSystem {
  constructor() {
    this.t = 0;
    this.nodes = new Map();
    this.listeners = [];
  }

  node(i, j) {
    const key = nodeKey(i, j);
    let n = this.nodes.get(key);
    if (!n) {
      const cycle = 2 * (SIG.green + SIG.yellow + SIG.allRed);
      n = { i, j, offset: (hash2(i, j, 11) % 1000) / 1000 * cycle, Y: SIG.yellow, resetAt: 0, forced: null, grants: 0 };
      this.nodes.set(key, n);
    }
    return n;
  }

  update(dt) {
    this.t += dt;
    for (const n of this.nodes.values()) {
      if (n.resetAt && this.t > n.resetAt) { n.Y = SIG.yellow; n.resetAt = 0; }
      if (n.forced && this.t > n.forced.until) n.forced = null;
    }
  }

  /** State of the signal governing traffic on `axis` at intersection (i, j). */
  state(i, j, axis) {
    const n = this.node(i, j);
    if (n.forced) {
      const f = n.forced, mine = axis === f.axis;
      const color = mine ? f.color : (f.color === 'green' ? 'red' : (f.color === 'red' ? 'green' : 'red'));
      return { color, toRed: color === 'green' ? 99 : (color === 'yellow' ? 1 : 0), toGreen: color === 'red' ? 99 : 0, forced: true, age: 99 };
    }
    const G = SIG.green, Y = n.Y, R = SIG.allRed, P = G + Y + R, C = 2 * P;
    const phi = (((this.t + n.offset - axis * P) % C) + C) % C;
    if (phi < G) return { color: 'green', toYellow: G - phi, toRed: G - phi + Y, toGreen: 0, age: phi };
    if (phi < G + Y) return { color: 'yellow', toYellow: 0, toRed: G + Y - phi, toGreen: 0, age: phi - G };
    return { color: 'red', toYellow: 0, toRed: 0, toGreen: C - phi, age: phi - G - Y };
  }

  stateForHeading(i, j, k) { return this.state(i, j, k % 2); }

  /** Scenario helper: make `axis` turn yellow in `inSeconds` and red `yellowDur` later (short yellow). */
  scheduleRed(i, j, axis, inSeconds = 0.5, yellowDur = 1.5, restoreAfter = 40) {
    const n = this.node(i, j);
    n.Y = yellowDur;
    n.resetAt = this.t + restoreAfter;
    const G = SIG.green, P = G + n.Y + SIG.allRed, C = 2 * P;
    const target = G - inSeconds;                      // phase of the requested axis
    n.offset = (((target + axis * P) - this.t) % C + C) % C;
  }

  force(i, j, axis, color, seconds = 25) {
    this.node(i, j).forced = { axis, color, until: this.t + seconds };
  }

  release(i, j) { this.node(i, j).forced = null; }

  /**
   * V2I priority request from a connected vehicle. The controller grants it only when the
   * cross street is empty (infrastructure sensing) and the minimum green of the other phase is served.
   */
  requestGreen(i, j, axis, crossBusy) {
    const st = this.state(i, j, axis);
    if (st.color === 'green') return { granted: true, reason: 'Already green', changed: false };
    if (st.color === 'yellow') return { granted: false, reason: 'Phase change in progress', changed: false };
    if (crossBusy) return { granted: false, reason: 'Cross traffic present', changed: false };
    const cross = this.state(i, j, 1 - axis);
    if (cross.color === 'green' && cross.age < 6) return { granted: false, reason: 'Minimum green not yet served', changed: false };
    const n = this.node(i, j);
    const G = SIG.green, P = G + n.Y + SIG.allRed, C = 2 * P;
    // jump so that the cross axis is at the end of its green (it turns yellow now, ours green after all-red)
    n.offset = ((((G - 0.2) + (1 - axis) * P) - this.t) % C + C) % C;
    n.grants++;
    return { granted: true, reason: 'Cross street empty - phase advanced', changed: true };
  }
}
