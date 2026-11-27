# Gemini Bot

A Minecraft Java bot that uses **Google Gemini AI** to help find and mine a diamond.

The bot observes nearby blocks and its inventory, asks Gemini to choose a target block when there are multiple candidates, and uses Mineflayer to move, mine, craft tools, smelt iron, and work toward a diamond.

> This is an experimental project. It is not a full Minecraft-playing AI and is not guaranteed to finish in every world. Test it in a world you own and can reset.

## What you need

- Minecraft **Java Edition** (the bot is configured for **1.18.1**).
- Node.js **20 or newer**.
- A Google Gemini API key.
- A Minecraft world/server that allows the bot to join.
- Git (recommended) or the ability to download this repository as a ZIP.

## 1. Download Gemini Bot

### Option A — Git

Open Terminal (macOS/Linux) or PowerShell (Windows), then run:

```bash
git clone https://github.com/GulshanJha00/minecraft-ai-diamond-agent.git
cd minecraft-ai-diamond-agent
npm install
```

### Option B — Download ZIP

1. Open the [Gemini Bot GitHub repository](https://github.com/GulshanJha00/minecraft-ai-diamond-agent).
2. Click **Code → Download ZIP**.
3. Extract the ZIP.
4. Open a terminal in the extracted `minecraft-ai-diamond-agent` folder.
5. Run:

```bash
npm install
```

## 2. Get your free Gemini API key

1. Visit [Google AI Studio](https://aistudio.google.com/).
2. Sign in with your Google account.
3. Open [Get API key](https://aistudio.google.com/app/apikey).
4. Create an API key and copy it.
5. Keep the key private. Do not post it in videos, screenshots, GitHub, or chat.

Google may apply usage limits or require billing depending on your account and usage. Check the current limits shown in AI Studio.

## 3. Configure Gemini Bot

In the project folder, create your own `.env` file by copying the example.

**macOS / Linux:**

```bash
cp .env.example .env
```

**Windows PowerShell:**

```powershell
Copy-Item .env.example .env
```

Open `.env` in a text editor and replace:

```env
GEMINI_API_KEY=PASTE_YOUR_GEMINI_API_KEY_HERE
```

with your actual Gemini API key.

The important settings are:

| Setting | What it means |
|---|---|
| `MC_HOST` | Minecraft server address. Use `127.0.0.1` when the bot runs on the same computer as Minecraft. |
| `MC_PORT` | The port your Minecraft world/server is listening on. |
| `MC_USERNAME` | Name displayed for the bot in Minecraft. |
| `MC_VERSION` | Minecraft Java version. This project is set to `1.18.1`. |
| `MC_AUTH` | `offline` for compatible offline-mode/LAN test servers. |
| `GEMINI_API_KEY` | Your private Google AI Studio API key. |
| `GEMINI_MODEL` | Gemini model name. Default: `gemini-3.5-flash-lite`. |
| `MAX_STEPS` | Maximum number of bot decision steps. |
| `STEP_DELAY_MS` | Delay between decision steps, in milliseconds. |

## 4. Open your Minecraft world to LAN

The easiest way to test is to run Minecraft Java Edition and the bot on the **same computer**.

1. Launch Minecraft Java Edition and open a world.
2. Make sure you are using Minecraft **1.18.1**.
3. Press **Esc** to open the pause menu.
4. Click **Open to LAN**.
5. Choose the settings you want and click **Start LAN World**.
6. Minecraft will display a message similar to:

   `Local game hosted on port 54321`

7. Copy that port number into your `.env` file:

```env
MC_HOST=127.0.0.1
MC_PORT=54321
```

Use the actual port Minecraft displays; **54321 is only an example**. The LAN port can change each time you open the world, so check it again on every new session.

If your operating system asks whether Java may communicate through the firewall, allow it on your **private network**. Do not expose the port to the public internet.

### If the bot is on another computer

Both computers must be on the same trusted local network. Set `MC_HOST` to the Minecraft host computer's local/LAN IP address and `MC_PORT` to the port shown by Minecraft. You may need to allow Java/Minecraft through the host computer's private-network firewall.

### Authentication note

This project currently uses `MC_AUTH=offline`. It is intended for compatible offline-mode or LAN testing. It does **not** log in to a Microsoft/Minecraft account for you, and it will not join every public or online-mode server. Only connect to servers where you have permission to use a bot, and follow their rules.

## 5. Start the bot

Make sure your Minecraft world is already open to LAN and the port in `.env` is correct.

In the project folder, run:

```bash
npm start
```

The bot should join using the username in `MC_USERNAME` and begin its diamond-mining progression.

To stop it, press **Ctrl + C** in the terminal.

## Troubleshooting

- **Connection refused / ECONNREFUSED:** Minecraft is not hosting a LAN world, the port is wrong, or the bot cannot reach the server. Open to LAN again and update `MC_PORT`.
- **Invalid or unsupported version:** Make sure the world is running Minecraft Java 1.18.1 and `MC_VERSION=1.18.1`.
- **Missing Gemini API key:** Check that your `.env` file exists and that `GEMINI_API_KEY` contains your key.
- **Gemini API error / quota:** Check the key and current model availability and usage limits in [Google AI Studio](https://aistudio.google.com/).
- **Bot gets stuck or dies:** This is an experimental bot. It may struggle with caves, water, terrain, mobs, long distances, or missing resources.

## Safety

- Back up your world before testing.
- A bot can dig blocks, move around, die, or get stuck.
- Do not use it on servers without the owner's permission.
- Never commit your real `.env` file or share your Gemini API key.
- The bot reads structured Minecraft data; it does not see the game through screenshots.

## Project

- **Name:** Gemini Bot
- **Repository:** [GulshanJha00/minecraft-ai-diamond-agent](https://github.com/GulshanJha00/minecraft-ai-diamond-agent)
