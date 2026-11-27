import "dotenv/config";
import mineflayer from "mineflayer";
import pathfinderPkg from "mineflayer-pathfinder";
import { GoogleGenAI } from "@google/genai";
import { Vec3 } from "vec3";
import minecraftData from "minecraft-data";

const { pathfinder, Movements, goals } = pathfinderPkg;
const { GoalNear, GoalBlock } = goals;

// ==========================================
// CONFIGURATION
// ==========================================

const config = {
  host: process.env.MC_HOST || "127.0.0.1",
  port: Number(process.env.MC_PORT || 25565),
  username: process.env.MC_USERNAME || "DiamondBot",
  version: process.env.MC_VERSION || undefined,
  auth: process.env.MC_AUTH || "offline",

  geminiApiKey: process.env.GEMINI_API_KEY,
  model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",

  maxSteps: Number(process.env.MAX_STEPS || 250),
  stepDelayMs: Number(process.env.STEP_DELAY_MS || 1800),
  // Horizontal radius around the spawn point. Set MC_ZONE_RADIUS=0 to disable.
  zoneRadius: Number(process.env.MC_ZONE_RADIUS || 12)
};

if (!config.geminiApiKey) {
  console.error("Missing GEMINI_API_KEY in .env");
  process.exit(1);
}

const gemini = new GoogleGenAI({
  apiKey: config.geminiApiKey
});

// ==========================================
// MINECRAFT BOT
// ==========================================

const bot = mineflayer.createBot({
  host: config.host,
  port: config.port,
  username: config.username,
  ...(config.version ? { version: config.version } : {}),
  auth: config.auth
});

bot.loadPlugin(pathfinder);

let mcData;
let stopped = false;
let step = 0;
let lastAction = "Starting up";
let zoneCenter = null;

function isWithinZone(position, margin = 0) {
  if (!zoneCenter || config.zoneRadius <= 0) return true;
  const dx = position.x - zoneCenter.x;
  const dz = position.z - zoneCenter.z;
  return Math.hypot(dx, dz) <= Math.max(0, config.zoneRadius - margin);
}

// ==========================================
// AI SYSTEM PROMPT
// ==========================================

const systemPrompt = `
You are an autonomous Minecraft Java Edition player.

YOUR MISSION:
Find and collect at least one diamond.

You must make decisions independently.
You are not allowed to ask the human for help.

IMPORTANT STRATEGY:

1. Collect wood from trees. Use the exact log names shown in nearbyBlocks.
   Any tree log is acceptable: oak_log, birch_log, spruce_log, jungle_log,
   acacia_log, or dark_oak_log. Do not insist on oak if another log is visible.
2. Craft planks and a crafting table.
3. Craft sticks and a wooden pickaxe.
4. Mine stone.
5. Craft a stone pickaxe.
6. Find iron ore.
7. Smelt iron using a furnace and fuel.
8. Craft an iron pickaxe.
9. Find food and maintain health.
10. Explore caves or mine underground.
11. Look for diamonds around Y=-54 in modern Minecraft.
12. Mine diamond ore using an iron pickaxe or better.
13. Confirm that diamonds are in your inventory.

SAFETY:
- Never mine diamond ore using a stone pickaxe.
- Never intentionally walk into lava.
- Never mine a placed crafting_table or furnace; they are utility blocks.
- If a furnace already contains items, recover/collect its contents; never destroy the furnace.
- Avoid fighting mobs when health is low.
- Eat when hunger is low.
- Do not repeat failed actions indefinitely.
- Use available inventory information.
- Inspect nearbyBlocks before exploring. If any tree log is listed, mine the
  closest listed log using its exact block name instead of exploring.
- Never invent blocks or coordinates.

AVAILABLE ACTIONS:

1. observe
   Args: {}

2. mine
   Args: { "block": "oak_log" }

3. explore
   Args: { "distance": 12 }

4. tunnel
   Args: { "blocks": 2 }

5. descend
   Args: {}

6. craft
   Args: { "item": "iron_pickaxe" }

7. smelt
   Args: { "item": "raw_iron", "count": 3 }

8. equip
   Args: { "item": "iron_pickaxe" }

9. eat
   Args: {}

10. attack
    Args: {}

11. stop
    Args: {}

Choose exactly ONE action per turn.

Do not choose "stop" merely because you are temporarily stuck. The main program stops automatically after a diamond is collected. Keep working toward the mission, recover from failed actions, and never claim an item exists unless it appears in inventory.

Return ONLY valid JSON:

{
  "action": "mine",
  "args": {
    "block": "oak_log"
  },
  "reason": "I need wood to craft tools."
}


MANDATORY CRAFTING PROGRESSION:

Never mine stone without a wooden pickaxe or better.

Follow this sequence:

PHASE 1 - WOOD:
- Use the plank type matching your logs (for example spruce_log -> spruce_planks). Never request oak_planks unless you actually have oak logs/planks.
- Craft 4 matching planks, then craft a crafting_table. The program will immediately place the table in the world.
- Then craft 2 planks into 4 sticks (item name is "stick", singular).
- As soon as inventory has at least 3 matching planks and 2 sticks, craft wooden_pickaxe. Do not keep gathering or crafting extra planks once these ingredients are available.
- The crafting table must be a placed block before crafting wooden_pickaxe. The program will ensure this automatically.
- If crafting fails, inspect the error and inventory, then choose a different corrective action. Do not repeat the same action.

PHASE 2 - STONE:
- Only after obtaining a wooden_pickaxe, mine stone.
- Collect at least 8 cobblestone.
- Craft a stone_pickaxe.

PHASE 3 - IRON:
- Find iron ore.
- Mine it using a stone_pickaxe or better.
- Before smelting, check inventory and nearbyBlocks for coal_ore or deepslate_coal_ore.
- If raw iron is in inventory, coal is not in inventory, and coal ore is nearby, mine coal ore with the stone_pickaxe. Collect at least 1 coal when practical.
- If no coal ore is nearby, use available planks/logs as backup fuel instead of getting stuck.
- Craft a furnace using 8 cobblestone if one is not already available.
- Smelt at least 3 raw iron into iron ingots.
- Craft an iron pickaxe using 3 iron ingots and 2 sticks.

NEVER:
- Mine stone using bare hands.
- Try crafting a pickaxe without a crafting table.
- Skip a prerequisite.
- Repeat the same failed action indefinitely.

Before choosing an action, inspect the inventory
and determine which prerequisite is missing.

`;

