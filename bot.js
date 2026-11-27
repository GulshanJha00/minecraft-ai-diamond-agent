import "dotenv/config";
import mineflayer from "mineflayer";
import pathfinderPkg from "mineflayer-pathfinder";
import { GoogleGenAI } from "@google/genai";
import minecraftData from "minecraft-data";
import { Vec3 } from "vec3";

const { pathfinder, Movements, goals } = pathfinderPkg;
const { GoalNear } = goals;

const config = {
  host: process.env.MC_HOST || "127.0.0.1",
  port: Number(process.env.MC_PORT || 25565),
  username: process.env.MC_USERNAME || "DiamondBot",
  version: process.env.MC_VERSION || "1.18.1",
  auth: process.env.MC_AUTH || "offline",
  apiKey: process.env.GEMINI_API_KEY,
  model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
  maxSteps: Number(process.env.MAX_STEPS || 250),
  delay: Number(process.env.STEP_DELAY_MS || 1200),
  zoneRadius: 0, // 0 disables the old artificial test-zone boundary
  zoneX: process.env.MC_ZONE_CENTER_X?.trim() ? Number(process.env.MC_ZONE_CENTER_X) : -7,
  zoneZ: process.env.MC_ZONE_CENTER_Z?.trim() ? Number(process.env.MC_ZONE_CENTER_Z) : -10
};

if (!config.apiKey) {
  console.error("[ERROR] Add GEMINI_API_KEY to .env");
  process.exit(1);
}

const ai = new GoogleGenAI({ apiKey: config.apiKey });
const bot = mineflayer.createBot({
  host: config.host,
  port: config.port,
  username: config.username,
  version: config.version,
  auth: config.auth
});
bot.loadPlugin(pathfinder);

let mcData;
let zoneCenter = null;
let stopped = false;
let step = 0;

const SYSTEM_PROMPT = [
  "You are the target-selection brain for a Minecraft 1.18.1 diamond-mining bot.",
  "The program controls the exact crafting order and checks every recipe prerequisite.",
  "Your ONLY task is to choose the best block from the supplied candidate list.",
  "Choose the closest useful candidate for the current phase.",
  "Return JSON only: {\"candidateIndex\":0,\"reason\":\"Closest valid target.\"}",
  "candidateIndex must be an integer from the supplied list.",
  "Never invent blocks, items, or coordinates. Never suggest actions.",
  "If the list is empty, the program handles exploration itself."
].join("\n");

function log(message) {
  console.log(message);
}
function countItem(name) {
  return bot.inventory.items()
    .filter(item => item.name === name)
    .reduce((sum, item) => sum + item.count, 0);
}
function inventorySummary() {
  return bot.inventory.items().map(item => ({ name: item.name, count: item.count }));
}
function distanceFromCenter(position) {
  return zoneCenter ? Math.hypot(position.x - zoneCenter.x, position.z - zoneCenter.z) : 0;
}
function insideZone(position, margin = 0) {
  return !zoneCenter || config.zoneRadius <= 0 ||
    distanceFromCenter(position) <= config.zoneRadius - margin;
}
function key(position) {
  return Math.floor(position.x) + "," + Math.floor(position.y) + "," + Math.floor(position.z);
}

function getNearbyBlocks() {
  const names = [
    "oak_log", "stone", "cobblestone", "coal_ore", "deepslate_coal_ore",
    "iron_ore", "deepslate_iron_ore", "diamond_ore",
    "deepslate_diamond_ore", "crafting_table", "furnace"
  ];
  const results = [];

  for (const name of names) {
    const id = mcData.blocksByName[name]?.id;
    if (id === undefined) continue;

    const positions = bot.findBlocks({ matching: id, maxDistance: 24, count: 20 });
    for (const position of positions) {
      if (!insideZone(position, 0.5)) continue;
      const block = bot.blockAt(position);
      if (!block || block.name !== name) continue;
      results.push({
        name,
        position: { x: position.x, y: position.y, z: position.z },
        distance: Number(bot.entity.position.distanceTo(position).toFixed(1))
      });
    }
  }
  return results.sort((a, b) => a.distance - b.distance);
}

function getObservation() {
  return {
    position: {
      x: Math.floor(bot.entity.position.x),
      y: Math.floor(bot.entity.position.y),
      z: Math.floor(bot.entity.position.z)
    },
    zoneCenter,
    zoneRadius: config.zoneRadius,
    health: bot.health,
    food: bot.food,
    inventory: inventorySummary(),
    nearbyBlocks: getNearbyBlocks()
  };
}

