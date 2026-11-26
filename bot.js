import "dotenv/config";
import mineflayer from "mineflayer";
import pathfinderPkg from "mineflayer-pathfinder";
import Groq from "groq-sdk";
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

  groqApiKey: process.env.GROQ_API_KEY,
  model: process.env.GROQ_MODEL || "openai/gpt-oss-20b",

  maxSteps: Number(process.env.MAX_STEPS || 250),
  stepDelayMs: Number(process.env.STEP_DELAY_MS || 1800)
};

if (!config.groqApiKey) {
  console.error("Missing GROQ_API_KEY in .env");
  process.exit(1);
}

const groq = new Groq({
  apiKey: config.groqApiKey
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
- Obtain fuel.
- Craft a furnace.
- Smelt raw iron.
- Craft an iron_pickaxe.
- Craft a furnace using 8 cobblestone.
- Smelt at least 3 raw iron into iron ingots.
- Use coal, charcoal, planks, logs, or sticks as fuel.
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
      matching: id,
      maxDistance: 32
    });
  }

  // If the requested log type is not nearby, automatically choose
  // the closest available log from any supported tree type.
  if (!target && logNames.includes(name)) {
    target = bot.findBlock({
      matching: block => logNames.includes(block.name),
      maxDistance: 32
    });

    if (target) targetName = target.name;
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
    console.log("[FURNACE] No furnace found. Crafting one...");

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
    console.log("[FURNACE] Furnace placed successfully.");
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
    // Don't overwrite existing furnace contents.
    if (furnace.inputItem || furnace.outputItem) {
      throw new Error(
        "Furnace already contains items. Empty it before smelting."
      );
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

    console.log(
      `[SMELTING] Using ${selectedFuel.count} ${selectedFuel.item.name}`
    );

    // Add fuel and raw iron.
    await furnace.putFuel(
      selectedFuel.item.type,
      selectedFuel.count
    );

    await furnace.putInput(
      inputItem.id,
      count
    );

    console.log(`[SMELTING] Smelting ${count} ${itemName}...`);

    // Wait for the requested output.
    const maxWaitTicks = count * 240;
    let waitedTicks = 0;

    while (waitedTicks < maxWaitTicks) {
      await bot.waitForTicks(20);
      waitedTicks += 20;

      if (
        furnace.outputItem &&
        furnace.outputItem.count >= count
      ) {
        break;
      }
    }

    if (
      !furnace.outputItem ||
      furnace.outputItem.count < count
    ) {
      throw new Error("Smelting timed out. Check furnace contents.");
    }

    // Collect the finished iron ingots.
    await furnace.takeOutput();

    await bot.waitForTicks(3);

    console.log("[SMELTING] Iron ingots collected.");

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

  console.log("[CRAFTING] Table placed within reach at", table.position);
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
    console.log(
      `[CRAFTING] Crafting table placed at ${placedTable.position}`
    );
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
  distance = Math.min(18, Math.max(8, distance));

  const angle = Math.random() * Math.PI * 2;
  const p = bot.entity.position;

  const x = Math.floor(p.x + Math.cos(angle) * distance);
  const z = Math.floor(p.z + Math.sin(angle) * distance);

  bot.pathfinder.setGoal(
    new GoalNear(x, Math.floor(p.y), z, 2)
  );

  await waitForGoal(30000);

  return `Explored toward ${x}, ${Math.floor(p.y)}, ${z}`;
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
// GROQ AI DECISION MAKING
// ==========================================


async function askAI(observation) {
  const messages = [
    {
      role: "system",
      content: systemPrompt +
        "\nReturn exactly one valid JSON object. No markdown."
    },
    {
      role: "user",
      content: JSON.stringify(observation)
    }
  ];

  let response;

  try {
    response = await groq.chat.completions.create({
      model: config.model,
      temperature: 0.2,
      response_format: {
        type: "json_object"
      },
      messages
    });
  } catch (error) {
    console.log("JSON mode failed. Retrying without JSON mode...");

    response = await groq.chat.completions.create({
      model: config.model,
      temperature: 0.2,
      messages
    });
  }

  const raw = response.choices[0]?.message?.content;

  if (!raw) {
    throw new Error("Groq returned an empty response");
  }

  // Extract JSON if the model adds surrounding text.
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");

  if (start === -1 || end === -1) {
    throw new Error(`Invalid AI response: ${raw}`);
  }

  const decision = JSON.parse(raw.slice(start, end + 1));

  if (!decision.action || typeof decision.args !== "object") {
    throw new Error("Invalid action structure from Groq");
  }

  return decision;
}


// ==========================================
// MAIN AGENT LOOP
// ==========================================

bot.once("spawn", async () => {
  mcData = minecraftData(bot.version);

  const movements = new Movements(bot, mcData);

  movements.canDig = true;
  movements.allow1by1towers = false;
  movements.allowParkour = false;

  bot.pathfinder.setMovements(movements);

  console.log("--------------------------------");
  console.log(`Connected: Minecraft ${bot.version}`);
  console.log(`Username: ${bot.username}`);
  console.log(`AI Model: ${config.model}`);
  console.log("Mission: Find and collect diamonds");
  console.log("--------------------------------");

  while (!stopped && step < config.maxSteps) {
    step++;

    try {
      if (bot.health <= 0) {
        console.log("Bot is dead. Waiting for respawn...");
        await new Promise(resolve => bot.once("spawn", resolve));
        continue;
      }

      const observation = getObservation();

      console.log(`\n========== STEP ${step} ==========`);

      console.log("Position:", observation.position);
      console.log("Health:", observation.health);
      console.log("Food:", observation.food);
      console.log("Inventory:", observation.inventory);
      console.log("Nearby blocks:", observation.nearbyBlocks);
      console.log("Nearby entities:", observation.nearbyEntities);

      const decision = await askAI(observation);

      console.log("\n[AI REASON]", decision.reason);
      console.log("[AI ACTION]", decision.action);
      console.log("[AI ARGS]", decision.args);

      const result = await execute(
        decision.action,
        decision.args
      );

      lastAction = `${decision.action}: ${result}`;

      console.log("[RESULT]", result);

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
    console.log("Maximum steps reached. Mission incomplete.");
  }
});

// ==========================================
// EVENTS
// ==========================================

bot.on("health", () => {
  if (bot.health <= 6) {
    console.log("WARNING: Low health!");
  }
});

bot.on("death", () => {
  console.log("Bot died!");
});

bot.on("kicked", reason => {
  console.log("Kicked:", reason);
});

bot.on("error", error => {
  console.error("Bot error:", error);
});

bot.on("end", () => {
  console.log("Disconnected from Minecraft.");
  process.exit(0);
});

process.on("SIGINT", () => {
  console.log("Stopping bot...");
  stopped = true;
  bot.quit();
});
