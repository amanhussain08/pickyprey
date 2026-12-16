// Social-IoT client: local V2V/V2I message bus + Server-Sent-Events link to the backend bus
// (which fans out to simulated connected vehicles, RSUs and an optional real MQTT broker).
export class IotClient {
  constructor() {
    this.listeners = [];
    this.queue = [];
    this.recent = [];
    this.counts = {};
    this.status = 'connecting';
    this.localId = 0;
    this.serverMsgs = 0;
    this._connect();
    setInterval(() => this._flush(), 1000);
  }

  on(fn) { this.listeners.push(fn); }

  _dispatch(msg) {
    this.counts[msg.type] = (this.counts[msg.type] || 0) + 1;
    this.recent.push(msg);
    if (this.recent.length > 300) this.recent.shift();
    for (const fn of this.listeners) { try { fn(msg); } catch (e) { console.error(e); } }
  }

  /** Publish from the cockpit: delivered locally at once and forwarded to the backend bus. */
  publish(type, topic, sender, data = {}, { kind = 'vehicle', simulated = true, forward = true } = {}) {
    const msg = { id: `L${++this.localId}`, ts: Date.now() / 1000, topic, type, sender, sender_kind: kind, simulated,
      transport: this.status === 'connected' ? 'local-bus + backend' : 'local-bus', data };
    this._dispatch(msg);
    if (forward) this.queue.push({ topic, type, sender, sender_kind: kind, simulated, data: { ...data, _origin: 'ui' } });
    return msg;
  }

  _flush() {
    if (!this.queue.length) return;
    const batch = this.queue.splice(0, 50);
    fetch('/api/iot/publish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: batch }) })
      .catch(() => { this.status = 'offline'; });
  }

  _connect() {
    try {
      const es = new EventSource('/api/iot/stream');
      es.onopen = () => { this.status = 'connected'; };
      es.onerror = () => { this.status = 'reconnecting'; };
      es.onmessage = (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.data && m.data._origin === 'ui') return;     // already delivered locally
        this.serverMsgs++;
        this._dispatch(m);
      };
      this.es = es;
    } catch { this.status = 'unavailable'; }
  }
}

export const MSG_LABEL = {
  V2V_TELEMETRY: 'V2V', V2V_HAZARD: 'V2V HAZARD', V2V_CONGESTION: 'V2V TRAFFIC', V2V_ACCIDENT: 'V2V ACCIDENT',
  V2V_ROAD_CONDITION: 'V2V ROAD', V2I_SPAT: 'V2I SPaT', V2I_ADVISORY: 'V2I RSU', V2I_TLS_COMMAND: 'V2I SIGNAL',
  EGO_BSM: 'EGO BSM', SYSTEM: 'SYSTEM',
};

export function describe(m) {
  const d = m.data || {};
  switch (m.type) {
    case 'V2V_TELEMETRY': return `${m.sender} ${d.speed_kmh ?? '?'} km/h on ${d.road || 'road'} (free-flow ${d.free_flow_kmh ?? '?'})`;
    case 'V2V_HAZARD': return `${m.sender}: ${String(d.hazard || '').toUpperCase()} ${d.sub || ''} ${d.dist != null ? d.dist + ' m ahead of it' : ''}, braking ${d.braking ?? '?'} m/s2`;
    case 'V2V_CONGESTION': return `${m.sender}: ${d.note || 'congestion reported'} (speed x${d.factor ?? '?'})`;
    case 'V2V_ACCIDENT': return `${m.sender}: ${d.note || 'accident'} - ${d.lanes_blocked ?? '?'} lane(s) blocked`;
    case 'V2V_ROAD_CONDITION': return `${m.sender}: ${d.note || d.condition}`;
    case 'V2I_SPAT': return `${m.sender}: ${(d.states || []).map((s, i) => `axis${i} ${s.color}${s.toRed != null && s.color === 'green' ? ' (red in ' + s.toRed.toFixed(1) + 's)' : ''}`).join(' | ')}`;
    case 'V2I_ADVISORY': return `${m.sender}: ${d.variable_message_sign || d.message || ''}`;
    case 'V2I_TLS_COMMAND': return `${m.sender}: ${d.request || ''} -> ${d.granted ? 'GRANTED' : 'DENIED'} (${d.reason || ''})`;
    case 'EGO_BSM': return `ego ${d.speed_kmh} km/h, heading ${d.heading}`;
    default: return d.message || JSON.stringify(d).slice(0, 90);
  }
}
