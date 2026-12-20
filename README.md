# Auto Buff

Use your equipped brooch with class buffs. Select one drink in Toolbox chat. The last choice is saved in `config.json` across logins and characters. Existing configurations default to Beer and retain their enabled settings.

- `/8 auto beer` selects Lein's Dark Root Beer for class buff windows.
- `/8 auto wine` selects Wine for dungeon combat and turns Beer off. The color follows the current class. If that wine is missing, no other drink is used.
- `/8 buff wine status` shows the selected color, inventory availability, remaining effect and known drink cooldown.

**Red Wine** applies to Warrior, Lancer, Slayer, Berserker, Archer, Brawler and Valkyrie. **White Wine** applies to Sorcerer, Priest, Mystic, Reaper, Gunner and Ninja.

Wine starts when you enter combat in a dungeon. It does not require a class buff. The module uses the remaining duration of your actual wine effect, normally five minutes, and requests a refresh with one second left. The shorter item cooldown cannot cause an early refresh. An existing Beer effect or shared drink cooldown delays Wine. When switching to Beer, the module respects active Wine and the shared cooldown.

After death the module waits until you are alive, in dungeon combat and able to use the item. It pauses on boss defeat and during the Bahaar intermission. Wine always requires combat, even in Pit of Petrax. Brooch behavior is independent of your selection.

## Brooch and Beer

The module waits for your server-confirmed class buff and combat status. It uses the equipped brooch and available beer individually, 100 ms apart, as their cooldowns allow. Leaving combat or the defeat of the last tracked boss stops pending automatic uses even while the buff remains active. In **Pit of Petrax**, the class buff can trigger both items outside combat.

In **Bahaar's Sanctum**, automatic use pauses when Phase 1 reaches 20% HP and resumes when the Phase 2 boss engages. A cooldown reset during the transition cannot release a pending request.

Automatic brooch use requires at least **15 seconds remaining** on the class buff when the request is sent. This applies to all classes, retries and cooldowns that finish late. Beer can trigger during a shorter buff window.

| Class | Trigger |
|---|---|
| Warrior | Deadly Gamble |
| Lancer | Adrenaline Rush |
| Slayer | In Cold Blood |
| Berserker | Fiery Rage / Unleash; Fiery Rage does not require Unleash |
| Sorcerer | Mana Boost |
| Archer | Windsong |
| Priest | Edict of Judgment |
| Mystic | Thrall of Wrath |
| Reaper | Shadow Reaping |
| Gunner | Modular Weapon System |
| Brawler | Growing Fury |
| Ninja | Inner Harmony |
| Valkyrie | Ragnarok |

`class-buffs.json` includes the listed skills' ranks and variants from the skill list, plus the actual buff IDs from game data. Skill IDs and buff IDs are separate. Cooldown resets, passive effects and similarly named boss buffs are excluded. Only the player's own class profile applies.

Priest and Mystic buffs can also be received from other players. Their initial activation must follow a matching player skill request/confirmed action within 15 seconds, or identify the player as its source. Priest ignores a known different caster. The 15 seconds validates the cast association; the active automation window always comes from the real buff duration.

Growing Fury with native infinity metadata stays active until its buff removal; it does not create a polling loop. Items are confirmed once per continuous buff window. Concurrent buff components and refreshes do not repeatedly consume confirmed items.

The 15-second brooch rule uses the latest server-confirmed duration, including refreshes and early removal. A newly extended eligible window can release a waiting brooch; a delayed callback rechecks the current remaining time. An infinite class buff passes the duration check, while a finite window shorter than 15 seconds cannot trigger an automatic brooch. Manual brooch use is unaffected.

Berserker can use beer during each separate Fiery Rage window without waiting for Unleash. Beer and brooch follow their own server-reported cooldowns; the module does not assume a fixed 55-second or 3-minute recharge.

Server restrictions still apply. In particular, Unleash's game description restricts item use. A rejected item request is not treated as success, and the mod does not bypass that restriction. Missing confirmations use bounded retries, up to four attempts per item readiness period.

## Installation and commands

Place the `auto-buff` folder in Toolbox's `mods` directory and restart Toolbox. Keep only one copy. The shared default is ON; existing saved settings are preserved.

