# Minecraft AI Diamond Agent (MVP)

A Node.js Mineflayer bot controlled by an LLM. Its objective is to find and collect at least one diamond.

## Requirements

- Minecraft **Java Edition** server that the bot can join.
- Node.js 18 or newer.
- An OpenAI-compatible LLM API key.
- A test world/server. Back up worlds before experiments.

This starter is an experimental MVP, not a guaranteed autonomous speedrunner. It can observe inventory/nearby blocks, ask the model for one action, and execute mining, crafting, exploring, tunnelling, cautious descending, eating, equipping, and attacking.

## Setup

```bash
npm install
cp .env.example .env
```

Edit `.env`:
- Set `MC_HOST` and `MC_PORT` to your server.
- Set `MC_USERNAME`.
- Add `LLM_API_KEY`.
- Set `LLM_MODEL` to a model available to your provider.
- If using a compatible endpoint, set `LLM_BASE_URL`.

For Google Gemini's OpenAI-compatible endpoint, for example:
```env
LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
LLM_MODEL=gemini-2.5-flash
```
Use a model actually enabled for your API key/account.

## Start

Start the Minecraft Java server first, then run:

```bash
npm start
```

The bot joins and starts its autonomous decision loop. It stops when it collects a diamond, the model chooses `stop`, or `MAX_STEPS` is reached.

## Important server notes

- For a local test server, `MC_HOST=127.0.0.1` is correct only when the bot runs on the same machine as the server.
- If the server runs on another machine, use its LAN IP.
- `MC_AUTH=offline` works only with servers configured for offline-mode / suitable LAN testing. For online-mode servers, use Microsoft authentication and follow Mineflayer's authentication setup.
- The bot does not bypass server authentication, anti-cheat, or server rules.
- Do not expose a private server to the internet just for this test.
- Keep the bot in a disposable creative-generated or survival test world. It may die, get stuck, or damage terrain.

## What is deliberately not solved yet

- The LLM may make poor decisions or repeat itself.
- Long-range navigation and cave exploration need improvement.
- The bot may need a provider-specific model/base URL configuration.
- It does not yet use screenshots or vision; it reads structured game state from Mineflayer.
- The cautious descend/tunnel behaviours are basic safety checks, not a guarantee against every hazard.
- Minecraft versions and server plugins can affect compatibility.

## Next improvements for the video

1. Add a hard 30-minute wall-clock timer.
2. Record each decision and action to a JSONL log.
3. Add a camera/spectator recording workflow.
4. Add stuck detection and repeated-action penalties.
5. Run multiple trials and report success rate honestly.
