'use strict';
// Run with node test/wine.cjs <Toolbox root>. Protocol 376012, memory transport only.
const fs = require('fs'), path = require('path'), assert = require('assert/strict'), vm = require('vm');
const { EventEmitter } = require('events');
const root = process.env.AUTO_BUFF_TEST_ROOT || path.resolve(__dirname, '..'), toolbox = path.resolve(process.argv[2] || path.join(root, '../..'));
global.TeraProxy = { DevMode: false };
const Dispatch = require(toolbox + '/node_modules/tera-network-proxy/lib/connection/dispatch');
const Command = require(toolbox + '/mods/command').NetworkMod;
const Me = require(toolbox + '/mods/tera-game-state/lib/me');
const data = require(toolbox + '/data/data.json');
const red = 986420, white = 986421, beer = 80081;
const loc = { x: 1, y: 2, z: 3 };
function fixture(job = 'lancer', channelType = 'dungeon', files = new Map()) {
  let now = 1000, serial = 0;
  const timers = new Map(), sent = [], quest = [], errors = [];
  const stock = new Set([red, white, beer]);
  const d = new Dispatch({
    metadata: { protocolVersion: 376012, majorPatchVersion: 100, minorPatchVersion: 2, platform: 'pc',
      dataFolder: toolbox + '/data', maps: { protocol: data.maps['376012'], sysmsg: {} } },
    sendServer() { assert.fail('Server write'); }, sendClient() { assert.fail('Client write'); }
  });
  const emit = (name, v, e) => d.handle(d.protocol.write(d.protocol.resolveIdentifier(name, v), e), name.startsWith('S_'), false);
  const game = Object.assign(new EventEmitter(), {
    data: { continents: new Map([[9044, { channelType }], [9126, { channelType }]]), abnormalities: new Map() },
    initialize() {}, inventory: Object.assign(new EventEmitter(), {
      equipmentItems: [{ slot: 20, id: 100, dbid: 8n }],
      findInBagOrPockets: id => stock.has(id) ? { id, amount: 10, dbid: 9n } : undefined
    }), contract: new EventEmitter(), isIngame: true, isInLoadingScreen: false
  });
  const mod = game.mod = {
    game, majorPatchVersion: 100, serverId: 10, info: { options: {} }, settings: {},
    hook: (...args) => d.hook('fixture', ...args), tryHook: (...args) => d.hook('fixture', ...args),
    error: err => errors.push(err), warn: err => errors.push(err),
    setTimeout(fn, delay) {
      assert(Number.isFinite(delay));
      timers.set(++serial, { fn, at: now + delay });
      return serial;
    },
    clearTimeout: id => timers.delete(id),
    toServer(name, v, packet) {
      assert.equal(name, 'C_USE_ITEM');
      const r = d.protocol.resolveIdentifier(name, v);
      const item = d.protocol.parse(r, d.protocol.write(r, packet));
      assert.equal(item.amount, 1);
      sent.push([now, item.id]);
    }
  };
  const me = game.me = new Me(game);
  Object.assign(me, { gameId: 1n, class: job, zone: 9044, alive: true, status: 0 });
  mod.command = new Command(mod);
  mod.command.add('auto', arg => quest.push(arg));
  const env = { module: {}, __dirname: root, Date: class extends Date { static now() { return now; } },
    require(name) {
      if (name !== 'fs') return name === 'path' ? path : require(path.resolve(root, name));
      return {
        readFileSync: file => files.get(file) || (file.endsWith('cooldowns.json') ? '{}' : fs.readFileSync(file, 'utf8')),
        writeFileSync(file, content) { if (files.fail) throw Error('write denied'); files.set(file, content); },
        renameSync(a, b) { files.set(b, files.get(a)); files.delete(a); }
      };
    }
  };
  vm.runInNewContext(fs.readFileSync(root + '/index.js', 'utf8'), env);
  const instance = new env.module.exports(mod);
  // Skip S_LOGIN / S_SPAWN_ME so Command does not create a live channel.
  emit('C_PLAYER_LOCATION', 5, { loc, dest: loc, type: 0, w: 0, lookDirection: 0, time: 0 });
  return { sent, stock, quest, game, files, me, emit, timers,
    chat: (message, channel = 18) => emit('C_CHAT', 1, { message, channel }),
    combat: (active = true) => emit('S_USER_STATUS', 3, { gameId: 1n, status: active ? 1 : 0, bySkill: true }),
    life: alive => emit('S_CREATURE_LIFE', 3, { gameId: 1n, loc, alive }),
    buff: (id, ms = 300000, refresh = false, target = 1n) => emit(refresh ? 'S_ABNORMALITY_REFRESH' : 'S_ABNORMALITY_BEGIN',
      refresh ? 2 : 4, { id, duration: BigInt(ms), source: 1n, target, stacks: 1 }),
    end: id => emit('S_ABNORMALITY_END', 1, { id, target: 1n }),
    cd: (item, cooldown) => emit('S_START_COOLTIME_ITEM', 1, { item, cooldown }),
    gauge: (templateId, hp) => emit('S_BOSS_GAGE_INFO', 3, { id: BigInt(templateId), huntingZoneId: 444,
      templateId, target: 1n, curHp: BigInt(hp), maxHp: 100n }),
    to(at) {
      let steps = 0;
      while (true) {
        const t = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!t || t[1].at > at) break;
        assert(++steps < 100, 'timer loop');
        now = t[1].at; timers.delete(t[0]); t[1].fn();
      }
      now = at;
    },
    close() {
      instance.destructor(); assert.equal(timers.size, 0); assert.deepEqual(errors, []);
      d.unhookModule('fixture');
    }
  };
}
let passed = 0;
function test(name, run, ...args) {
  const f = fixture(...args);
  run(f); f.close(); console.log('PASS', name); passed++;
}
for (const job of Object.keys(require('../class-buffs.json'))) {
  test(job, f => {
    const magic = ['priest','mystic','ninja','gunner','sorcerer','reaper'].includes(job);
    assert.equal(f.chat('<FONT>auto wine</FONT>'), false);
    f.to(2500); assert.deepEqual(f.sent, []);
    f.combat(); f.to(2501); assert.deepEqual(f.sent, [[2501, magic ? white : red]]);
  }, job);
}
test('real buff drives renewal and refresh', f => {
  f.chat('auto wine'); f.combat(); f.to(1001); f.cd(red,60); f.buff(70258);
  f.to(61002); f.cd(red,0); f.to(300000); assert.deepEqual(f.sent,[[1001,red]]);
  f.to(300001); assert.equal(f.sent.length,2); f.buff(70258,300000,true);
  f.to(599000); assert.equal(f.sent.length,2); f.to(599001); assert.equal(f.sent.length,3);
});
test('quest alias and public chat unaffected', f => {
  f.chat('auto'); f.chat('auto guild'); f.chat('auto wine extra');
  assert.notEqual(f.chat('auto wine',1),false);
  assert.deepEqual(f.quest,[undefined,'guild','wine']);
  f.combat(); f.to(1010); assert.deepEqual(f.sent,[]);
  f.chat('AUTO  WINE'); f.to(1011); assert.deepEqual(f.sent,[[1011,red]]);
  assert.equal(f.quest.length,3);
});
test('saved selection, reload and Beer restored', f => {
  f.chat('auto wine'); f.chat('buff reload');
  const g = fixture('priest','dungeon',f.files);
  g.combat(); g.to(1001); assert.deepEqual(g.sent,[[1001,white]]);
  g.chat('auto beer'); g.close();
  const h = fixture('lancer','dungeon',f.files);
  h.combat(); h.to(1500); assert.deepEqual(h.sent,[]);
  h.buff(200700,30000); h.to(1602); assert.deepEqual(h.sent,[[1501,100],[1601,beer]]);
  h.close();
});
test('write failure preserves previous preference', f => {
  f.files.fail = true; f.chat('auto wine'); f.files.fail = false;
  f.combat(); f.to(1050); assert.deepEqual(f.sent,[]);
});
test('wrong color is never used and bag updates wake scheduling', f => {
  f.stock.delete(red); f.chat('auto wine'); f.combat(); f.to(5000); assert.deepEqual(f.sent,[]);
  f.stock.add(red); f.game.inventory.emit('update'); f.to(5001); assert.deepEqual(f.sent,[[5001,red]]);
});
for (const area of ['field', 'battleField', 'citywar', 'none']) {
  test('no wine in '+area, f => {
    f.chat('auto wine'); f.combat(); f.buff(200700,30000); f.to(1500);
    assert.deepEqual(f.sent,[[1001,100]]);
  },'lancer',area);
}
test('Petrax keeps Brooch exception only, including after boss death', f => {
  f.me.zone = 9126; f.chat('auto wine'); f.buff(200700,30000); f.to(1500);
  assert.deepEqual(f.sent,[[1001,100]]);
  f.combat(); f.gauge(55,70); f.gauge(55,0); f.to(1800); assert.deepEqual(f.sent,[[1001,100]]);
});
test('Bahaar intermission blocks Wine until phase two', f => {
  f.chat('auto wine'); f.combat(); f.gauge(1000,55); f.gauge(1000,20); f.to(5000);
  assert.deepEqual(f.sent,[]); f.gauge(2000,99); f.to(5001); assert.deepEqual(f.sent,[[5001,red]]);
});
test('no Beer while Wine selected, brooch independent', f => {
  f.chat('auto wine'); f.combat(); f.buff(200700,30000); f.to(1101);
  f.buff(999001052,20000); f.buff(70258); f.cd(red,60); f.to(60000);
  assert.deepEqual(f.sent,[[1001,100],[1101,red]]);
});
test('reapply after death while combat continues', f => {
  f.chat('auto wine'); f.combat(); f.buff(70258); f.life(false); f.to(8000);
  assert.deepEqual(f.sent,[]); f.life(true); f.to(8001); assert.deepEqual(f.sent,[[8001,red]]);
});
test('death retains cooldown and requires combat on revival', f => {
  f.chat('auto wine'); f.combat(); f.cd(red,60); f.buff(70258); f.life(false);
  f.combat(false); f.life(true); f.to(3000); assert.deepEqual(f.sent,[]);
  f.combat(); f.to(60999); assert.deepEqual(f.sent,[]); f.to(61000); assert.deepEqual(f.sent,[[61000,red]]);
});
test('inactive timer cancelled, existing buff preserved through loading', f => {
  f.chat('auto wine'); f.combat(); f.buff(70259); f.game.emit('enter_loading_screen');
  f.game.emit('leave_loading_screen'); f.emit('C_PLAYER_LOCATION',5,{loc,dest:loc});
  f.combat(); f.to(299999); assert.deepEqual(f.sent,[]); f.combat(false); f.to(305000);
  assert.deepEqual(f.sent,[]); f.combat(); f.to(305001); assert.deepEqual(f.sent,[[305001,red]]);
});
test('shared cooldown, other player ignored, effect loss', f => {
  f.cd(beer,55); f.chat('auto wine'); f.combat(); f.buff(70258); f.end(70258);
  f.buff(70259,300000,false,7n); f.to(55999); assert.deepEqual(f.sent,[]);
  f.to(56000); assert.deepEqual(f.sent,[[56000,red]]);
});
test('mode switch does not overwrite active wine with beer', f => {
  f.chat('auto wine'); f.buff(70258,5000); f.combat(); f.chat('auto beer');
  f.buff(200700,30000); f.to(1001); f.buff(999001052,20000); f.to(5999); assert.deepEqual(f.sent,[[1001,100]]);
  f.end(70258); f.to(6002); assert.deepEqual(f.sent.map(x=>x[1]),[100,beer]);
});
test('unknown class and missing matching wine do nothing', f => {
  f.chat('auto wine'); f.combat(); f.to(9999); assert.deepEqual(f.sent,[]);
},'unknown');
test('master switch, bounded retries without confirmation', f => {
  f.chat('buff off'); f.chat('auto wine'); f.combat(); f.to(9000); assert.deepEqual(f.sent,[]);
  f.chat('buff on'); f.to(30000); assert.equal(f.sent.length,4); assert.equal(f.timers.size,0);
});
test('legacy Beer list cannot consume Wine', f => {
  const c = JSON.parse(fs.readFileSync(root+'/config.json','utf8'));
  c.beer.itemIds = [white,red,beer]; c.beer.enabled = true; c.consumable = 'beer';
  f.files.set(path.join(root,'config.json'),JSON.stringify(c)); f.chat('buff reload');
  f.combat(); f.buff(200700,30000); f.to(1101); assert.deepEqual(f.sent,[[1001,100],[1101,beer]]);
});
test('manual white wine on a physical class blocks red until the last second', f => {
  f.buff(70259,130000); f.chat('auto wine'); f.combat(); f.to(129999);
  assert.deepEqual(f.sent,[]); f.to(130000); assert.deepEqual(f.sent,[[130000,red]]);
});
test('initial Beer and disabled master persist, no Wine sent when exiting combat', f => {
  f.combat(); f.to(1100); assert.deepEqual(f.sent,[]);
  f.chat('auto wine'); f.combat(false); f.to(1200); assert.deepEqual(f.sent,[]);
  f.chat('buff off'); f.combat(); f.chat('auto wine'); f.to(1300); assert.deepEqual(f.sent,[]);
  const saved = JSON.parse(f.files.get(path.join(root,'config.json')));
  assert.equal(saved.enabled,false); assert.equal(saved.consumable,'wine'); assert.equal(saved.brooch.enabled,true);
});
test('swap to Beer with pending Wine retry', f => {
  f.chat('auto wine'); f.combat(); f.to(1001); f.chat('auto beer');
  f.to(5000); assert.deepEqual(f.sent,[[1001,red]]);
});
test('cannot learn a wine as beer', f => {
  f.chat('buff learn beer'); f.emit('C_USE_ITEM',3,{gameId:1n,dbid:7n,id:white,amount:1,loc,dest:loc,target:0n});
  f.to(2000); f.combat(); f.buff(200700,30000); f.to(2101);
  assert.deepEqual(f.sent,[[2001,100],[2101,beer]]);
});
test('contract pauses renewal and no early refill on shared cooldown reset', f => {
  f.chat('auto wine'); f.combat(); f.buff(70258); f.cd(red,60); f.to(3000); f.cd(red,0);
  f.to(299990); assert.deepEqual(f.sent,[]); f.game.contract.active = true;
  f.to(300050); assert.deepEqual(f.sent,[]); f.game.contract.active = false; f.game.contract.emit('end');
  f.to(300051); assert.deepEqual(f.sent,[[300051,red]]);
});
console.log(passed, 'passed');