// ==========================================
// OBSERVATION
// ==========================================

function posJson(pos) {
  return {
    x: Math.floor(pos.x),
    y: Math.floor(pos.y),
    z: Math.floor(pos.z)
  };
}

function getInventory() {
  return bot.inventory.items().map(item => ({
    name: item.name,
    count: item.count
  }));
}

function getObservation() {
  const position = bot.entity.position;

  const wantedBlocks = [
    "diamond_ore",
    "deepslate_diamond_ore",
    "oak_log",
    "birch_log",
    "spruce_log",
    "jungle_log",
    "acacia_log",
    "dark_oak_log",
    "stone",
    "cobblestone",
    "coal_ore",
    "deepslate_coal_ore",
    "iron_ore",
    "deepslate_iron_ore",
    "raw_iron",
    "crafting_table",
    "furnace",
    "water",
    "lava",
    "torch"
  ];

  const nearbyBlocks = [];

  for (const name of wantedBlocks) {
    const id = mcData.blocksByName[name]?.id;

    if (!id) continue;

    const found = bot.findBlocks({
      matching: id,
      maxDistance: 16,
      count: 5
    });

    for (const blockPos of found) {
      if (!isWithinZone(blockPos)) continue;
      const block = bot.blockAt(blockPos);

      if (!block) continue;

      nearbyBlocks.push({
        name: block.name,
        position: posJson(block.position),
        distance: Number(
          position.distanceTo(block.position).toFixed(1)
        )
      });
    }
  }

  const nearbyEntities = Object.values(bot.entities)
    .filter(e => e !== bot.entity && e.position && e.name)
    .map(e => ({
      name: e.name,
      position: posJson(e.position),
      distance: Number(
        position.distanceTo(e.position).toFixed(1)
      )
    }))
    .filter(e => e.distance < 12)
    .slice(0, 12);

  return {
    mission: "Find and collect at least one diamond",
    step,
    position: posJson(position),
    health: bot.health,
    food: bot.food,
    inventory: getInventory(),
    heldItem: bot.heldItem?.name || null,
    nearbyBlocks: nearbyBlocks.slice(0, 45),
    nearbyEntities,
    lastAction
  };
}

// ==========================================
// PATHFINDING
// ==========================================

async function goNear(position, range = 2) {
  const goal = new GoalNear(
    position.x,
    position.y,
    position.z,
    range
  );

  const movement = waitForGoal(30000);

  bot.pathfinder.setGoal(goal);

  await movement;
}

function waitForGoal(timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Pathfinding timed out"));
    }, timeoutMs);

    const onGoal = () => {
      cleanup();
      resolve();
    };

    const onStop = () => {
      cleanup();
      reject(new Error("Pathfinding stopped before reaching goal"));
    };

    function cleanup() {
      clearTimeout(timer);
      bot.removeListener("goal_reached", onGoal);
      bot.removeListener("path_stop", onStop);
    }

    bot.once("goal_reached", onGoal);
    bot.once("path_stop", onStop);
  });
}

// ==========================================
// TOOL SELECTION
// ==========================================

async function equipBestTool(block) {
  const items = bot.inventory.items();

  const preferred = block.name.includes("log")
    ? [
        "netherite_axe",
        "diamond_axe",
        "iron_axe",
        "stone_axe",
        "wooden_axe"
      ]
    : block.name.includes("dirt")
      ? [
          "netherite_shovel",
          "diamond_shovel",
          "iron_shovel",
          "stone_shovel",
          "wooden_shovel"
        ]
      : [
          "netherite_pickaxe",
          "diamond_pickaxe",
          "iron_pickaxe",
          "stone_pickaxe",
          "wooden_pickaxe"
        ];

  for (const name of preferred) {
    const tool = items.find(item => item.name === name);

    if (tool) {
      await bot.equip(tool, "hand");
      return tool.name;
    }
  }

  return null;
}

// ==========================================
// MINING
// ==========================================

