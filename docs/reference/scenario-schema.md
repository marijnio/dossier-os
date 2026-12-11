# `scenario.json` Schema Reference

Each scenario folder under `scenarios/<scenario_id>/` requires a `scenario.json` manifest (and optional `locales/<lang>/scenario.json` overlays for multilingual packs).

## Complete Example

```json
{
  "id": "demo",
  "title": "First Morning — Meridian Archive",
  "subtitle": "Day 1 Shift · Archive Operations",
  "description": "Short summary shown in Scenario Selector.",
  "locale": "en",
  "startTime": "09:00",
  "dayLabel": "Monday · Day 1",
  "storyFile": "story.ink",
  "playerPrompt": {
    "enabled": true,
    "variableName": "player_name",
    "label": "Your Name",
    "placeholder": "e.g. Alex Mercer",
    "helperText": "Colleagues and shift briefings will address you by this name.",
    "required": true
  },
  "theme": {
    "osName": "DossierOS",
    "osVersion": "v0.8",
    "windowTitle": "First Morning — Meridian Archive",
    "wallpaperColor": "#1b2d6b",
    "wallpaperImage": "media/wallpaper.jpg"
  },
  "contacts": [
    {
      "id": "system_guide",
      "name": "System Guide",
      "role": "DossierOS Onboarding Assistant",
      "email": "guide@dossier-os.local",
      "avatarColor": "#059669",
      "avatarInitials": "SG",
      "pinned": true,
      "status": "online"
    }
  ],
  "files": [
    {
      "path": "docs/day1_briefing.md",
      "name": "Day1_Briefing.md",
      "folder": "Documents",
      "kind": "markdown",
      "sizeLabel": "2.4 KB",
      "unlockedByDefault": false
    },
    {
      "path": "media/welcome_briefing.mp3",
      "name": "Welcome_Briefing_0900.mp3",
      "folder": "Voice Notes",
      "kind": "audio",
      "sizeLabel": "86 KB",
      "duration": "0:11",
      "transcript": "Morning, welcome to Meridian Archive."
    }
  ],
  "initialNotes": [
    {
      "id": "shift_checklist",
      "title": "Shift Checklist — {{player_name}}",
      "content": "- Review incoming messages\n- Verify access log timestamps",
      "updatedAt": "09:00"
    }
  ]
}
```

## Key Fields

- **`locale` / `locales` + `defaultLocale`**: Single-language hint (`locale`) or multilingual overlay list (`locales`, `defaultLocale`).
- **`stringsFile`** *(locale overlay optional)*: Path to a locale's translation catalog (defaults to `"strings.json"` for non-default locales using a shared root `story.ink`; set `false` to disable lookup).
- **`startTime`**: 24-hour `"HH:MM"` string (e.g. `"09:00"`), or `"now"` to anchor the scenario to the player's current local time and enable live ticking by default.
- **`startDate`** *(optional)*: `"YYYY-MM-DD"` or `"today"` (defaults to today's local calendar date).
- **`liveClock`** *(optional)*: Boolean controlling real-time taskbar clock ticking (defaults to `true` when `startTime` is `"now"`, `false` otherwise).
- **`timeFormats`** *(optional)*: Default `@time(...)` format overrides per precision (`{ "date"?, "time"?, "timeSec"?, "dateTime"?, "dateTimeSec"? }`).
- **`playerPrompt`**: Prompts for a pre-start variable (`variableName`, defaults to `"player_name"`) exposed to Ink `{var}` and `{{var}}` templates.
- **`showChatWaitingHints`**: Optional boolean (defaults to `true`). Set to `false` to hide waiting hints in the Messages response footer (such as pending file/audio/email/note hooks, "Reply waiting in ...'s chat", and "A reply is waiting in Mail.") and show `"No reply needed right now."` instead.
- **`theme`**: Customizes `osName`, `osVersion`, `windowTitle`, `wallpaperColor`, and `wallpaperImage`.
- **`contacts[]`**: `id` must match `# SENDER:` tags; supports `pinned`, `status` (`"online" | "away" | "offline"`), and `hiddenByDefault`.
- **`files[]`**:
  - `folder`: `"Documents" | "Images" | "Voice Notes" | "Downloads"` (must remain English enum keys in every locale).
  - `kind`: `"markdown" | "image" | "audio" | "text"`.
  - `duration` & `transcript`: Used by audio entries and automatically inherited by `# VOICE_LINE:` / `# VOICE_NOTE:` when omitted in Ink.
  - `unlockedByDefault`: Set `true` for starting files; otherwise unlock dynamically via `# ATTACHMENT`, `# VOICE_LINE`, `# VOICE_NOTE`, or `# FILE_UNLOCK`.
- **`initialNotes[]`**: Pre-populates **Notes** on a fresh run and supports `{{template}}` and `@time(...)` interpolation.
