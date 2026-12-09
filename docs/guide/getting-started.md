# Getting Started

DossierOS separates its React desktop runtime from self-contained **Scenario Packs**, so narrative designers and scenario developers can build stories without touching React or TypeScript code.

## Prerequisites

- **Node.js 20+**
- *(Optional, for importing voice clips)* **FFmpeg** on your `PATH` — see [Voice Notes & Google AI Studio](/guide/voice-notes#installing-ffmpeg)

## Option A: Standalone Scenario Repository (Recommended)

Keep `dossier-os` clean as an engine dependency and store your story content (`scenarios/`), `package.json`, and `docker-compose.yml` in your own repository:

```bash
npx github:marijnio/dossier-os#main init my-custom-scenario --id my_story --title "My Custom Story"
cd my-custom-scenario
npm install
npm run dev
```

Your project layout stays pure content:

```text
my-custom-scenario/
├── .agent/
│   ├── rules/dossier-scenario-constraints.md
│   └── skills/dossier-scenario-author/SKILL.md
├── docker-compose.yml
├── package.json
└── scenarios/
    ├── index.json
    └── my_story/
        ├── scenario.json
        ├── story.ink
        ├── docs/
        └── media/
```

### Daily Commands

```bash
npm run dev          # Live Ink compile + hot reload serving ./scenarios
npm run validate     # Check index.json, scenario.json, Ink syntax, and assets
npm run voice -- ... # Export voice scripts, import WAV/MP3 clips, and audit audio
npm run build        # Build a standalone static site into ./dist
```

## Option B: Developing Inside the Engine Repository

If you cloned `dossier-os` directly:

```bash
npm install
npm run dev
```

Edit files under `public/scenarios/<id>/`, or point `DOSSIER_SCENARIOS_DIR` at an external folder while developing side-by-side:

```bash
DOSSIER_SCENARIOS_DIR=../my-scenario/scenarios npm run dev
DOSSIER_SCENARIOS_DIR=../my-scenario/scenarios npm run validate
```

## Director Inspector (`Ctrl/Cmd + Shift + D`)

While running `npm run dev`, press **`Ctrl + Shift + D`** (or **`Cmd + Shift + D`** on macOS) or open **Start Menu → Director Inspector** to:

- Inspect and edit live Ink global variables
- Jump directly to any Ink knot
- Save, restore, export, and import JSON checkpoints
- Force-trigger pending `# EVENT_HOOK` handlers
- Toggle instant typing and review the chronological event log

::: tip Remote Control from a Smartphone
Need to monitor a player's session and flip variables from across the room? Run `npm run dev -- --host` and open `/director` on your phone — see [Remote Director (LAN)](/guide/remote-director).
:::