async function mineBlock(name) {
  const logNames = [
    "oak_log",
    "birch_log",
    "spruce_log",
    "jungle_log",
    "acacia_log",
    "dark_oak_log"
  ];

  let targetName = name;
  let target = null;

  const id = mcData.blocksByName[name]?.id;

  if (id !== undefined) {
    target = bot.findBlock({
      matching: block => block.type === id && isWithinZone(block.position),
      maxDistance: 32
    });
  }

  // If the requested log type is not nearby, automatically choose
  // the closest available log from any supported tree type.
  if (!target && logNames.includes(name)) {
    target = bot.findBlock({
      matching: block => logNames.includes(block.name) && isWithinZone(block.position),
      maxDistance: 32
    });

    if (target) targetName = target.name;
  }

  if (name === "furnace" || name === "crafting_table") {
    throw new Error(`Refusing to mine utility block: ${name}`);
  }

  if (!target) {
    throw new Error(`No ${name} (or alternate tree log) found within 32 blocks`);
  }

  await goNear(target.position, 2);

  const current = bot.blockAt(target.position);

  if (!current || current.name !== targetName) {
    throw new Error("Target block is no longer available");
  }

  if (name.includes("diamond_ore")) {
    const validPickaxe = bot.inventory.items().some(item =>
      [
        "iron_pickaxe",
        "diamond_pickaxe",
        "netherite_pickaxe"
      ].includes(item.name)
    );

    if (!validPickaxe) {
      throw new Error("An iron pickaxe or better is required");
    }
  }

  await equipBestTool(current);
  // Prevent mining stone without a pickaxe.
const pickaxeTiers = {
  wooden_pickaxe: 1,
  stone_pickaxe: 2,
  iron_pickaxe: 3,
  diamond_pickaxe: 4,
  netherite_pickaxe: 5
};

const requiredTier = {
  stone: 1,
  deepslate: 1,
  coal_ore: 1,
  deepslate_coal_ore: 1,
  iron_ore: 2,
  deepslate_iron_ore: 2,
  diamond_ore: 3,
  deepslate_diamond_ore: 3
};

if (requiredTier[name]) {
  const bestPickaxe = bot.inventory.items()
    .filter(item => pickaxeTiers[item.name])
    .sort((a, b) =>
      pickaxeTiers[b.name] - pickaxeTiers[a.name]
    )[0];

  if (
    !bestPickaxe ||
    pickaxeTiers[bestPickaxe.name] < requiredTier[name]
  ) {
    throw new Error(
      `Insufficient pickaxe tier for ${name}`
    );
  }

  await bot.equip(bestPickaxe, "hand");
}
  await bot.dig(current, true);
  await bot.waitForTicks(8);

  return `Mined ${name}`;
}


// ==========================================
// SAFE BLOCK PLACEMENT
// ==========================================

async function findNearbyPlacementSurface() {
  // Place on the SIDE of a solid block, not on top of the block
  // the bot may currently be standing on. This avoids trying to
  // place a table inside the bot's own hitbox.
  const faceOptions = [
    { face: new Vec3(1, 0, 0), targetOffset: new Vec3(1, 0, 0) },
    { face: new Vec3(-1, 0, 0), targetOffset: new Vec3(-1, 0, 0) },
    { face: new Vec3(0, 0, 1), targetOffset: new Vec3(0, 0, 1) },
    { face: new Vec3(0, 0, -1), targetOffset: new Vec3(0, 0, -1) },
    { face: new Vec3(0, 1, 0), targetOffset: new Vec3(0, 1, 0) }
  ];

  const positions = bot.findBlocks({
    matching: block => block.boundingBox === "block",
    maxDistance: 16,
    count: 200
  });

  const candidates = positions
    .map(pos => bot.blockAt(pos))
    .filter(block =>
      block &&
      block.boundingBox === "block" &&
      // Avoid placing tables on ceilings or high ledges.
      // Keep the support block close to the bot's current height.
      Math.abs(block.position.y - Math.floor(bot.entity.position.y)) <= 2
    )
    .sort((a, b) =>
      bot.entity.position.distanceTo(a.position) -
      bot.entity.position.distanceTo(b.position)
    );

  for (const candidate of candidates) {
    for (const option of faceOptions) {
      const targetPos = candidate.position.plus(option.targetOffset);
      const targetBlock = bot.blockAt(targetPos);

      if (!targetBlock || !["air", "cave_air", "void_air"].includes(targetBlock.name)) {
        continue;
      }

      // Do not place into the player's current occupied space.
      const playerPos = bot.entity.position;
      const dx = Math.abs((targetPos.x + 0.5) - playerPos.x);
      const dy = Math.abs((targetPos.y + 0.5) - playerPos.y);
      const dz = Math.abs((targetPos.z + 0.5) - playerPos.z);
      if (dx < 0.8 && dy < 1.8 && dz < 0.8) continue;

      try {
        // Stand close enough to interact with the reference block,
        // but do not stand in the target placement block.
        if (bot.entity.position.distanceTo(candidate.position) > 4.2) {
          await goNear(candidate.position, 3);
        }

        const freshReference = bot.blockAt(candidate.position);
        const freshTarget = bot.blockAt(targetPos);

        if (
          !freshReference ||
          freshReference.boundingBox !== "block" ||
          !freshTarget ||
          !["air", "cave_air", "void_air"].includes(freshTarget.name)
        ) {
          continue;
        }

        const freshPlayerPos = bot.entity.position;
        const fx = Math.abs((targetPos.x + 0.5) - freshPlayerPos.x);
        const fy = Math.abs((targetPos.y + 0.5) - freshPlayerPos.y);
        const fz = Math.abs((targetPos.z + 0.5) - freshPlayerPos.z);
        if (fx < 0.8 && fy < 1.8 && fz < 0.8) continue;

        return { reference: freshReference, face: option.face };
      } catch {
        // Try another candidate/face if this one cannot be reached.
      }
    }
  }

  throw new Error("No reachable, unoccupied placement position found.");
}

