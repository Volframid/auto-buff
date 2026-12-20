'use strict';

// Asura 100.02 #97. Both wines share drink cooldown 80078 with beer.
const RED = { name: 'Red Wine', item: 986420, buff: 70258 };
const WHITE = { name: 'White Wine', item: 986421, buff: 70259 };
const WINES = new Map([
  ...['warrior', 'lancer', 'slayer', 'berserker', 'archer', 'brawler', 'valkyrie',
    'fighter', 'glaiver'].map(job => [job, RED]),
  ...['sorcerer', 'priest', 'mystic', 'reaper', 'gunner', 'ninja',
    'elementalist', 'soulless', 'engineer', 'assassin'].map(job => [job, WHITE])
]);

// Server deadlines drive this scheduler. No polling, skill packets or fake buffs.
module.exports = class AutoBuffAutomation {
  static wineFor(job) { return WINES.get(job); }
  static isWineBuff(id) { return id === RED.buff || id === WHITE.buff; }
  static isWineItem(id) { return id === RED.item || id === WHITE.item; }

  constructor({ config, now, setTimeout, clearTimeout, available, wineAvailable, select, send, record, missing }) {
    this.wineAvailable = wineAvailable;
    this.wineAttempts = 0;
    this.drinkPendingUntil = 0;
    Object.assign(this, { config, now, setTimeout, clearTimeout, available, select, send, record, missing });
    this.buffs = new Map();
    this.cooldowns = new Map();
    this.cooldownBuffs = new Map();
    this.attempts = new Map();
    this.done = new Set();
    this.timer = null;
    this.nextSendAt = 0;
  }
  activeUntil() {
    return Math.max(0, ...this.triggerIds().map(id => this.buffs.get(id) || 0));
  }
  triggerIds() { return this.config.triggerBuffIds ?? this.config.adrenalineBuffIds ?? []; }
  active() { return this.activeUntil() > this.now(); }
  itemWindowAllows(kind, at) {
    // Shared class profiles already select the actual trigger buffs. This guard
    // applies only to automatic brooch use, including delayed/retried requests.
    return kind !== 'brooch' || this.activeUntil() - at >= 15000;
  }
  cooldownUntil(kind, candidates) {
    const ids = kind === 'brooch' ? candidates.map(item => item.id) :
      [...this.config.beer.itemIds, RED.item, WHITE.item];
    return Math.max(0, ...ids.map(id => this.cooldowns.get(id) || 0),
      ...(this.config[kind === 'wine' ? 'beer' : kind].cooldownBuffIds || []).map(id => this.cooldownBuffs.get(id) || 0));
  }
  wineUntil() { return Math.max(this.buffs.get(RED.buff) || 0, this.buffs.get(WHITE.buff) || 0); }
  blockedUntil(kind) {
    const expires = Math.max(0, ...this.config[kind].buffIds.map(id => this.buffs.get(id) || 0));
    return kind === 'beer' ? Math.max(expires, this.wineUntil(), this.drinkPendingUntil) : expires;
  }
  // Only the actual effect controls renewal. The shorter item cooldown can
  // postpone a request after death, but cannot trigger an early refresh.
  wineDeadline(now) {
    if (this.config.consumable !== 'wine' || !this.wineAvailable() ||
        this.wineAttempts >= this.config.maxAttempts) return Infinity;
    return Math.max(now, this.wineUntil() - 1000, this.drinkPendingUntil, this.nextSendAt,
      this.cooldownUntil('wine'), ...this.config.beer.buffIds.map(id => this.buffs.get(id) || 0));
  }
  buff(id, duration) {
    const wasActive = this.active();
    this.buffs.set(id, this.now() + duration);
    if (AutoBuffAutomation.isWineBuff(id) && duration > 1000) {
      this.wineAttempts = 0;
      this.drinkPendingUntil = 0;
      this.record('ITEM_BUFF_CONFIRMED', { kind: 'wine', id, duration });
    }
    if (this.triggerIds().includes(id) && !wasActive) {
      this.attempts.clear(); this.done.clear();
      if (this.config.consumable !== 'wine') this.nextSendAt = 0;
      this.record('CLASS_BUFF_ACTIVE', { id, durationMs: Number.isFinite(duration) ? duration : null,
        infinite: duration === Infinity, class: this.config.playerClass, names: this.config.triggerNames });
    }
    for (const kind of ['brooch', 'beer']) {
      if ((this.config[kind].cooldownBuffIds || []).includes(id))
        this.cooldownBuffs.set(id, this.now() + duration);
      if (this.config[kind].buffIds.includes(id) && this.active()) {
        this.done.add(kind);
        this.record('ITEM_BUFF_CONFIRMED', { kind, id });
      }
    }
    this.wake();
  }
  endBuff(id) { this.buffs.delete(id); this.cooldownBuffs.delete(id); this.wake(); }
  cooldown(id, until) {
    this.cooldowns.set(id, until);
    // A reported remaining cooldown can be a rejected use, not a success.
    // Wait for this deadline rather than marking the item consumed.
    if (until > this.now()) this.attempts.delete(id);
    this.record('ITEM_COOLDOWN', { id, remainingMs: Math.max(0, until - this.now()) });
    this.wake();
  }
  manual(id) {
    if (AutoBuffAutomation.isWineItem(id) || this.config.beer.itemIds.includes(id)) {
      this.drinkPendingUntil = this.now() + this.config.acknowledgementMs;
      this.wake();
    }
    if (!this.active()) return;
    const attempt = this.attempts.get(id) || { count: 0, nextAt: 0 };
    attempt.count++;
    attempt.nextAt = this.now() + this.config.acknowledgementMs + this.config.retryDelayMs;
    this.attempts.set(id, attempt);
    this.wake();
  }
  wake() {
    if (this.timer !== null) this.clearTimeout(this.timer);
    this.timer = null;
    if (!this.config.enabled) return;
    const now = this.now(), expires = this.activeUntil();
    let next = expires > now ? expires : Infinity;
    const wineAt = this.wineDeadline(now);
    if (wineAt < next) {
      if (this.select('wine').length) next = wineAt;
      else if (wineAt <= now) this.missing?.('wine');
      else next = wineAt;
    }
    if (expires > now && this.available()) {
      for (const kind of ['brooch', 'beer']) {
        if (!this.config[kind].enabled || this.done.has(kind)) continue;
        if (!this.itemWindowAllows(kind, now)) continue;
        const buffUntil = this.blockedUntil(kind);
        if (buffUntil > now) { next = Math.min(next, buffUntil); continue; }
        const candidates = this.select(kind);
        if (!candidates.length) this.missing?.(kind);
        // Server item cooldown is normally shared among variants of the same item.
        const familyUntil = this.cooldownUntil(kind, candidates);
        for (const item of candidates.slice(0, 1)) {
          const attempt = this.attempts.get(item.id);
          if (attempt?.count >= this.config.maxAttempts && familyUntil <= now) continue;
          const readyAt = Math.max(familyUntil > now ? familyUntil + 10 : now,
            attempt?.nextAt || 0, this.nextSendAt);
          if (readyAt < expires && this.itemWindowAllows(kind, readyAt)) next = Math.min(next, readyAt);
        }
      }
    }
    // Infinite buffs have no expiry timer; only actual item deadlines schedule work.
    if (Number.isFinite(next))
      this.timer = this.setTimeout(() => { this.timer = null; this.tick(); }, Math.max(1, next - now));
  }
  tick() {
    if (!this.config.enabled) return;
    const now = this.now();
    if (this.active() && this.available() && this.tryClassItem(now)) {
      this.wake();
      return;
    }
    if (this.wineDeadline(now) <= now) {
      const item = this.select('wine')[0];
      if (item) {
        const attempt = ++this.wineAttempts;
        this.nextSendAt = now + this.config.itemSpacingMs;
        this.drinkPendingUntil = now + this.config.acknowledgementMs + this.config.retryDelayMs * attempt;
        this.request('wine', item, attempt, { wineRemainingMs: Math.max(0, this.wineUntil() - now) });
      }
    }
    this.wake();
  }
  request(kind, item, attempt, details) {
    this.record('AUTO_ITEM_REQUEST', { kind, id: item.id, attempt, ...details });
    try { this.send(item); }
    catch (error) { this.record('AUTO_ITEM_SEND_ERROR', { kind, id: item.id, message: error.message }); }
  }
  tryClassItem(now) {
    for (const kind of ['brooch', 'beer']) {
      if (!this.config[kind].enabled || this.done.has(kind)) continue;
      if (!this.itemWindowAllows(kind, now)) continue;
      if (this.blockedUntil(kind) > now) continue;
      const candidates = this.select(kind);
      if (this.cooldownUntil(kind, candidates) > now) continue;
      const item = candidates[0];
      if (!item) continue;
      const attempt = this.attempts.get(item.id) || { count: 0, nextAt: 0 };
      if (attempt.count >= this.config.maxAttempts || attempt.nextAt > now || this.nextSendAt > now) continue;
      attempt.count++;
      attempt.nextAt = now + this.config.acknowledgementMs + this.config.retryDelayMs * attempt.count;
      this.attempts.set(item.id, attempt);
      this.nextSendAt = now + this.config.itemSpacingMs;
      const remaining = this.activeUntil() - now;
      if (kind === 'beer') this.drinkPendingUntil = now + this.config.acknowledgementMs;
      this.request(kind, item, attempt.count, {
        classBuffRemainingMs: Number.isFinite(remaining) ? remaining : null,
        classBuffInfinite: remaining === Infinity });
      return true;
    }
    return false;
  }
  reset(clearCooldowns = false, keepDrinks = false) {
    if (this.timer !== null) this.clearTimeout(this.timer);
    this.timer = null; this.attempts.clear(); this.done.clear(); this.nextSendAt = 0;
    if (keepDrinks) {
      for (const id of this.buffs.keys())
        if (!AutoBuffAutomation.isWineBuff(id) && !this.config.beer.buffIds.includes(id)) this.buffs.delete(id);
    } else {
      this.buffs.clear();
      this.drinkPendingUntil = 0;
    }
    this.wineAttempts = 0;
    if (clearCooldowns) { this.cooldowns.clear(); this.cooldownBuffs.clear(); }
  }
};