async function chooseBlock(candidates, phase) {
  if (!candidates.length) return null;
  if (candidates.length === 1) return candidates[0];

  try {
    const prompt = SYSTEM_PROMPT + "\nPhase: " + phase +
      "\nCandidates:\n" + JSON.stringify(candidates);
    const response = await ai.models.generateContent({
      model: config.model,
      contents: prompt,
      config: { temperature: 0, responseMimeType: "application/json" }
    });
    const parsed = JSON.parse(response.text || "{}");
    const index = Number(parsed.candidateIndex);
    if (Number.isInteger(index) && candidates[index]) {
      log("[GEMINI] " + (parsed.reason || "Selected a valid target."));
      return candidates[index];
    }
  } catch (error) {
    log("[GEMINI FALLBACK] " + error.message);
  }
  return candidates[0];
}

// -------------------- ZONE + MOVEMENT --------------------

async function moveNear(position, range = 2) {
  if (!insideZone(position, 1)) throw new Error("Target is outside the configured zone.");

  await bot.pathfinder.goto(new GoalNear(
    Math.floor(position.x),
    Math.floor(position.y),
    Math.floor(position.z),
    range
  ));

  if (!insideZone(bot.entity.position)) {
    bot.pathfinder.setGoal(null);
    bot.clearControlStates();
    throw new Error("Bot reached the test-zone boundary; movement stopped.");
  }
}

async function exploreInsideZone() {
  const current = bot.entity.position;
  const remaining = config.zoneRadius > 0
    ? config.zoneRadius - distanceFromCenter(current) - 3
    : 8;

  if (config.zoneRadius > 0 && remaining < 2) {
    throw new Error("At the zone edge. No further exploration is allowed.");
  }

  const distance = Math.min(7, Math.max(2, remaining));
  const angle = Math.random() * Math.PI * 2;
  let x = current.x + Math.cos(angle) * distance;
  let z = current.z + Math.sin(angle) * distance;

  if (config.zoneRadius > 0) {
    const dx = x - zoneCenter.x;
    const dz = z - zoneCenter.z;
    const d = Math.hypot(dx, dz);
    const max = Math.max(1, config.zoneRadius - 3);
    if (d > max) {
      x = zoneCenter.x + dx / d * max;
      z = zoneCenter.z + dz / d * max;
    }
  }

  await moveNear(new Vec3(x, current.y, z), 2);
  return "Searched for resources inside the test zone.";
}

function enforceBoundary() {
  if (!zoneCenter || config.zoneRadius <= 0 || insideZone(bot.entity.position)) return;
  log("[BOUNDARY] Outside zone. Stopping bot movement.");
  bot.pathfinder.setGoal(null);
  bot.clearControlStates();
  stopped = true;
}
bot.on("physicsTick", enforceBoundary);

// -------------------- MINING --------------------

const PICKAXE_TIER = {
  wooden_pickaxe: 1,
  stone_pickaxe: 2,
  iron_pickaxe: 3,
  diamond_pickaxe: 4,
  netherite_pickaxe: 5
};
function bestPickaxeTier() {
  return bot.inventory.items().reduce(
    (best, item) => Math.max(best, PICKAXE_TIER[item.name] || 0), 0
  );
}

async function mineOne(blockNames, phase, requiredTier) {
  const candidates = getNearbyBlocks().filter(block =>
    blockNames.includes(block.name) && insideZone(block.position, 0.5)
  );

  if (!candidates.length) {
    await exploreInsideZone();
    return "No target nearby; explored within the zone.";
  }

  const target = await chooseBlock(candidates, phase);
  if (!target || !insideZone(target.position, 0.5)) {
    throw new Error("Gemini returned an invalid or out-of-zone target.");
  }
  if (bestPickaxeTier() < requiredTier) {
    throw new Error("Missing the required pickaxe for " + target.name + ".");
  }

  await moveNear(new Vec3(target.position.x, target.position.y, target.position.z), 2);
  const block = bot.blockAt(new Vec3(
    target.position.x, target.position.y, target.position.z
  ));
  if (!block || !blockNames.includes(block.name)) {
    throw new Error("Target block disappeared or changed.");
  }

  const tool = bot.inventory.items()
    .filter(item => (PICKAXE_TIER[item.name] || 0) >= requiredTier)
    .sort((a, b) => (PICKAXE_TIER[b.name] || 0) - (PICKAXE_TIER[a.name] || 0))[0];
  if (tool) await bot.equip(tool, "hand");

  await bot.dig(block, true);
  await bot.waitForTicks(8);
  return "Mined " + block.name + " at " + key(block.position) + ".";
}