// ==========================================
// FURNACE MANAGEMENT
// ==========================================

async function ensureFurnace() {
  const furnaceId = mcData.blocksByName.furnace.id;

  // Check if a furnace already exists nearby.
  let furnace = bot.findBlock({
    matching: furnaceId,
    maxDistance: 6
  });

  if (furnace) return furnace;

  // Check inventory for a furnace.
  let furnaceItem = bot.inventory.items().find(
    item => item.name === "furnace"
  );

  // Automatically craft one if missing.
  if (!furnaceItem) {
    await craftItem("furnace");

    furnaceItem = bot.inventory.items().find(
      item => item.name === "furnace"
    );
  }

  if (!furnaceItem) {
    throw new Error(
      "Cannot obtain furnace. Need 8 cobblestone and a crafting table."
    );
  }

  const placement = await findNearbyPlacementSurface();
  await bot.equip(furnaceItem, "hand");
  await bot.placeBlock(placement.reference, placement.face);
  await bot.waitForTicks(3);

  furnace = bot.findBlock({
    matching: furnaceId,
    maxDistance: 6
  });

  if (furnace) {
    return furnace;
  }

  throw new Error("Furnace placement did not produce a furnace block.");
}


// ==========================================
// SMELTING
// ==========================================

async function smeltItem(itemName = "raw_iron", count = 1) {
  const smeltingRecipes = {
    raw_iron: "iron_ingot"
  };

  const outputName = smeltingRecipes[itemName];

  if (!outputName) {
    throw new Error(`Unsupported smelting item: ${itemName}`);
  }

  count = Math.max(1, Math.min(8, Math.floor(Number(count) || 1)));

  const inputItem = mcData.itemsByName[itemName];

  if (!inputItem) {
    throw new Error(`Unknown input item: ${itemName}`);
  }

  const availableInput = bot.inventory.items()
    .filter(item => item.name === itemName)
    .reduce((sum, item) => sum + item.count, 0);

  if (availableInput < count) {
    throw new Error(
      `Need ${count} ${itemName}, but only have ${availableInput}.`
    );
  }

  // Obtain or automatically place a furnace.
  const furnaceBlock = await ensureFurnace();

  const furnace = await bot.openFurnace(furnaceBlock);

  try {
    // Mineflayer exposes these as methods, not properties.
    // Log the real slot contents so empty/non-empty states are unambiguous.
    const describeSlot = item => item
      ? { name: item.name, count: item.count }
      : null;

    let existingInput = furnace.inputItem();
    let existingFuel = furnace.fuelItem();
    let existingOutput = furnace.outputItem();

    console.log("[FURNACE DEBUG]", {
      input: describeSlot(existingInput),
      fuel: describeSlot(existingFuel),
      output: describeSlot(existingOutput),
      fuelProgress: furnace.fuel,
      smeltProgress: furnace.progress
    });

    // Safely return existing contents to the bot's inventory before starting
    // a fresh batch. This avoids overwriting or destroying furnace contents.
    if (existingOutput) {
      await furnace.takeOutput();
      await bot.waitForTicks(2);
    }

    if (existingInput) {
      await furnace.takeInput();
      await bot.waitForTicks(2);
    }

    if (existingFuel) {
      await furnace.takeFuel();
      await bot.waitForTicks(2);
    }

    existingInput = furnace.inputItem();
    existingFuel = furnace.fuelItem();
    existingOutput = furnace.outputItem();

    console.log("[FURNACE AFTER RECOVERY]", {
      input: describeSlot(existingInput),
      fuel: describeSlot(existingFuel),
      output: describeSlot(existingOutput)
    });

    if (existingInput || existingFuel || existingOutput) {
      throw new Error("Could not clear furnace slots safely; refusing to overwrite them.");
    }

    // Fuel efficiency: number of items one fuel can smelt.
    const fuelOptions = [
      { name: "coal", efficiency: 8 },
      { name: "charcoal", efficiency: 8 },
      { name: "oak_planks", efficiency: 1.5 },
      { name: "birch_planks", efficiency: 1.5 },
      { name: "spruce_planks", efficiency: 1.5 },
      { name: "jungle_planks", efficiency: 1.5 },
      { name: "acacia_planks", efficiency: 1.5 },
      { name: "dark_oak_planks", efficiency: 1.5 },
      { name: "oak_log", efficiency: 1.5 },
      { name: "birch_log", efficiency: 1.5 },
      { name: "spruce_log", efficiency: 1.5 },
      { name: "stick", efficiency: 0.5 }
    ];

    let selectedFuel = null;

    for (const option of fuelOptions) {
      const item = bot.inventory.items().find(
        i => i.name === option.name
      );

      if (!item) continue;

      const requiredCount = Math.ceil(count / option.efficiency);

      if (item.count >= requiredCount) {
        selectedFuel = {
          item,
          count: requiredCount
        };

        break;
      }
    }

    if (!selectedFuel) {
      throw new Error(
        "Not enough fuel. Need coal, charcoal, planks, logs, or sticks."
      );
    }

    // Add fuel and raw iron.
    // Mineflayer signature: (itemType, metadata, count).
    // Passing count as metadata makes it search for the wrong item variant.
    await furnace.putFuel(
      selectedFuel.item.type,
      null,
      selectedFuel.count
    );

    await furnace.putInput(
      inputItem.id,
      null,
      count
    );

    // Wait for the requested output.
    const maxWaitTicks = count * 240;
    let waitedTicks = 0;

    while (waitedTicks < maxWaitTicks) {
      await bot.waitForTicks(20);
      waitedTicks += 20;

      const output = furnace.outputItem();
      if (output && output.name === outputName && output.count >= count) {
        break;
      }
    }

    const finishedOutput = furnace.outputItem();
    console.log("[FURNACE OUTPUT]", describeSlot(finishedOutput));

    if (
      !finishedOutput ||
      finishedOutput.name !== outputName ||
      finishedOutput.count < count
    ) {
      throw new Error("Smelting timed out. Check furnace contents.");
    }

    // Collect the finished iron ingots.
    await furnace.takeOutput();

    await bot.waitForTicks(3);

    return `Successfully smelted ${count} ${itemName} into ${outputName}.`;

  } finally {
    furnace.close();
  }
}


