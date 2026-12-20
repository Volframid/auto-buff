'use strict';

const fs = require('fs');
const path = require('path');
const Automation = require('./lib/automation');
const BossGuard = require('./lib/boss-guard');

const PETRAX_ZONE = 9126;
const BAHAAR_ZONE = 9044;
const BAHAAR_HUNTING_ZONE = 444;
const BAHAAR_PHASE_ONE = 1000;
const BAHAAR_PHASE_TWO = 2000;

module.exports = function AutoBuff(mod) {
  mod.game.initialize(['me', 'inventory', 'contract']);
  const configPath = path.join(__dirname, 'config.json');
  const profilesPath = path.join(__dirname, 'class-buffs.json');
  const statePath = path.join(__dirname, 'cooldowns.json');
  let config = readConfig(), profiles = readProfiles(), profileClass = null, profile = null;
  let location = null, facing = 0, character = null, learning = null, logFile = null;
  let inCombat = Boolean(mod.game.me.inCombat), bossFightEnded = false;
  const bosses = new Map();
  const bahaarBossPhases = new Map();
  let bahaarPhase = null;
  let bahaarPhaseOneHp = null;
  const acceptedTriggers = new Set();
  let ownCastAt = -Infinity;
  let broochRequest = null, autoBroochId = null;
  const stored = readJson(statePath, {});
  const options = { order: -9000002, filter: { fake: false, modified: null, silenced: null } };
  const guard = new BossGuard(mod, () => {
    record('BOSS_GUARD', { gameId: guard.id, reason: guard.reason() });
    engine.wake();
  });
  const engine = new Automation({
    config, now: Date.now,
    setTimeout: (fn, delay) => mod.setTimeout(fn, delay), clearTimeout: timer => mod.clearTimeout(timer),
    available: () => mod.game.isIngame && !mod.game.isInLoadingScreen && mod.game.me.alive &&
      (mod.game.me.zone === PETRAX_ZONE || (inCombat && !bossFightEnded && !bahaarPaused() && !guard.reason())) &&
      !!profile && profileClass === mod.game.me.class && !mod.game.me.mounted && !mod.game.contract.active && location !== null,
    wineAvailable: () => inCombat && !bossFightEnded && !bahaarPaused() && !guard.reason() && mod.game.me.inDungeon === true &&
      mod.game.isIngame && !mod.game.isInLoadingScreen && mod.game.me.alive &&
      !mod.game.me.mounted && !mod.game.contract.active && location !== null,
    select: selectItems,
    missing: kind => mod.game.emit('auto-buff:missing', kind),
    send: sendItem,
    record
  });
  applyProfile();

  function readProfiles() {
    const data = readJson(profilesPath, null);
    const ids = list => Array.isArray(list) && list.length > 0 && list.every(id => Number.isInteger(id) && id > 0);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid class-buffs.json.');
    for (const [job, entry] of Object.entries(data)) {
      if (!Array.isArray(entry.skills) || !entry.skills.length ||
          entry.requiresOwnCast !== undefined && typeof entry.requiresOwnCast !== 'boolean' ||
          !entry.skills.every(skill => typeof skill.name === 'string' && skill.name.length && ids(skill.skillIds) && ids(skill.buffIds)))
        throw new Error(`Invalid class buff profile: ${job}.`);
    }
    return data;
  }
  function applyProfile() {
    const job = mod.game.me.class;
    if (profileClass !== job) {
      engine.reset(false, true); acceptedTriggers.clear(); ownCastAt = -Infinity;
    }
    profileClass = job; profile = profiles[job] || null;
    const triggerBuffIds = [...new Set([
      ...(profile?.skills.flatMap(skill => skill.buffIds) || []),
      ...(job === 'lancer' ? config.adrenalineBuffIds : [])
    ])];
    engine.config = { ...config, triggerBuffIds, playerClass: job,
      triggerNames: profile?.skills.map(skill => skill.name) || [] };
    for (const id of acceptedTriggers) if (!triggerBuffIds.includes(id)) {
      acceptedTriggers.delete(id); engine.buffs.delete(id);
    }
    engine.wake();
  }
  function observeOwnCast(packet) {
    if (profileClass !== mod.game.me.class) applyProfile();
    const id = Number(typeof packet.skill === 'object' ? packet.skill?.id : packet.skill);
    if (profile?.requiresOwnCast && profile.skills.some(skill => skill.skillIds.includes(id))) {
      ownCastAt = Date.now();
      record('CLASS_BUFF_CAST', { class: profileClass, skillId: id });
    }
  }

  function message(text) { mod.command.message(`[Auto Buff] ${text}`); }
  function readJson(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
    catch (error) {
      if (error.code === 'ENOENT') return fallback;
      throw new Error(`Cannot read ${file}: ${error.message}`);
    }
  }
  function readConfig() {
    const data = readJson(configPath, null);
    const ids = list => Array.isArray(list) && list.every(id => Number.isInteger(id) && id > 0);
    if (!data || typeof data.enabled !== 'boolean' || !ids(data.adrenalineBuffIds) ||
        !data.adrenalineBuffIds.length || !ids(data.beer?.itemIds) || !ids(data.beer?.buffIds) ||
        !ids(data.brooch?.buffIds) || typeof data.beer.enabled !== 'boolean' ||
        typeof data.brooch.enabled !== 'boolean' ||
        !(data.brooch.itemId === null || Number.isInteger(data.brooch.itemId) && data.brooch.itemId > 0))
      throw new Error('Invalid Auto Buff config: IDs must be positive integers.');
    for (const kind of ['brooch', 'beer']) {
      data[kind].cooldownBuffIds ??= [];
      if (!ids(data[kind].cooldownBuffIds)) throw new Error(`Invalid ${kind} cooldownBuffIds.`);
    }
    for (const [key, min, max] of [['acknowledgementMs', 100, 5000], ['retryDelayMs', 100, 5000],
      ['maxAttempts', 1, 5], ['itemSpacingMs', 50, 1000]]) {
      if (!Number.isInteger(data[key]) || data[key] < min || data[key] > max)
        throw new Error(`Invalid ${key}: expected ${min}..${max}.`);
    }
    data.consumable ??= 'beer';
    if (!['wine', 'beer'].includes(data.consumable)) throw new Error('Invalid consumable. Choose beer or wine.');
    if (data.consumable === 'wine') data.beer.enabled = false;
    BossGuard.validate(data);
    return data;
  }
  function save(file, data) {
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n');
    fs.renameSync(temporary, file);
  }
  function record(stage, data = {}) {
    if (!logFile) return;
    try { fs.appendFileSync(logFile, JSON.stringify({ utc: new Date().toISOString(), stage,
      character, ...data }, (_, value) => typeof value === 'bigint' ? value.toString() : value) + '\n'); }
    catch (error) { logFile = null; mod.error(`Auto Buff log stopped: ${error.message}`); }
  }
  function selectItems(kind) {
    if (kind === 'brooch') {
      // The installed S_ITEMLIST definition identifies equipment slot 20 as brooch.
      const equipped = mod.game.inventory.equipmentItems.find(item => item.slot === 20);
      return equipped && (!config.brooch.itemId || config.brooch.itemId === equipped.id) ? [equipped] : [];
    }
    if (kind === 'wine') {
      const wine = Automation.wineFor(mod.game.me.class);
      const item = wine && mod.game.inventory.findInBagOrPockets(wine.item);
      return item && item.amount > 0 ? [item] : [];
    }
    return config.beer.itemIds.filter(id => !Automation.isWineItem(id))
      .map(id => mod.game.inventory.findInBagOrPockets(id))
      .filter(item => item && item.amount > 0);
  }
  function sendItem(item) {
    const packet = {
      gameId: mod.game.me.gameId, id: item.id, dbid: item.dbid || 0n, target: 0n, amount: 1,
      dest: { x: 0, y: 0, z: 0 }, loc: location, w: facing,
      unk1: 0, unk2: 0, unk3: 0, unk4: true
    };
    if (selectItems('brooch')[0]?.id === item.id)
      broochRequest = { id: item.id, until: Date.now() + config.acknowledgementMs };
    record('AUTO_ITEM_PACKET', packet);
    try {
      if (mod.toServer('C_USE_ITEM', 3, packet) === false && broochRequest?.id === item.id)
        broochRequest = null;
    } catch (error) {
      if (broochRequest?.id === item.id) broochRequest = null;
      throw error;
    }
  }
  function saveCooldowns() {
    if (!character) return;
    stored[character] = {
      items: Object.fromEntries([...engine.cooldowns].filter(([, until]) => until > Date.now())),
      buffs: Object.fromEntries([...engine.cooldownBuffs].filter(([, until]) => until > Date.now()))
    };
    try { save(statePath, stored); }
    catch (error) { mod.error(`Cannot save item cooldowns: ${error.message}`); }
  }
  function ownBuff(name, packet) {
    if (packet.target !== mod.game.me.gameId) return guard.abnormal(name, packet);
    if (profileClass !== mod.game.me.class) applyProfile();
    record(name, { id: packet.id, duration: packet.duration, stacks: packet.stacks,
      source: packet.source, class: profileClass,
      name: mod.game.data?.abnormalities?.get(packet.id)?.name });
    const trigger = engine.triggerIds().includes(packet.id);
    if (!trigger && !Automation.isWineBuff(packet.id) && !['brooch', 'beer'].some(kind =>
        config[kind].buffIds.includes(packet.id) || config[kind].cooldownBuffIds.includes(packet.id))) return;
    if (name === 'S_ABNORMALITY_END') {
      if (engine.cooldownBuffs.get(packet.id) > Date.now()) holdBahaarReset(name);
      acceptedTriggers.delete(packet.id); engine.endBuff(packet.id);
    }
    else {
      // Shared healer buffs must follow our own cast, not a party member's buff.
      if (trigger && profile?.requiresOwnCast && !acceptedTriggers.has(packet.id)) {
        const recentCast = Date.now() - ownCastAt <= 15000;
        const ownSource = packet.source === mod.game.me.gameId;
        if (!recentCast && !ownSource) {
          record('CLASS_BUFF_IGNORED', { id: packet.id, reason: 'no-own-cast' }); return;
        }
        if (profileClass === 'priest' && packet.source != null && packet.source !== 0n && !ownSource) {
          record('CLASS_BUFF_IGNORED', { id: packet.id, reason: 'other-caster' }); return;
        }
      }
      const duration = Number(packet.duration);
      const data = mod.game.data?.abnormalities?.get(packet.id);
      const infinite = trigger && profileClass === 'brawler' &&
        (data?.infinity === true || data?.infinity === 1 || data?.infinity === 'true');
      if (infinite || Number.isSafeInteger(duration) && duration > 0) {
        if (trigger) acceptedTriggers.add(packet.id);
        if (config.brooch.buffIds.includes(packet.id)) {
          autoBroochId = broochRequest?.until >= Date.now() ? broochRequest.id : null;
          broochRequest = null;
        }
        engine.buff(packet.id, infinite ? Infinity : duration);
      }
    }
    if (['brooch', 'beer'].some(kind => config[kind].cooldownBuffIds.includes(packet.id))) saveCooldowns();
  }
  mod.hook('S_ABNORMALITY_BEGIN', mod.majorPatchVersion <= 106 ? 4 : 5, options,
    packet => ownBuff('S_ABNORMALITY_BEGIN', packet));
  mod.hook('S_ABNORMALITY_REFRESH', 2, options, packet => ownBuff('S_ABNORMALITY_REFRESH', packet));
  mod.hook('S_ABNORMALITY_END', 1, options, packet => ownBuff('S_ABNORMALITY_END', packet));
  mod.hook('S_START_COOLTIME_ITEM', 1, options, packet => {
    const milliseconds = Number(packet.cooldown) * 1000;
    if (!Number.isFinite(milliseconds) || milliseconds < 0) return;
    const trackedItem = Automation.isWineItem(packet.item) || config.beer.itemIds.includes(packet.item) ||
      selectItems('brooch').some(item => item.id === packet.item);
    // The phase reset can arrive before the health update that closes phase one.
    if (trackedItem && milliseconds === 0 && engine.cooldowns.get(packet.item) > Date.now())
      holdBahaarReset('S_START_COOLTIME_ITEM');
    engine.cooldown(packet.item, Date.now() + milliseconds);
    if (trackedItem) saveCooldowns();
  });
  mod.hook('C_USE_ITEM', 3, { order: -9000002, filter: { fake: false, modified: null, silenced: false } }, packet => {
    record('MANUAL_ITEM_REQUEST', { ...packet,
      name: mod.game.data?.items?.get(packet.id)?.name });
    if (learning && learning.until > Date.now()) {
      const kind = learning.kind;
      if (kind === 'beer' && Automation.isWineItem(packet.id)) {
        message('Wine cannot be learned as beer. Use auto wine to select it.');
      } else if (kind === 'brooch' && !selectItems('brooch').some(item => item.id === packet.id)) {
        message('Learning: use the equipped brooch. Other items are ignored.');
      } else {
        if (kind === 'brooch') config.brooch.itemId = packet.id;
        else config.beer.itemIds = [packet.id];
        try { save(configPath, config); message(`${kind} learned: item ${packet.id}.`); }
        catch (error) { message(`Could not save: ${error.message}`); }
        learning = null;
      }
    }
    if (selectItems('brooch')[0]?.id === packet.id) broochRequest = autoBroochId = null;
    engine.manual(packet.id);
  });
  mod.hook('S_SYSTEM_MESSAGE', 1, options, packet => {
    if (!logFile || (!engine.active() && config.consumable !== 'wine')) return;
    record('SYSTEM_MESSAGE', { message: packet.message });
  });
  function resetCombat(active = false) {
    // A combat flag can flicker during a mechanic. Keep a live restriction until
    // fresh boss evidence, but do not carry a defeated boss into a new pull.
    if (guard.hold === 'fight ended') guard.clear();
    inCombat = active;
    bossFightEnded = false;
    bosses.clear();
  }
  function resetEncounter(active = false) {
    guard.clear();
    resetCombat(active);
    bahaarPhase = null;
    bahaarPhaseOneHp = null;
    bahaarBossPhases.clear();
  }
  function bahaarPaused() {
    return mod.game.me.zone === BAHAAR_ZONE &&
      (bahaarPhase === 'confirming-reset' || bahaarPhase === 'intermission');
  }
  function setBahaarPhase(phase, packetName) {
    if (bahaarPhase === phase) return;
    bahaarPhase = phase;
    record('BAHAAR_PHASE', { phase, packetName });
    engine.wake();
  }
  function holdBahaarReset(packetName) {
    guard.pause('cooldown reset');
    if (mod.game.me.zone === BAHAAR_ZONE && bahaarPhase === 'phase-one')
      setBahaarPhase('confirming-reset', packetName);
  }
  function bossDied(gameId, packetName) {
    if (!bosses.has(gameId) || bosses.get(gameId) === 'dead') return;
    guard.pause('fight ended', gameId);
    bosses.set(gameId, 'dead');
    if (!inCombat) return;
    for (const status of bosses.values()) if (status === 'active') return;
    bossFightEnded = true;
    record('BOSS_FIGHT_ENDED', { gameId, packetName });
    engine.wake();
  }
  function markBossActive(gameId) {
    bosses.set(gameId, 'active');
    if (bossFightEnded) {
      bossFightEnded = false;
      engine.wake();
    }
  }
  function observeBahaarHealth(gameId, curHp, maxHp, hasTarget, packetName) {
    const template = bahaarBossPhases.get(gameId);
    if (template === BAHAAR_PHASE_ONE) {
      if (bahaarPhase === 'intermission' || bahaarPhase === 'phase-two') return true;
      if (curHp * 5n <= maxHp) {
        setBahaarPhase('intermission', packetName);
        bossDied(gameId, packetName);
        return true;
      }
      if (bahaarPhase === 'confirming-reset') {
        // A repeated gauge can still report the pre-reset HP.
        if (packetName !== 'S_CREATURE_CHANGE_HP' || curHp >= bahaarPhaseOneHp) return false;
        setBahaarPhase('phase-one', packetName);
      } else if (curHp < maxHp || (bahaarPhase === null && hasTarget)) {
        setBahaarPhase('phase-one', packetName);
      }
      bahaarPhaseOneHp = curHp;
    } else if (template === BAHAAR_PHASE_TWO && curHp > 0n && curHp < maxHp) {
      setBahaarPhase('phase-two', packetName);
    }
    return false;
  }
  function observeBossHealth(gameId, curHp, maxHp, hasTarget, packetName) {
    if (maxHp <= 0n || bosses.get(gameId) === 'dead') return;
    if (mod.game.me.zone === BAHAAR_ZONE &&
        observeBahaarHealth(gameId, curHp, maxHp, hasTarget, packetName)) return;
    if (curHp <= 0n) { bossDied(gameId, packetName); return; }
    // A full, untargeted gauge identifies the boss without marking it active.
    if (curHp >= maxHp && !hasTarget) {
      if (!bosses.has(gameId)) bosses.set(gameId, 'seen');
      return;
    }
    markBossActive(gameId);
  }
  mod.hook('S_USER_STATUS', mod.majorPatchVersion >= 108 ? 4 : 3, options, packet => {
    if (packet.gameId !== mod.game.me.gameId) return;
    const active = packet.status === 1;
    if (active === inCombat) return;
    if (active) {
      inCombat = true;
      engine.wineAttempts = 0;
    } else resetCombat();
    engine.wake();
  });
  mod.hook('S_BOSS_GAGE_INFO', 3, options, packet => {
    if (!mod.game.isIngame || mod.game.isInLoadingScreen) return;
    if (mod.game.me.zone === BAHAAR_ZONE && packet.huntingZoneId === BAHAAR_HUNTING_ZONE &&
        (packet.templateId === BAHAAR_PHASE_ONE || packet.templateId === BAHAAR_PHASE_TWO)) {
      // A late gauge from a different P1 entity must not replace the live P2 rule.
      if (packet.templateId === BAHAAR_PHASE_ONE && guard.rule?.templateId === BAHAAR_PHASE_TWO &&
          bahaarPhase === 'phase-two') return;
      if (packet.templateId === BAHAAR_PHASE_TWO && packet.maxHp > 0n && packet.curHp >= packet.maxHp &&
          guard.rule?.templateId === BAHAAR_PHASE_ONE && guard.low && bahaarPhase === 'phase-one')
        setBahaarPhase('intermission', 'S_BOSS_GAGE_INFO');
      const previous = bahaarBossPhases.get(packet.id);
      if (previous === BAHAAR_PHASE_TWO && packet.templateId === BAHAAR_PHASE_ONE) return;
      if (previous === BAHAAR_PHASE_ONE && packet.templateId === BAHAAR_PHASE_TWO) bosses.delete(packet.id);
      bahaarBossPhases.set(packet.id, packet.templateId);
    }
    guard.gauge(config.bossGuard, mod.game.me.zone, packet);
    observeBossHealth(packet.id, packet.curHp, packet.maxHp, Boolean(packet.target), 'S_BOSS_GAGE_INFO');
  });
  mod.hook('S_CREATURE_CHANGE_HP', 6, options, packet => {
    guard.health(packet.target, packet.curHp, packet.maxHp);
    if (bosses.has(packet.target) || bahaarBossPhases.has(packet.target))
      observeBossHealth(packet.target, packet.curHp, packet.maxHp, false, 'S_CREATURE_CHANGE_HP');
  });
  mod.hook('S_NPC_STATUS', 2, options, packet => {
    if (mod.game.me.zone !== BAHAAR_ZONE || !bahaarPaused() || packet.status !== 2 ||
        bahaarBossPhases.get(packet.gameId) !== BAHAAR_PHASE_TWO ||
        bosses.get(packet.gameId) === 'dead') return;
    markBossActive(packet.gameId);
    setBahaarPhase('phase-two', 'S_NPC_STATUS');
  });
  mod.hook('S_CREATURE_LIFE', 3, options, packet => {
    // Game state emits resurrect after this hook, even if no movement follows.
    if (packet.alive && packet.gameId === mod.game.me.gameId && !mod.game.me.alive && packet.loc)
      location = packet.loc;
    if (!packet.alive) bossDied(packet.gameId, 'S_CREATURE_LIFE');
  });
  mod.hook('S_DESPAWN_NPC', 3, options, packet => {
    guard.pause('boss despawned', packet.gameId);
    if (packet.type === 5) bossDied(packet.gameId, 'S_DESPAWN_NPC');
    else if (bosses.get(packet.gameId) !== 'dead') bosses.delete(packet.gameId);
  });
  mod.hook('S_LOGIN', mod.majorPatchVersion >= 86 ? 14 : 13, packet => {
    broochRequest = autoBroochId = null;
    engine.reset(true); location = null; learning = null;
    resetEncounter(packet.status === 1);
    acceptedTriggers.clear(); ownCastAt = -Infinity; applyProfile();
    character = `${packet.serverId ?? mod.serverId}:${packet.playerId ?? mod.game.me.playerId}`;
    const saved = stored[character] || {};
    for (const [id, until] of Object.entries(saved.items || saved))
      if (Number.isInteger(Number(id)) && Number.isFinite(until) && until > Date.now())
        engine.cooldowns.set(Number(id), until);
    for (const [id, until] of Object.entries(saved.buffs || {}))
      if (Number.isInteger(Number(id)) && Number.isFinite(until) && until > Date.now())
        engine.cooldownBuffs.set(Number(id), until);
  });
  mod.hook('S_SPAWN_ME', 3, packet => { location = packet.loc; facing = packet.w; applyProfile(); });
  mod.hook('C_START_SKILL', 7, { order: -9000002, filter: { fake: false, modified: null, silenced: false } }, observeOwnCast);
  mod.hook('C_PLAYER_LOCATION', 5, { filter: { fake: false } }, packet => {
    const wasUnknown = location === null;
    location = packet.loc; facing = packet.w;
    if (wasUnknown) engine.wake();
  });
  mod.hook('S_ACTION_STAGE', 9, options, packet => {
    if (packet.gameId === mod.game.me.gameId) {
      const wasUnknown = location === null;
      location = packet.loc; facing = packet.w; observeOwnCast(packet);
      if (wasUnknown) engine.wake();
    }
  });
  function pause() {
    resetEncounter(); engine.reset(false, true); acceptedTriggers.clear(); ownCastAt = -Infinity; location = null; learning = null;
  }
  function onDeath() {
    // Drop the effects, retain real cooldowns and encounter boundaries.
    guard.pause('awaiting fresh boss damage after death');
    engine.reset();
    acceptedTriggers.clear(); ownCastAt = -Infinity; location = null; learning = null;
  }
  function onResurrect() {
    inCombat = Boolean(mod.game.me.inCombat);
    engine.wake();
  }
  function leave() { saveCooldowns(); resetEncounter(); engine.reset(true); acceptedTriggers.clear(); ownCastAt = -Infinity;
    location = null; character = null; learning = null; }
  const onInventory = () => engine.wake();
  const onReady = () => applyProfile();
  mod.game.on('leave_game', leave);
  mod.game.on('enter_loading_screen', pause);
  mod.game.on('leave_loading_screen', onReady);
  mod.game.me.on('die', onDeath);
  mod.game.me.on('resurrect', onResurrect);
  mod.game.me.on('dismount', onReady);
  mod.game.me.on('change_template', onReady);
  mod.game.contract.on('end', onReady);
  mod.game.inventory.on('update', onInventory);

  function setEnabled(kind, enabled) {
    const next = kind ? { ...config, [kind]: { ...config[kind], enabled } } : { ...config, enabled };
    if (kind === 'beer' && enabled) next.consumable = 'beer';
    // Apply only after saving succeeds so an I/O error cannot change the active settings.
    save(configPath, next);
    config = next;
    applyProfile();
    message(`${kind || 'Auto Buff'} ${enabled ? 'ON' : 'OFF'}`);
  }

  function wineStatus() {
    const wine = Automation.wineFor(mod.game.me.class);
    const remaining = Math.max(0, engine.wineUntil() - Date.now());
    const cooldown = Math.max(0, engine.cooldownUntil('wine') - Date.now());
    const available = wine && selectItems('wine')[0];
    message(`${wine?.name || 'Unknown class'} ${config.consumable === 'wine' ? 'ON' : 'OFF'} | ` +
      `${available ? 'in inventory' : 'not found'} | buff ${Math.ceil(remaining / 1000)}s | drink cooldown ${Math.ceil(cooldown / 1000)}s`);
  }
  function chooseDrink(consumable) {
    const next = { ...config, consumable, beer: { ...config.beer, enabled: consumable === 'beer' } };
    try { save(configPath, next); }
    catch (error) { message('Could not save drink selection: ' + error.message); return; }
    if (config.consumable !== consumable) engine.wineAttempts = 0;
    config = next;
    if (learning?.kind === 'beer') learning = null;
    applyProfile();
    if (consumable === 'wine') wineStatus();
    else message('Beer selected. Wine OFF.');
    if (!config.enabled) message('Auto Buff is paused. Use buff on to resume.');
  }

  // The command module reads private channel 18 at order -10. Quest Manager
  // owns "auto", so only consume these two exact /8 messages before dispatch.
  mod.hook('C_CHAT', 1, { order: -11, filter: { fake: false, silenced: false } }, packet => {
    if (packet.channel !== 18) return;
    const text = packet.message.replace(/<[^>]+>/g, '').trim();
    const match = /^auto\s+(beer|wine)$/i.exec(text);
    if (!match) return;
    chooseDrink(match[1].toLowerCase());
    return false;
  });

  mod.command.add('buff', (action = 'status', argument) => {
    action = action.toLowerCase();
    if (action === 'guard') {
      const value = argument?.toLowerCase() || 'status';
      if (!['on', 'off', 'status'].includes(value)) return message('buff guard on/off/status');
      if (value !== 'status') {
        const next = { ...config, bossGuard: { ...config.bossGuard, enabled: value === 'on' } };
        try { save(configPath, next); }
        catch (error) { return message('Could not save guard: ' + error.message); }
        config = next;
        if (!next.bossGuard.enabled) guard.clear();
        applyProfile();
      }
      message('Boss guard ' + (config.bossGuard.enabled ? 'ON' : 'OFF') +
        ' | rules ' + config.bossGuard.rules.length + ' | ' + (guard.reason() || (guard.rule ? 'tracking' : 'waiting for gauge')));
    } else if (action === 'on' || action === 'off') {
      try { setEnabled(null, action === 'on'); }
      catch (error) { message(error.message); }
    } else if (action === 'beer' || action === 'brooch') {
      const option = argument?.toLowerCase();
      if (option === 'status') {
        const remaining = Math.max(0, engine.cooldownUntil(action, selectItems(action)) - Date.now());
        message(`${action} ${config[action].enabled ? 'ON' : 'OFF'} | known cooldown ${Math.ceil(remaining / 1000)}s`);
      } else if (option === undefined || option === 'on' || option === 'off') {
        try { setEnabled(action, option === undefined ? !config[action].enabled : option === 'on'); }
        catch (error) { message(error.message); }
      } else message(`buff ${action} [on/off/status]`);
    } else if (action === 'wine' && (!argument || argument.toLowerCase() === 'status')) {
      wineStatus();
    } else if (action === 'reload') {
      try {
        const nextConfig = readConfig(), nextProfiles = readProfiles();
        guard.clear(); config = nextConfig; profiles = nextProfiles; applyProfile();
        message('config.json and class-buffs.json reloaded.');
      }
      catch (error) { message(error.message); }
    } else if (action === 'learn' && ['brooch', 'beer'].includes(argument?.toLowerCase())) {
      learning = { kind: argument.toLowerCase(), until: Date.now() + 30000 };
      message(`Use ${learning.kind} manually once within 30 seconds. Its item ID will be saved.`);
    } else if (action === 'log') {
      if (logFile) { record('SESSION_END'); logFile = null; message('Log OFF.'); }
      else {
        const folder = path.join(__dirname, 'logs');
        try {
          fs.mkdirSync(folder, { recursive: true });
          logFile = path.join(folder, `auto-buff-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
          record('SESSION_START', { config, class: profileClass, profile }); message('Log ON.');
        } catch (error) { logFile = null; message(error.message); }
      }
    } else if (action === 'status') {
      message(`${config.enabled ? 'ON' : 'OFF'} | ${profileClass || 'unknown class'} | ` +
        `${engine.config.triggerNames.join(' / ') || 'no class profile'}: ${engine.active() ? 'active' : 'inactive'}`);
      wineStatus();
      for (const kind of ['brooch', 'beer']) {
        const items = selectItems(kind);
        const state = config[kind].enabled ? 'ON' : 'OFF';
        if (!items.length) { message(`${kind} ${state}: not found${kind === 'brooch' ? ' in equipped slot 20' : ' in inventory'}.`); continue; }
        const remaining = Math.max(0, engine.cooldownUntil(kind, items) - Date.now());
        message(`${kind} ${state}: ${items.map(item => item.id).join(', ')} | known cooldown ${Math.ceil(remaining / 1000)}s`);
      }
    } else message('auto beer/wine | buff guard on/off/status | buff wine status | buff on/off/status/reload/log | buff beer/brooch [on/off/status] | buff learn beer/brooch');
  });
  function reportState(state) {
    const now = Date.now();
    if (!config.enabled) return;
    state.broochId = profile && config.brooch.enabled && autoBroochId === selectItems('brooch')[0]?.id ? autoBroochId : null;
    if (!inCombat || !mod.game.me.alive || bossFightEnded || guard.reason() || bahaarPaused()) return;
    if (config.consumable === 'wine' && engine.wineDeadline(now) <= now && !selectItems('wine').length)
      state.wine = Automation.wineFor(mod.game.me.class)?.name;
    if (engine.active() && engine.available()) {
      for (const kind of ['beer', 'brooch']) {
        if (config[kind].enabled && !engine.done.has(kind) && engine.itemWindowAllows(kind, now) &&
            engine.blockedUntil(kind) <= now && !selectItems(kind).length)
          state[kind + 'Missing'] = true;
      }
    }
  }
  mod.game.on('auto-buff:query', reportState);
  this.destructor = () => {
    guard.clear();
    mod.game.removeListener('auto-buff:query', reportState);
    saveCooldowns(); engine.reset(true);
    mod.game.removeListener('leave_game', leave);
    mod.game.removeListener('enter_loading_screen', pause);
    mod.game.removeListener('leave_loading_screen', onReady);
    mod.game.me.removeListener('die', onDeath);
    mod.game.me.removeListener('resurrect', onResurrect);
    mod.game.me.removeListener('dismount', onReady);
    mod.game.me.removeListener('change_template', onReady);
    mod.game.contract.removeListener('end', onReady);
    mod.game.inventory.removeListener('update', onInventory);
    mod.command.remove('buff');
    record('MODULE_UNLOAD'); logFile = null;
  };
};