// -------------------- CRAFTING + PLACING --------------------

async function craft(itemName, requireTable = false) {
  const item = mcData.itemsByName[itemName];
  if (!item) throw new Error("Unknown recipe: " + itemName);

  let table = null;
  let recipes = bot.recipesFor(item.id, null, 1, null);

  if (requireTable || recipes.length === 0) {
    table = await findOrPlaceUtilityBlock("crafting_table");
    recipes = bot.recipesFor(item.id, null, 1, table);
  }
  if (!recipes.length) throw new Error("Cannot craft " + itemName + "; ingredients are missing.");

  await bot.craft(recipes[0], 1, table);
  log("[CRAFT] " + itemName);
}

async function findOrPlaceUtilityBlock(name) {
  const id = mcData.blocksByName[name].id;
  let existing = bot.findBlock({ matching: id, maxDistance: 24 });

  if (existing && insideZone(existing.position, 0.5)) {
    await moveNear(existing.position, 2);
    return bot.blockAt(existing.position);
  }

  let item = bot.inventory.items().find(entry => entry.name === name);
  if (!item) {
    if (name === "crafting_table") await craft("crafting_table", false);
    else await craft("furnace", true);
    item = bot.inventory.items().find(entry => entry.name === name);
  }
  if (!item) throw new Error("No " + name + " item to place.");

  const supports = bot.findBlocks({
    matching: block => block.boundingBox === "block",
    maxDistance: 5,
    count: 60
  });

  for (const pos of supports) {
    if (!insideZone(pos, 1)) continue;
    const support = bot.blockAt(pos);
    const targetPos = pos.offset(0, 1, 0);
    const target = bot.blockAt(targetPos);
    if (!support || support.boundingBox !== "block") continue;
    if (!target || !["air", "cave_air", "void_air"].includes(target.name)) continue;
    if (bot.entity.position.distanceTo(targetPos) < 1.4) continue;

    try {
      await moveNear(support.position, 2);
      await bot.equip(item, "hand");
      await bot.placeBlock(support, new Vec3(0, 1, 0));
      await bot.waitForTicks(4);
      const placed = bot.blockAt(targetPos);
      if (placed && placed.name === name) {
        log("[PLACE] " + name);
        return placed;
      }
    } catch (error) {
      log("[PLACE RETRY] " + error.message);
    }
  }
  throw new Error("Could not place " + name + " safely inside the zone.");
}

// -------------------- SMELTING --------------------

async function smeltThreeIron() {
  if (countItem("raw_iron") < 3) {
    throw new Error("Need 3 raw iron; have " + countItem("raw_iron") + ".");
  }
  if (countItem("coal") + countItem("charcoal") < 1) {
    throw new Error("Need at least 1 coal or charcoal.");
  }

  const furnaceBlock = await findOrPlaceUtilityBlock("furnace");
  const furnace = await bot.openFurnace(furnaceBlock);

  try {
    if (furnace.inputItem() || furnace.fuelItem() || furnace.outputItem()) {
      throw new Error("Furnace is not empty; refusing to overwrite contents.");
    }

    const fuel = bot.inventory.items().find(item =>
      item.name === "coal" || item.name === "charcoal"
    );
    const raw = bot.inventory.items().find(item => item.name === "raw_iron");
    if (!fuel || !raw || raw.count < 3) throw new Error("Smelting ingredients missing.");

    await furnace.putFuel(fuel.type, null, 1);
    await furnace.putInput(raw.type, null, 3);
    log("[SMELT] Loaded exactly 3 raw iron and 1 coal/charcoal.");

    const start = Date.now();
    while (Date.now() - start < 90000) {
      const output = furnace.outputItem();
      if (output && output.count >= 3) break;
      await bot.waitForTicks(20);
    }

    const output = furnace.outputItem();
    if (!output || output.count < 3) {
      throw new Error("Timed out before all 3 iron ingots were ready.");
    }

    await furnace.takeOutput();

    // Furnace output and player inventory updates can arrive on separate ticks.
    // Wait for the server inventory to reflect all collected ingots.
    const collectStart = Date.now();
    while (countItem("iron_ingot") < 3 && Date.now() - collectStart < 10000) {
      await bot.waitForTicks(5);
    }
    if (countItem("iron_ingot") < 3) {
      throw new Error("Furnace output was taken, but inventory still has only " +
        countItem("iron_ingot") + " iron ingots.");
    }
    log("[SMELT] Collected 3 iron ingots.");
  } finally {
    furnace.close();
  }
}