// ==========================================
// CRAFTING
// ==========================================


async function ensureCraftingTable() {
  const tableId = mcData.blocksByName.crafting_table.id;

  // A table may already be placed but outside interaction range.
  let table = bot.findBlock({
    matching: tableId,
    maxDistance: 16
  });

  if (table) {
    if (bot.entity.position.distanceTo(table.position) > 4.2) {
      await goNear(table.position, 2);
    }

    table = bot.blockAt(table.position);
    if (
      table &&
      table.name === "crafting_table" &&
      bot.entity.position.distanceTo(table.position) <= 4.5
    ) {
      return table;
    }

    throw new Error("Crafting table exists but is not reachable. Move closer before crafting.");
  }

  const tableItem = bot.inventory.items().find(
    item => item.name === "crafting_table"
  );

  if (!tableItem) {
    throw new Error("Crafting table not available in inventory");
  }

  const placement = await findNearbyPlacementSurface();

  await bot.equip(tableItem, "hand");
  await bot.placeBlock(placement.reference, placement.face);
  await bot.waitForTicks(5);

  table = bot.findBlock({
    matching: tableId,
    maxDistance: 8
  });

  if (!table) {
    throw new Error("Crafting table placement failed: no table block appeared.");
  }

  if (bot.entity.position.distanceTo(table.position) > 4.2) {
    await goNear(table.position, 2);
  }

  table = bot.blockAt(table.position);
  if (
    !table ||
    table.name !== "crafting_table" ||
    bot.entity.position.distanceTo(table.position) > 4.5
  ) {
    throw new Error("Crafting table was placed but is still out of interaction range.");
  }

  return table;
}


async function craftItem(itemName) {
  const item = mcData.itemsByName[itemName];

  if (!item) {
    throw new Error(`Unknown item: ${itemName}`);
  }

  // First try inventory crafting (2x2 grid).
  let recipes = bot.recipesFor(item.id, null, 1, null);
  let table = null;

  // If unavailable, try using a crafting table.
  if (!recipes.length) {
    table = await ensureCraftingTable();

    // Mineflayer must be close enough to open/use the crafting table.
    if (bot.entity.position.distanceTo(table.position) > 4.2) {
      await goNear(table.position, 2);
    }

    table = bot.blockAt(table.position);
    if (!table || table.name !== "crafting_table") {
      throw new Error("Crafting table disappeared before crafting.");
    }

    if (bot.entity.position.distanceTo(table.position) > 4.5) {
      throw new Error("Crafting table is still out of reach.");
    }

    recipes = bot.recipesFor(item.id, null, 1, table);
  }

  if (!recipes.length) {
    throw new Error(
      `Cannot craft ${itemName}. Missing ingredients or crafting table.`
    );
  }

  await bot.craft(recipes[0], 1, table);

  // A crafting table is useful only when placed in the world.
  // Place it immediately instead of leaving it unused in inventory.
  if (itemName === "crafting_table") {
    const placedTable = await ensureCraftingTable();
    return "Successfully crafted and placed crafting_table";
  }

  return `Successfully crafted ${itemName}`;
}


// ==========================================
// EQUIPPING
// ==========================================

async function equipItem(itemName) {
  const item = bot.inventory.items().find(
    i => i.name.includes(itemName)
  );

  if (!item) {
    throw new Error(`No ${itemName} available`);
  }

  await bot.equip(item, "hand");

  return `Equipped ${item.name}`;
}

// ==========================================
// EXPLORATION
// ==========================================