| Command | Action |
|---|---|
| `buff` / `buff status` | Show selected class, trigger buffs, equipped items and known cooldowns |
| `buff on` / `buff off` | Save enabled state |
| `buff beer on` / `buff beer off` | Select Beer or disable Beer. Turning Beer off does not select Wine. |
| `buff brooch on` / `buff brooch off` | Save brooch automation preference |
| `buff beer` / `buff brooch` | Toggle that item and save |
| `buff beer status` / `buff brooch status` | Show that item's preference and known cooldown |
| `buff reload` | Reload all of `config.json` and `class-buffs.json` |
| `buff learn beer` | Use the intended beer manually within 30 seconds to save its item ID |
| `buff learn brooch` | Use the equipped brooch manually to save its ID; normally equipment detection is enough |
| `buff log` | Start/stop a diagnostic recording in `logs/` |

Code changes require restarting Toolbox. Logging starts OFF.

Beer and brooch can be disabled independently. To stop both drinks while keeping brooch automation, select Beer and run `buff beer off`. Their preferences survive restarting the game and Toolbox. `buff off` pauses the whole module; item switches do not override it. Known cooldowns continue to be tracked while an item is disabled.

## Settings and cooldowns

Edit `config.json` for item IDs, enabled state and retry pacing. Edit each class's named entries in `class-buffs.json` for server-specific skill/buff IDs, then run `buff reload`. The legacy `adrenalineBuffIds` setting remains a Lancer-only extension; it never applies to other classes.

The brooch is detected from equipment slot 20. Its recharge follows both the item cooldown and Shadow Rest (`301807`), using whichever expires later. A short item lock never replaces the longer recharge. Cooldowns persist per server/character in `cooldowns.json` and remain separate from active buff tracking.

Automation pauses during loading, death, mounting or restricted contracts, and stops when the buff ends. Class changes clear the previous class's active buff tracking while retaining known item cooldowns. Packet identifiers are never stored as BigInt settings.

## Sharing and updates

Share source files and default configuration; exclude `cooldowns.json`, `logs/` and Toolbox's `module.config.json`. The included `.gitignore` covers them.

Automatic updates are enabled and downloaded from this repository's `main` branch when Toolbox starts its update check. Existing `config.json` and `class-buffs.json` files are preserved, including item preferences. Personal cooldowns and logs are never distributed.

Install the `auto-buff` folder from the latest release ZIP into Toolbox's `mods` directory. Keep only one copy and restart Toolbox. For source downloads, remove GitHub's branch suffix from the folder name so it is `auto-buff`.

The repository regenerates SHA-256 file hashes automatically after changes to `main`. Maintainers can also run `node scripts/build-manifest.cjs` locally. Toolbox's global and per-module update switches must remain enabled to receive updates.

### Optional boss guard

Use `/8 buff guard on`, `/8 buff guard off` or `/8 buff guard status`. Off by default. Enable before the first boss gauge. The saved rules apply to automatic Wine, Beer and brooch requests only. Manual casts are untouched. Disabling immediately returns to the normal combat, class and Bahaar checks.

The two initial rules use a conservative two-percentage-point margin. Bahaar phase one pauses at 22% ahead of the known 20% transition. Phase two pauses at 2% before death. These are adjustable HP thresholds, not time-to-kill estimates. A tracked early cooldown clear, boss despawn, death or an untargeted reset to full HP also pauses requests until fresh boss damage, a new encounter or a matching phase change. Actual boss death remains blocked for that pull. Petrax ignores these rules.

After the first save, edit `bossGuard.rules` in `config.json` and use `/8 buff reload` between fights. Example additional rule for the Dreadspire third-floor gauge, with an optional 4% cutoff:

```json
{ "zone": 9034, "huntingZoneId": 434, "templateId": 3000, "stopAtPercent": 4, "invulnerabilityBuffIds": [] }
```

Match all three numeric identifiers from the local zone and server boss gauge. Use one rule per identity. Set `stopAtPercent` to an integer from 0 to 99. Only add verified **boss** immunity effect IDs in `invulnerabilityBuffIds`. None are assumed by default. Effects observed after the matching gauge pause use through their reported duration or removal. A brief combat exit does not clear a live restriction. A fresh boss gauge or damage can reopen the window. Confirmed death followed by combat exit, zone loading and logout clear the encounter. It cannot anticipate an unseen boss, a mechanic with no configured signal or a transition before its first packet.

Battle Notify can recheck missing items and silence the brooch timer after a confirmed automatic activation. No standalone dependency is required.
