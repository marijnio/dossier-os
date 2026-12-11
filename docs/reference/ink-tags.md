# Ink `# TAG` Bridge Reference

DossierOS interprets Ink `#` tags attached to story lines and choices as desktop OS stage directions.

::: tip Pipe Escaping in `.ink`
Ink treats bare `|` as an inline alternation delimiter. Whenever a tag uses pipe parameters (`duration`, `transcript`, `content`, `placeholder`, etc.), escape `|` as `\|` inside `.ink` files.
:::

## Tag Reference

| Tag Syntax | Behavior |
| :--- | :--- |
| `# CHANNEL: chat \| email` | Sets active delivery channel (`chat` or `email`) until changed. |
| `# SENDER: <contact_id>` | Sets active contact ID for chat bubbles or email sender. |
| `# SUBJECT: <text>` | Starts a new email when `# CHANNEL: email` is active. Subsequent email lines without `# SUBJECT:` append paragraphs to the same email. |
| `# VOICE_LINE: <path> [\| duration: <mm:ss>] [\| transcript: <text>]` | **Replaces** a spoken chat line with a playable voice note bubble in Messages and registers it in `Voice Notes`. Uses the Ink line's text as the expandable transcript (unless overridden) and inherits `duration` from `scenario.json` when omitted. |
| `# VOICE_NOTE: <path> [\| duration: <mm:ss>] [\| transcript: <text>]` | Sends a playable voice note bubble in Messages (keeping any line text above it as a caption) and registers it in `Voice Notes`. Inherits `duration` and `transcript` from `scenario.json` when omitted. Plays synthesized fallback audio if the file is absent. |
| `# ATTACHMENT: <path>` | Attaches a clickable file card to the current chat message or email and unlocks it in File Explorer. |
| `# FILE_UNLOCK: <path> [\| folder: <name>] [\| name: <label>]` | Unlocks a file directly in File Explorer. |
| `# NOTE_ADD: <title> \| content: <text> [\| id: <note_id>]` | Adds a note in **Notes** stamped with the current clock, triggers a toast, and increments the Notes unread badge. Supports `\n` line breaks and `{{template}}` vars. |
| `# ADVANCE_TIME: <minutes>` | Advances the in-world taskbar clock by `<minutes>` integer minutes. |
| `# SET_TIME: <HH:MM \| now>` | Sets the in-world taskbar clock directly to 24-hour `<HH:MM>` or `now` to sync with real local time. |
| `# SET_DAY: <label>` | Updates the day/phase label shown in the System Tray and Notifications header. |
| `# CONTACT_UNLOCK: <contact_id>` | Reveals a contact marked `hiddenByDefault: true` in Messages. |
| `# CONTACT_STATUS: <contact_id> \| online\|away\|offline` | Updates a contact's presence indicator in Messages. |
| `# EVENT_HOOK: on_file_open:<path> [=> <knot>]` | Fires when `<path>` is opened in File Explorer (`=> <knot>` jumps to `<knot>`; omit to resume `Continue()`). |
| `# EVENT_HOOK: on_audio_play:<path> [=> <knot>]` | Fires when `<path>` starts playing in Messages or File Explorer (works with real audio and simulated fallback). |
| `# EVENT_HOOK: on_email_read:<matcher> [=> <knot>]` | Fires when a matching email is opened in Mail (`sender:<id>`, `subject:<text>`, or bare `<id_or_subject>`). |
| `# EVENT_HOOK: on_note_open:<matcher> [=> <knot>]` | Fires when a matching note is selected in Notes (`id:<note_id>`, `title:<text>`, or bare `<id_or_title>`). |
| `# EVENT_HOOK: on_var_change:<var>[=<value>] [=> <knot>]` | Fires when an Ink global variable `<var>` is changed via Director Inspector or the `/director` [LAN Remote](/guide/remote-director) (optionally matching `<value>`, e.g. `met_npc=true`). Also fires immediately if the variable already matches when registered. |
| `# INPUT: <ink_var> \| placeholder: <hint> [\| button: <label>] [\| target: <contact_id>] => <knot>` | Pauses the story and shows a free-text input box in the targeted contact's Messages thread. |
| `# FLAG_EMAIL` | Marks the active email as flagged in Mail. |
| `# TYPING_DELAY: <ms>` | Overrides typing indicator duration in ms for the current chat line. |
| `# DELAY: <ms \| Ns>` | Pauses delivery for the specified duration (e.g. `4000` or `4s`) before applying the beat. Use `0` to skip default email arrival delay. |
| `# ID: <key>` | Assigns a stable translation key for `locales/<lang>/strings.json` lookup in multilingual packs (place inside `[... # ID: <key>]` on bracketed choices). Auto-managed with `dossier-os i18n extract`. |
| `# SILENT` | Placed on an Ink choice to avoid echoing the choice text as an outgoing player chat bubble. |