async function explore(distance = 12) {
  distance = Math.min(18, Math.max(4, distance));
  const p = bot.entity.position;

  if (zoneCenter && config.zoneRadius > 0) {
    const dx = p.x - zoneCenter.x;
    const dz = p.z - zoneCenter.z;
    const remaining = config.zoneRadius - Math.hypot(dx, dz) - 2;
    if (remaining < 2) throw new Error("At the edge of the test zone; refusing to explore outside it.");
    distance = Math.min(distance, remaining);
  }

  const angle = Math.random() * Math.PI * 2;
  let x = Math.floor(p.x + Math.cos(angle) * distance);
  let z = Math.floor(p.z + Math.sin(angle) * distance);

  if (zoneCenter && config.zoneRadius > 0) {
    const dx = x - zoneCenter.x;
    const dz = z - zoneCenter.z;
    const d = Math.hypot(dx, dz);
    const maxDistance = Math.max(1, config.zoneRadius - 2);
    if (d > maxDistance) {
      const scale = maxDistance / d;
      x = Math.floor(zoneCenter.x + dx * scale);
      z = Math.floor(zoneCenter.z + dz * scale);
    }
  }

  if (!isWithinZone({ x, z }, 1)) throw new Error("Exploration destination is outside the test zone.");
  bot.pathfinder.setGoal(new GoalNear(x, Math.floor(p.y), z, 2));
  await waitForGoal(30000);
  return `Explored within test zone toward ${x}, ${Math.floor(p.y)}, ${z}`;
}

// ==========================================
// TUNNELLING
// ==========================================

function isHazard(block) {
  return !block ||
    ["lava", "water", "fire", "cactus"].includes(block.name);
}

async function tunnel(blocks = 2) {
  const count = Math.min(4, Math.max(1, Number(blocks) || 1));

  const yaw = bot.entity.yaw;

  const dx = Math.round(-Math.sin(yaw));
  const dz = Math.round(Math.cos(yaw));

  let dug = 0;

  for (let i = 0; i < count; i++) {
    const p = bot.entity.position.floored();

    const x = p.x + dx;
    const z = p.z + dz;

    const feet = bot.blockAt({ x, y: p.y, z });
    const head = bot.blockAt({ x, y: p.y + 1, z });
    const floor = bot.blockAt({ x, y: p.y - 1, z });

    if (
      isHazard(feet) ||
      isHazard(head) ||
      isHazard(floor)
    ) {
      break;
    }

    for (const block of [head, feet]) {
      if (
        block &&
        block.name !== "air" &&
        block.diggable
      ) {
        await equipBestTool(block);
        await bot.dig(block, true);
      }
    }

    await bot.pathfinder.goto(
      new GoalBlock(x, p.y, z)
    );

    dug++;
  }

  if (!dug) {
    throw new Error("Tunnel blocked or unsafe");
  }

  return `Dug ${dug} tunnel blocks`;
}

// ==========================================
// SAFE DESCENDING
// ==========================================

async function descend() {
  const yaw = bot.entity.yaw;

  const dx = Math.round(-Math.sin(yaw));
  const dz = Math.round(Math.cos(yaw));

  const p = bot.entity.position.floored();

  const x = p.x + dx;
  const z = p.z + dz;

  const lower = bot.blockAt({ x, y: p.y - 1, z });
  const upper = bot.blockAt({ x, y: p.y, z });
  const head = bot.blockAt({ x, y: p.y + 1, z });
  const landing = bot.blockAt({ x, y: p.y - 2, z });

  if ([lower, upper, head, landing].some(isHazard)) {
    throw new Error("Unsafe descent");
  }

  if (!landing || landing.boundingBox !== "block") {
    throw new Error("No solid landing floor");
  }

  for (const block of [head, upper, lower]) {
    if (
      block &&
      block.name !== "air" &&
      block.diggable
    ) {
      await bot.dig(block, true);
    }
  }

  await bot.pathfinder.goto(
    new GoalNear(x, p.y - 1, z, 1)
  );

  return "Descended one staircase step";
}

// ==========================================
// EATING
// ==========================================

async function eatFood() {
  const foods = [
    "bread",
    "cooked_beef",
    "cooked_porkchop",
    "cooked_chicken",
    "cooked_mutton",
    "baked_potato",
    "cooked_cod",
    "cooked_salmon",
    "apple",
    "golden_apple",
    "carrot",
    "potato",
    "beetroot"
  ];

  const food = bot.inventory.items().find(
    item => foods.includes(item.name)
  );

  if (!food) {
    throw new Error("No food available");
  }

  await bot.equip(food, "hand");
  await bot.consume();

  return `Ate ${food.name}`;
}

// ==========================================
// COMBAT
// ==========================================

async function attackNearest() {
  const hostileNames = new Set([
    "zombie",
    "skeleton",
    "creeper",
    "spider",
    "cave_spider",
    "witch",
    "enderman",
    "husk",
    "drowned",
    "pillager",
    "silverfish"
  ]);

  const target = Object.values(bot.entities)
    .filter(e =>
      e !== bot.entity &&
      e.position &&
      hostileNames.has(e.name)
    )
    .sort((a, b) =>
      bot.entity.position.distanceTo(a.position) -
      bot.entity.position.distanceTo(b.position)
    )[0];

  if (!target) {
    throw new Error("No hostile mob nearby");
  }

  if (bot.entity.position.distanceTo(target.position) > 4.5) {
    await goNear(target.position, 2);
  }

  const sword = bot.inventory.items().find(
    item => item.name.includes("sword")
  );

  if (sword) {
    await bot.equip(sword, "hand");
  }

  await bot.attack(target);

  return `Attacked ${target.name}`;
}

// ==========================================
// ACTION EXECUTOR
// ==========================================

