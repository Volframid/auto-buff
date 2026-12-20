'use strict';

// A rule is local to one gauge identity. Never infer an immunity from missing damage.
const defaults = [
  { zone: 9044, huntingZoneId: 444, templateId: 1000, stopAtPercent: 22, invulnerabilityBuffIds: [] },
  { zone: 9044, huntingZoneId: 444, templateId: 2000, stopAtPercent: 2, invulnerabilityBuffIds: [] }
];

module.exports = class BossGuard {
  static validate(data) {
    data.bossGuard ??= { enabled: false, rules: defaults };
    const { enabled, rules } = data.bossGuard;
    if (typeof enabled !== 'boolean' || !Array.isArray(rules)) throw Error('Invalid bossGuard settings.');
    const keys = new Set();
    for (const rule of rules) {
      const { zone, huntingZoneId, templateId, stopAtPercent, invulnerabilityBuffIds = [] } = rule;
      const key = [zone, huntingZoneId, templateId].join('/');
      if (keys.has(key) || !Array.isArray(invulnerabilityBuffIds) ||
          ![zone, huntingZoneId, templateId, ...invulnerabilityBuffIds].every(n => Number.isSafeInteger(n) && n > 0) ||
          !Number.isInteger(stopAtPercent) || stopAtPercent < 0 || stopAtPercent >= 100 || zone === 9126)
        throw Error('Invalid or duplicate bossGuard rule: ' + key);
      keys.add(key);
    }
  }
  constructor(mod, changed) {
    this.mod = mod;
    this.changed = changed;
    this.shields = new Map();
    this.clear();
  }
  clear() {
    this.id = null;
    this.rule = null;
    this.hp = null;
    this.hold = '';
    this.low = false;
    for (const timer of this.shields.values()) if (timer != null) this.mod.clearTimeout(timer);
    this.shields.clear();
  }
  reason() {
    return this.hold || (this.low ? 'HP threshold' : this.shields.size ? 'invulnerability' : '');
  }
  gauge(config, zone, packet) {
    if (!config.enabled || packet.maxHp <= 0n) return;
    const rule = config.rules.find(r => r.zone === zone && r.huntingZoneId === packet.huntingZoneId &&
      r.templateId === packet.templateId);
    if (!rule && !this.rule) return;
    if (this.id !== packet.id || this.rule !== rule) {
      if (!rule && !packet.target && packet.curHp >= packet.maxHp) return;
      this.clear();
      this.rule = rule;
      this.id = rule ? packet.id : null;
      this.changed();
    }
    this.health(packet.id, packet.curHp, packet.maxHp, Boolean(packet.target));
  }
  health(id, hp, max, targeted = false) {
    if (!this.rule || this.id !== id || max <= 0n) return;
    const previous = this.reason();
    if (this.hold === 'fight ended') return;
    if (hp <= 0n) this.hold = 'fight ended';
    else if (hp >= max && !targeted && this.hp !== null && this.hp < max) this.hold = 'boss reset';
    else if (this.hold &&
        (hp < this.hp || (targeted && hp >= max && this.hold === 'boss reset'))) this.hold = '';
    this.low = hp * 100n <= max * BigInt(this.rule.stopAtPercent);
    this.hp = hp;
    if (previous !== this.reason()) this.changed();
  }
  pause(reason, id = this.id) {
    if (!this.rule || this.id !== id || this.hold === 'fight ended') return;
    this.hold = reason;
    this.changed();
  }
  abnormal(name, event) {
    if (!this.rule || event.target !== this.id || !this.rule.invulnerabilityBuffIds?.includes(event.id)) return;
    const old = this.shields.get(event.id);
    if (old != null) this.mod.clearTimeout(old);
    this.shields.delete(event.id);
    if (name !== 'S_ABNORMALITY_END') {
      const ms = Number(event.duration);
      const timer = Number.isSafeInteger(ms) && ms > 0 && ms <= 2147483647 ? this.mod.setTimeout(() => {
        this.shields.delete(event.id);
        this.changed();
      }, ms) : null;
      this.shields.set(event.id, timer);
    }
    this.changed();
  }
};
