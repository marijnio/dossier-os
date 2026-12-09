# Remote Director (LAN)

DossierOS includes a lightweight, zero-dependency **LAN Remote Director** (`/director`) so a facilitator can monitor active player sessions and flip Ink variables, trigger hooks, or jump to knots from a smartphone or tablet on the same Wi-Fi network.

This is designed for **hybrid / live-facilitated scenarios**, such as unlocking new files, messages, or emails on a player's workstation right after they interact with an actor or character in the real world.

## How It Works

Instead of running a heavy database or WebSocket broker, DossierOS uses an **in-memory HTTP + Server-Sent Events (SSE) relay** built directly into its Node server:

```text
Player Browser (Ink runtime)
   ├── POST /api/remote/sessions/:id/state      ──▶  In-memory LAN relay
   └── GET  /api/remote/sessions/:id/commands   ◀──  (SSE command stream)
                                                           ▲   │
                                       POST command        │   │ SSE live state
                                                           │   ▼
Facilitator Smartphone (http://<lan-ip>:<port>/director)
```

- **Zero extra dependencies or ports:** Runs on the exact same port as Vite dev (`5173`), Vite preview (`4173`), or the Docker/Node server (`8080` / `80`).
- **Player browser stays the source of truth:** Each player tab pushes compact state snapshots to memory and executes incoming commands immediately through the local `inkjs` runtime.
- **Auto-reconnects & queues:** If a player tab temporarily drops Wi-Fi, commands sent from the phone queue in memory (up to 50 commands) and execute as soon as the tab reconnects.

## Quick Start

### 1. Start the Server with LAN Access

::: code-group
```bash [Engine / Standalone Repo (Dev)]
npm run dev -- --host
```

```bash [CLI (Dev or Preview)]
npx dossier-os dev --host
# or after building:
npx dossier-os preview --host
```

```bash [Docker]
docker compose up -d
```
:::

When the production Node server (`server/index.mjs`) starts, it logs the detected LAN `/director` URLs directly to the console.

### 2. Find and Open `/director` on Your Phone

1. Open DossierOS on the player workstation browser.
2. On your smartphone (connected to the same LAN/Wi-Fi), open:
   ```text
   http://<your-lan-ip>:<port>/director
   ```
3. You can also check the exact LAN URL, session ID, and live relay indicator inside the desktop **Director Inspector** (`Ctrl/Cmd + Shift + D` → **Live State** → **LAN Remote**).

## Optional PIN Protection (`DOSSIER_DIRECTOR_PIN`)

By default, `/director` is open on your local network so you can connect quickly during setup. To prevent players on the same Wi-Fi from opening `/director` themselves, set `DOSSIER_DIRECTOR_PIN`:

::: code-group
```bash [Dev / CLI]
DOSSIER_DIRECTOR_PIN=1234 npm run dev -- --host
```

```yaml [docker-compose.yml]
services:
  dossier-os:
    image: ghcr.io/marijnio/dossier-os:latest
    ports:
      - "8080:80"
    environment:
      - DOSSIER_DIRECTOR_PIN=1234
      # Optional: also gate scenario access for players
      # - DOSSIER_PASSWORD=player-access
      # - DOSSIER_SESSION_SECRET=replace-with-random-hex
    volumes:
      - ./scenarios:/usr/share/nginx/html/scenarios:ro
```
:::

When `DOSSIER_DIRECTOR_PIN` is set:
- Opening `/director` presents a PIN lock screen backed by an `HttpOnly` HMAC-signed session cookie (`dossier_director`) and per-IP rate limiting (10 failed attempts per 15 minutes).
- `DOSSIER_DIRECTOR_PIN` and `DOSSIER_PASSWORD` are completely independent: player browsers upload state and listen for commands without needing the director PIN.

## Using the Mobile Console (`/director`)

### Multi-Device Session Switcher

- Every connected player tab appears in the top session switcher pill strip with its online dot, player name (or session ID), and in-world clock.
- If only one player device is connected, it is selected automatically.
- Disconnected sessions remain selectable (with a warning banner that commands will queue until reconnect) and can be dismissed with `×`. Stale offline sessions are automatically pruned after 30 minutes.

### Controls Tab

- **Variables:**
  - `boolean` Ink variables render as **one-tap toggle switches** for instant unlocking while walking around a room.
  - `number` Ink variables render with **`−` / `+` steppers** and tap-to-edit numeric input.
  - `string` Ink variables open a compact inline editor.
  - Variables currently watched by an active `on_var_change` hook display an amber **`Hook`** badge so you know flipping them triggers a story beat immediately.
- **Pending Event Hooks:** Shows all currently registered `# EVENT_HOOK` handlers (`on_var_change`, `on_file_open`, etc.) with one-tap **Trigger** buttons.
- **Jump to Ink Knot:** Select any named Ink knot and jump directly to it.

### Monitor Tab

- **Waiting on Player:** Displays the player's currently active choices or pending `# INPUT:` prompt.
- **Unlocked Files:** Shows every unlocked file and whether the player has opened it (`Opened` vs `Unread`).
- **Live Event Feed:** Streams recent session events (`ink_line`, `choice`, `input`, `file_open`, `email_read`, `hook_fired`, `director`, etc.) in reverse-chronological order.

## Unlocking Items with `# EVENT_HOOK: on_var_change`

In Ink, changing a global variable alone updates `variablesState`, **but if the story is paused at `-> DONE` or waiting on choices, Ink will not automatically advance or emit new `# FILE_UNLOCK` / chat / email tags**.

To make real-world unlocks happen automatically the moment you flip a variable on your phone, register an `on_var_change` hook in `story.ink`:

```ink
VAR met_archivist = false

=== waiting_for_field_contact ===
# CHANNEL: chat
# SENDER: system_guide
Speak with the archivist in person, then check back at your desk.
# EVENT_HOOK: on_var_change:met_archivist=true => unlock_archivist_dossier
-> DONE

=== unlock_archivist_dossier ===
# CHANNEL: chat
# SENDER: system_guide
# FILE_UNLOCK: docs/archivist_briefing.md \| folder: Documents
Our archivist just cleared your terminal — check Documents for the new briefing.
-> END
```

### Supported `on_var_change` Forms

| Syntax | Behavior |
| :--- | :--- |
| `# EVENT_HOOK: on_var_change:<var> [=> <knot>]` | Fires on any change to `<var>` (via `/director` or desktop Director Inspector). |
| `# EVENT_HOOK: on_var_change:<var>=<value> [=> <knot>]` | Fires when `<var>` matches `<value>` (`true`/`false` for booleans, numeric equality for numbers, exact trimmed string for text). |

::: tip Out-of-Order Unlocks
If you toggle a variable (such as `met_archivist = true`) **before** the player's story reaches the `# EVENT_HOOK: on_var_change:met_archivist=true => ...` line, DossierOS detects that the condition is already satisfied when the hook is registered and fires the target knot immediately after that beat finishes delivering.
:::

## Static Hosting Behavior

When a built DossierOS bundle is hosted on a static-only host (such as GitHub Pages) without the Node server:
- Player browsers probe `/api/remote/status` once on boot, detect that no relay is present, and silently disable the remote bridge with zero console errors or retries.
- Opening `/director` on a static host displays a clear message explaining that the Node server (`npm run dev -- --host`, `dossier-os preview --host`, or Docker) is required.