async function execute(action, args = {}) {
  switch (action) {
    case "observe":
      return "Observation refreshed";

    case "mine":
      return await mineBlock(String(args.block || ""));

    case "explore":
      return await explore(Number(args.distance || 12));

    case "tunnel":
      return await tunnel(Number(args.blocks || 2));

    case "descend":
      return await descend();

    case "craft":
      return await craftItem(String(args.item || ""));

    case "smelt":
      return await smeltItem(
        String(args.item || "raw_iron"),
        Number(args.count || 1)
      );

    case "equip":
      return await equipItem(String(args.item || ""));

    case "eat":
      return await eatFood();

    case "attack":
      return await attackNearest();

    case "stop":
      stopped = true;
      return "Stopped by AI";
    

    default:
      throw new Error(`Unsupported action: ${action}`);
  }
}

// ==========================================
// GEMINI AI DECISION MAKING
// ==========================================


async function askAI(observation) {
  const prompt = `${systemPrompt}

Return exactly one valid JSON object. No markdown.
Current observation:
${JSON.stringify(observation)}
`;

  const response = await gemini.models.generateContent({
    model: config.model,
    contents: prompt,
    config: {
      temperature: 0.2,
      responseMimeType: "application/json"
    }
  });

  const raw = response.text;

  if (!raw) {
    throw new Error("Gemini returned an empty response");
  }

  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");

  if (start === -1 || end === -1) {
    throw new Error(`Invalid Gemini response: ${raw}`);
  }

  const decision = JSON.parse(raw.slice(start, end + 1));

  if (
    !decision.action ||
    !decision.args ||
    typeof decision.args !== "object" ||
    Array.isArray(decision.args)
  ) {
    throw new Error("Invalid action structure from Gemini");
  }

  return decision;
}


// ==========================================
// DETERMINISTIC PREREQUISITE PLANNER
// ==========================================

function inventoryCount(observation, name) {
  return observation.inventory
    .filter(item => item.name === name)
    .reduce((sum, item) => sum + item.count, 0);
}

function progressionOverride(observation) {
  const count = name => inventoryCount(observation, name);
  const blocks = observation.nearbyBlocks;
  const hasBlock = name => blocks.some(block => block.name === name);
  const woodTypes = [
    ["oak_log", "oak_planks"],
    ["birch_log", "birch_planks"],
    ["spruce_log", "spruce_planks"],
    ["jungle_log", "jungle_planks"],
    ["acacia_log", "acacia_planks"],
    ["dark_oak_log", "dark_oak_planks"]
  ];
  const wood = woodTypes.find(([log, planks]) =>
    count(log) > 0 || count(planks) > 0
  );

  const hasWoodenPickaxe = [
    "wooden_pickaxe", "stone_pickaxe", "iron_pickaxe",
    "diamond_pickaxe", "netherite_pickaxe"
  ].some(name => count(name) > 0);

  const hasStonePickaxe = [
    "stone_pickaxe", "iron_pickaxe", "diamond_pickaxe",
    "netherite_pickaxe"
  ].some(name => count(name) > 0);

  // WOOD: prevent pickaxe/table attempts before ingredients exist.
  if (!hasWoodenPickaxe) {
    if (!wood) return null;
    const [log, planks] = wood;
    const plankCount = count(planks);
    const stickCount = count("stick");
    const tableAvailable =
      hasBlock("crafting_table") || count("crafting_table") > 0;

    if (!tableAvailable) {
      if (plankCount >= 4) {
        return { action: "craft", args: { item: "crafting_table" }, reason: "Create the required crafting table." };
      }
      if (count(log) > 0) {
        return { action: "craft", args: { item: planks }, reason: "Convert logs into planks before crafting the table." };
      }
      return null;
    }

    if (plankCount < 3 && count(log) > 0) {
      return { action: "craft", args: { item: planks }, reason: "Get enough matching planks for sticks and a wooden pickaxe." };
    }
    if (stickCount < 2 && plankCount >= 2) {
      return { action: "craft", args: { item: "stick" }, reason: "Craft the sticks required for a wooden pickaxe." };
    }
    if (plankCount >= 3 && stickCount >= 2) {
      return { action: "craft", args: { item: "wooden_pickaxe" }, reason: "All wooden pickaxe ingredients are available." };
    }
    return null;
  }

  // STONE: a stone pickaxe requires 3 cobblestone and 2 sticks.
  if (!hasStonePickaxe) {
    if (count("cobblestone") >= 3 && count("stick") >= 2) {
      return { action: "craft", args: { item: "stone_pickaxe" }, reason: "All stone pickaxe ingredients are available." };
    }
    if (count("stick") < 2 && count("oak_planks") >= 2) {
      return { action: "craft", args: { item: "stick" }, reason: "Restore the sticks needed for a stone pickaxe." };
    }
    return null;
  }

  // IRON: never request a three-item smelt when fewer than three are held.
  const rawIron = count("raw_iron");
  const ingots = count("iron_ingot");
  const ironOre = blocks
    .filter(block => ["iron_ore", "deepslate_iron_ore"].includes(block.name))
    .sort((a, b) => a.distance - b.distance)[0];

  if (rawIron > 0 && rawIron < 3) {
    if (ironOre) {
      return { action: "mine", args: { block: ironOre.name }, reason: "Collect enough raw iron before smelting a three-ingot batch." };
    }
    return { action: "explore", args: { distance: 12 }, reason: "Find more iron ore; current raw iron is below the required batch." };
  }

  if (rawIron >= 3 && ingots < 3) {
    const coalFuel = count("coal") + count("charcoal");
    const backupFuel = [
      "oak_planks", "birch_planks", "spruce_planks", "jungle_planks",
      "acacia_planks", "dark_oak_planks", "oak_log", "birch_log",
      "spruce_log", "jungle_log", "acacia_log", "dark_oak_log"
    ].some(name => count(name) >= 2);
    const coalOre = blocks
      .filter(block => ["coal_ore", "deepslate_coal_ore"].includes(block.name))
      .sort((a, b) => a.distance - b.distance)[0];

    if (coalFuel === 0 && coalOre) {
      return { action: "mine", args: { block: coalOre.name }, reason: "Collect coal before smelting iron." };
    }
    if (coalFuel > 0 || backupFuel) {
      return { action: "smelt", args: { item: "raw_iron", count: 3 }, reason: "Smelt the three raw iron currently in inventory." };
    }
  }

  // Iron pickaxe requires 3 ingots and 2 sticks.
  if (ingots >= 3 && count("stick") < 2) {
    const plankEntry = woodTypes.find(([, planks]) => count(planks) >= 2);
    if (plankEntry) {
      return { action: "craft", args: { item: "stick" }, reason: "Craft sticks for the iron pickaxe." };
    }
    const logEntry = woodTypes.find(([log]) => count(log) > 0);
    if (logEntry) {
      return { action: "craft", args: { item: logEntry[1] }, reason: "Make planks before crafting sticks for the iron pickaxe." };
    }
  }

  if (ingots >= 3 && count("stick") >= 2 && count("iron_pickaxe") === 0) {
    return { action: "craft", args: { item: "iron_pickaxe" }, reason: "All iron pickaxe ingredients are available." };
  }

  return null;
}