// -------------------- FIXED STEP-BY-STEP PLAN --------------------

async function runProgressionStep() {
  const nearby = getNearbyBlocks();

  // 1. Collect 3 oak logs = 12 planks.
  if (bestPickaxeTier() < 1 && countItem("oak_log") + Math.floor(countItem("oak_planks") / 4) < 3) {
    if (countItem("oak_log") > 0) {
      await craft("oak_planks");
      return "Turned one oak log into 4 planks.";
    }
    return mineOne(["oak_log"], "Collect oak logs", 0);
  }
  if (bestPickaxeTier() < 1 && countItem("oak_log") > 0 && countItem("oak_planks") < 9) {
    await craft("oak_planks");
    return "Turned one oak log into 4 planks.";
  }

  // 2. Craft and place crafting table.
  const tableNearby = nearby.some(block => block.name === "crafting_table");
  if (!tableNearby && countItem("crafting_table") === 0) {
    if (countItem("oak_planks") < 4) throw new Error("Crafting table needs 4 oak planks.");
    await craft("crafting_table");
    return "Crafted crafting table.";
  }
  if (!tableNearby) {
    await findOrPlaceUtilityBlock("crafting_table");
    return "Placed crafting table.";
  }

  // 3. Craft four sticks. Wooden pickaxe uses 2; keep 2 for iron pickaxe.
  if (bestPickaxeTier() < 1 && countItem("stick") < 4) {
    if (countItem("oak_planks") < 2) throw new Error("Need 2 planks for sticks.");
    await craft("stick");
    return "Crafted 4 sticks.";
  }

  // 4. Wooden pickaxe.
  if (bestPickaxeTier() < 1) {
    if (countItem("oak_planks") < 3) throw new Error("Need 3 planks for wooden pickaxe.");
    await craft("wooden_pickaxe", true);
    return "Crafted wooden pickaxe.";
  }

  // 5. Mine 3 stone and craft stone pickaxe.
  if (bestPickaxeTier() < 2 && countItem("cobblestone") < 3) {
    return mineOne(["stone", "cobblestone"], "Mine 3 stone/cobblestone for stone pickaxe", 1);
  }
  if (bestPickaxeTier() < 2) {
    if (countItem("cobblestone") < 3) throw new Error("Stone pickaxe needs 3 cobblestone.");
    await craft("stone_pickaxe", true);
    return "Crafted stone pickaxe.";
  }

  // Once the iron pickaxe exists, never revisit coal, iron, furnace,
  // or smelting stages. Those resources are intentionally consumed.
  if (countItem("iron_pickaxe") === 0) {
    // 6. Collect 8 cobblestone for the furnace.
    const furnaceNearbyNow = nearby.some(block => block.name === "furnace");
    if (countItem("cobblestone") < 8 &&
        countItem("furnace") === 0 &&
        !furnaceNearbyNow) {
      return mineOne(["stone", "cobblestone"], "Collect cobblestone for furnace", 2);
    }

    // 7. Collect coal only before the furnace has been used.
    if (countItem("iron_ingot") < 3 &&
        countItem("coal") + countItem("charcoal") < 1 &&
        countItem("raw_iron") === 0) {
      return mineOne(["coal_ore", "deepslate_coal_ore"], "Collect coal for furnace", 2);
    }

    // 8. Collect raw iron only until we have enough for one smelting batch.
    if (countItem("iron_ingot") < 3 && countItem("raw_iron") < 3) {
      return mineOne(["iron_ore", "deepslate_iron_ore"], "Collect 3 raw iron", 2);
    }

    // 9. Craft and place the furnace.
    const furnaceNearby = nearby.some(block => block.name === "furnace");
    if (!furnaceNearby && countItem("furnace") === 0) {
      if (countItem("cobblestone") < 8) throw new Error("Furnace needs 8 cobblestone.");
      await craft("furnace", true);
      return "Crafted furnace.";
    }
    if (!furnaceNearby) {
      await findOrPlaceUtilityBlock("furnace");
      return "Placed furnace.";
    }

    // 10. Smelt only if we do not already have the ingots or pickaxe.
    if (countItem("iron_ingot") < 3 && countItem("iron_pickaxe") === 0) {
      await smeltThreeIron();
      return "Smelted 3 iron ingots.";
    }

    // 11. Craft replacement sticks for the iron pickaxe.
    if (countItem("iron_ingot") >= 3 && countItem("stick") < 2) {
      if (countItem("oak_planks") < 2) {
        throw new Error("Need 2 oak planks to craft sticks for iron pickaxe.");
      }
      await craft("stick", true);
      return "Crafted replacement sticks for iron pickaxe.";
    }

    // 12. Craft iron pickaxe.
    if (countItem("iron_pickaxe") === 0) {
      if (countItem("iron_ingot") < 3) throw new Error("Iron pickaxe needs 3 ingots.");
      if (countItem("stick") < 2) throw new Error("Iron pickaxe needs 2 sticks.");
      await craft("iron_pickaxe", true);
      return "Crafted iron pickaxe.";
    }
  }

  // 13. Mine diamond. This stage is reached immediately once the iron
  // pickaxe is crafted, without revisiting consumed smelting ingredients.
  if (countItem("diamond") < 1) {
    if (countItem("iron_pickaxe") === 0) {
      throw new Error("Cannot mine diamond without an iron pickaxe.");
    }
    return mineOne(["diamond_ore", "deepslate_diamond_ore"], "Find diamond", 3);
  }

  stopped = true;
  return "Diamond collected. Mission complete.";
}

