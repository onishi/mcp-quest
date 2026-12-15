import * as eldia from "./initial/eldia.js";
import { lore } from "./initial/lore.js";
import * as riefenVariants from "./initial/riefen-variants.js";
import * as weideVariants from "./initial/weide-variants.js";
import glowingWell from "./scenarios/glowing_well.json" with { type: "json" };
import goblinVillage from "./scenarios/goblin_village.json" with { type: "json" };
import lastDrink from "./scenarios/last_drink.json" with { type: "json" };
import lyingMerchant from "./scenarios/lying_merchant.json" with { type: "json" };
import missingHerbalist from "./scenarios/missing_herbalist.json" with { type: "json" };
import silentBell from "./scenarios/silent_bell.json" with { type: "json" };
import gordTrail from "./scenarios/gord_trail.json" with { type: "json" };
import elenaForbidden from "./scenarios/elena_forbidden.json" with { type: "json" };
import ruinsDoor from "./scenarios/ruins_door.json" with { type: "json" };
import goblinAftermath from "./scenarios/goblin_aftermath.json" with { type: "json" };
import escortHerbs from "./scenarios/escort_herbs.json" with { type: "json" };
import escortPilgrim from "./scenarios/escort_pilgrim.json" with { type: "json" };
import escortWagon from "./scenarios/escort_wagon.json" with { type: "json" };
import weideJobCourier from "./scenarios/weide_job_courier.json" with { type: "json" };
import weideJobHorses from "./scenarios/weide_job_horses.json" with { type: "json" };
import weideJobPeddler from "./scenarios/weide_job_peddler.json" with { type: "json" };
import weideRoad from "./scenarios/weide_road.json" with { type: "json" };
import weideFerrySuccessor from "./scenarios/weide_ferry_successor.json" with { type: "json" };
import weideLedger from "./scenarios/weide_ledger.json" with { type: "json" };
import weideBridge from "./scenarios/weide_bridge.json" with { type: "json" };
import weideFlood from "./scenarios/weide_flood.json" with { type: "json" };
import type { WorldDef } from "./types.js";

export * from "./types.js";

const lyingMerchantShared = {
  ...lyingMerchant,
  version: 2,
  eligibility: { forbidsFacts: ["fact_kass_redeemed", "fact_kass_arrested", "fact_kass_exposed"] },
};

export const scenarioSources: unknown[] = [goblinVillage, missingHerbalist, lastDrink, glowingWell, lyingMerchantShared, silentBell, gordTrail, elenaForbidden, ruinsDoor, goblinAftermath, escortHerbs, escortPilgrim, escortWagon, weideRoad, weideLedger, weideBridge, weideFlood, weideJobPeddler, weideJobCourier, weideJobHorses, weideFerrySuccessor];

// 地域ごとの差分をまとめる（場所・NPC の id は地域をまたいで重複しない）。
const npcVariants = { ...riefenVariants.npcVariants, ...weideVariants.npcVariants };
const locationVariants = { ...riefenVariants.locationVariants, ...weideVariants.locationVariants };

export const eldiaWorld: WorldDef = {
  id: eldia.WORLD_ID,
  name: eldia.WORLD_NAME,
  intro: eldia.INTRO,
  startLocation: "loc_riefen",
  locations: eldia.locations.map((l) => (locationVariants[l.id] ? { ...l, variants: locationVariants[l.id] } : l)),
  npcs: eldia.npcs.map((n) => (npcVariants[n.id] ? { ...n, variants: npcVariants[n.id] } : n)),
  items: eldia.items,
  monsters: eldia.monsters,
  spells: eldia.spells,
  facts: eldia.facts,
  roles: eldia.roles,
  lore,
  classes: eldia.classes,
  races: eldia.races,
  scenarios: scenarioSources,
};