// ==========================================
// MAIN AGENT LOOP
// ==========================================

bot.once("spawn", async () => {
  mcData = minecraftData(bot.version);
  zoneCenter = bot.entity.position.clone();
  console.log(`[ZONE] Center: ${posJson(zoneCenter)} | Radius: ${config.zoneRadius > 0 ? `${config.zoneRadius} blocks` : "unlimited"}`);

  const movements = new Movements(bot, mcData);

  movements.canDig = true;
  movements.allow1by1towers = false;
  movements.allowParkour = false;

  bot.pathfinder.setMovements(movements);

  console.log(`[START] Connected to Minecraft ${bot.version} as ${bot.username} | Model: ${config.model} | Mission: Find diamonds`);

  while (!stopped && step < config.maxSteps) {
    step++;

    try {
      if (bot.health <= 0) {
        console.warn("[STATUS] Bot died; waiting for respawn.");
        await new Promise(resolve => bot.once("spawn", resolve));
        continue;
      }

      const observation = getObservation();

      const nearbySummary = observation.nearbyBlocks
        .slice()
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 8)
        .map(({ name, position, distance }) => ({ name, position, distance }));
      const hostileSummary = observation.nearbyEntities
        .filter(entity => [
          "zombie", "skeleton", "creeper", "spider", "cave_spider",
          "witch", "enderman", "husk", "drowned", "pillager", "silverfish"
        ].includes(entity.name));

      console.log(`\n[STEP ${step}] ${JSON.stringify({
        position: observation.position,
        health: observation.health,
        food: observation.food,
        inventory: observation.inventory,
        nearbyBlocks: nearbySummary,
        nearbyHostiles: hostileSummary
      })}`);

      // Deterministic prerequisite planning prevents repeated impossible AI actions.
      let decision = progressionOverride(observation);

      if (decision) {
        console.log("[PROGRESSION PRIORITY] Executing prerequisite:", decision.action, decision.args);
      } else {
        decision = await askAI(observation);
      }

      console.log(`[AI] ${decision.action} ${JSON.stringify(decision.args)} | ${decision.reason || "No reason provided"}`);

      const result = await execute(
        decision.action,
        decision.args
      );

      lastAction = `${decision.action}: ${result}`;

      console.log(`[RESULT] ${result}`);

      const diamondCount = bot.inventory.items()
        .filter(item => item.name === "diamond")
        .reduce((sum, item) => sum + item.count, 0);

      if (diamondCount > 0) {
        console.log("\n================================");
        console.log("DIAMOND FOUND!");
        console.log(`Total diamonds: ${diamondCount}`);
        console.log(`Steps taken: ${step}`);
        console.log("================================");

        stopped = true;
        break;
      }

    } catch (error) {
      lastAction = `Failed: ${error.message}`;

      console.log("[ACTION ERROR]", error.message);
    }

    await new Promise(resolve =>
      setTimeout(resolve, config.stepDelayMs)
    );
  }

  if (step >= config.maxSteps && !stopped) {
    console.log("[STOP] Maximum steps reached; no diamond collected.");
  }
});

// ==========================================
// EVENTS
// ==========================================

bot.on("health", () => {
  if (bot.health <= 6) {
    console.warn(`[WARNING] Low health: ${bot.health}`);
  }
});

bot.on("death", () => {
  console.warn("[STATUS] Bot died.");
});

bot.on("kicked", reason => {
  console.error("[KICKED]", reason);
});

bot.on("error", error => {
  console.error("Bot error:", error);
});

bot.on("end", () => {
  console.log("[DISCONNECTED] Minecraft connection closed.");
  process.exit(0);
});

process.on("SIGINT", () => {
  console.log("[STOP] Shutdown requested.");
  stopped = true;
  bot.quit();
});