// -------------------- START --------------------

bot.once("spawn", async () => {
  mcData = minecraftData(bot.version);

  zoneCenter = { x: config.zoneX, z: config.zoneZ };

  const movements = new Movements(bot, mcData);
  movements.canDig = true;
  movements.allowParkour = false;
  movements.allow1by1towers = false;
  movements.allowSprinting = false;
  movements.exclusionAreasStep = [
    block => insideZone(block.position) ? 0 : 100000
  ];
  bot.pathfinder.setMovements(movements);

  log("[ZONE] Center X=" + zoneCenter.x + " Z=" + zoneCenter.z +
    " | Radius=" + config.zoneRadius + " blocks");
  log("[START] Minecraft " + bot.version + " | " + bot.username +
    " | Gemini: " + config.model);
  log("[PLAN] Oak logs > table > sticks > wooden pickaxe > stone pickaxe > coal + iron > furnace > iron pickaxe > diamond");

  while (!stopped && step < config.maxSteps) {
    step++;
    try {
      if (bot.health <= 0) throw new Error("Bot died; stopping this run.");
      if (!insideZone(bot.entity.position)) throw new Error("Bot is outside the configured zone.");

      const observation = getObservation();
      log("\n[STEP " + step + "] pos=" + JSON.stringify(observation.position) +
        " inventory=" + JSON.stringify(observation.inventory));
      const result = await runProgressionStep();
      log("[RESULT] " + result);

      if (countItem("diamond") > 0) {
        log("[SUCCESS] Diamond collected in " + step + " steps.");
        stopped = true;
      }
    } catch (error) {
      log("[ACTION ERROR] " + error.message);
      if (
        error.message.toLowerCase().includes("zone") ||
        error.message.toLowerCase().includes("outside") ||
        error.message.toLowerCase().includes("died")
      ) stopped = true;
    }

    if (!stopped) await new Promise(resolve => setTimeout(resolve, config.delay));
  }

  if (step >= config.maxSteps && !stopped) log("[STOP] Maximum steps reached.");
});

bot.on("death", () => {
  log("[DEATH] Bot died. Stopping; it will not continue after respawning.");
  stopped = true;
  bot.pathfinder.setGoal(null);
  bot.clearControlStates();
});
bot.on("kicked", reason => log("[KICKED] " + JSON.stringify(reason)));
bot.on("error", error => log("[BOT ERROR] " + error.message));
bot.on("end", () => log("[DISCONNECTED] Connection closed."));

process.on("SIGINT", () => {
  log("[STOP] Shutdown requested.");
  stopped = true;
  bot.pathfinder.setGoal(null);
  bot.quit();
});
