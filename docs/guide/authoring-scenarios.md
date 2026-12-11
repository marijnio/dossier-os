# Authoring Scenarios

A DossierOS scenario pack is a folder containing a `scenario.json` manifest, an Ink narrative script (`story.ink`), Markdown documents (`docs/`), and media assets (`media/`).

## Directory Layout

```text
scenarios/
├── index.json
└── <scenario_id>/
    ├── scenario.json
    ├── story.ink
    ├── story.json        # Auto-compiled on dev / build / compile
    ├── docs/             # Markdown briefings, logs, reports (*.md)
    └── media/            # Images (*.png, *.jpg, *.svg, *.webp) & Audio (*.mp3, *.ogg)
```

Register every scenario in `scenarios/index.json`:

```json
[
  { "id": "demo", "title": "First Morning — Meridian Archive" },
  { "id": "my_story", "title": "My Custom Story" }
]
```

## Pacing Multi-Channel Beats

DossierOS routes Ink lines onto desktop apps using `# TAG` stage directions. Always declare `# CHANNEL:` and `# SENDER:` at the start of a knot or when switching between **Messages** and **Mail**:

```ink
=== react_to_doc ===
# CHANNEL: chat
# SENDER: system_guide
# ADVANCE_TIME: 5
Notice that timestamp on line 4? Check your inbox.

# CHANNEL: email
# SENDER: elena_vance
# SUBJECT: Quick check-in before the 9:30 sync
# ATTACHMENT: docs/access_log_extract.md
# FLAG_EMAIL
Take a look at the attached extract and let me know how you want to handle it.

+ [Escalate formally to Security.]
    -> branch_formal
+ [Ask Elena privately first.]
    -> branch_quiet
```

## Reactive Hooks & Free-Text Input

### Waiting for File, Email, Audio, or Note Inspection

Attach `# EVENT_HOOK:` on a line followed by `-> DONE` so the story pauses until the player performs that action:

```ink
# ATTACHMENT: docs/day1_briefing.md
Open the briefing to proceed. # EVENT_HOOK: on_file_open:docs/day1_briefing.md => after_briefing_opened
-> DONE
```

Supported events:
- `on_file_open:<path> [=> <knot>]`
- `on_audio_play:<path> [=> <knot>]`
- `on_email_read:<sender:id | subject:text | matcher> [=> <knot>]`
- `on_note_open:<id:note_id | title:text | matcher> [=> <knot>]`
- `on_var_change:<var>[=<value>] [=> <knot>]` — fires when an Ink variable is updated from Director Inspector or a smartphone on `/director` (see [Remote Director (LAN)](/guide/remote-director#unlocking-items-with-event_hook-on_var_change))

### Free-Text Chat Input (`# INPUT:`)

Collect genuine player observations in **Messages**:

```ink
VAR observation_report = ""

=== ask_observation ===
# CHANNEL: chat
# SENDER: jan_smit
What stands out on the photo in Images? Summarize it briefly.
# INPUT: observation_report \| placeholder: Describe what you see... \| button: Send => after_observation
-> DONE

=== after_observation ===
# CHANNEL: chat
# SENDER: jan_smit
Got it — logging "{observation_report}" now.
-> END
```

## Inline Formatting & Click-to-Copy Chips

Chat messages and email paragraphs support safe inline Markdown:
- `**bold**` and `*italic*` emphasis
- `` `value` `` renders as an interactive **click-to-copy** monospace chip (useful when players copy IDs, addresses, or codes into companion tools)

## Template Interpolation (`{{var}}`)

Use `{var}` inside `story.ink` and `{{var}}` inside `docs/*.md`, `initialNotes`, `# NOTE_ADD`, `dayLabel`, and voice note transcripts. Values come from `playerPrompt` and Ink global variables.

## Relative Times (`@time(...)`) & Live Clock

Use `@time(<expression>[, <format>])` anywhere in `story.ink` (lines, choices, `# SUBJECT:`, `# NOTE_ADD:`, `# SET_DAY:`, transcripts, and `` `@time(...)` `` copy chips), `docs/*.md`, `initialNotes`, `dayLabel`, and `strings.json` so dates and timestamps stay anchored to the current clock instead of going stale.

- **Real-time scenarios:** Set `"startTime": "now"` in `scenario.json` to anchor the workstation clock to the player's actual local time (with live minute ticking enabled by default). You can also set `"startDate"` (`"YYYY-MM-DD"` or `"today"`), `"liveClock"` (`true`/`false`), and `"timeFormats"` defaults, or sync mid-story with `# SET_TIME: now`.
- **Supported expressions:**
  - `now`, `today`, `yesterday`, `tomorrow`, `day before yesterday`, `day after tomorrow`
  - `last <weekday>` / `next <weekday>` (e.g. `last Friday`, `next Mon`)
  - `<N> <unit> ago`, `in <N> <unit>`, `<N> <unit> from now` (including `a`/`an` and compound units like `1 hour 30 minutes ago`)
  - Mission / signed offsets: `T-00:01:04`, `T+01:30:00`, `T-00:45`, `T0`, `T-2h30m`, `-1d`, `+30m`
  - Optional time-of-day on date expressions: `yesterday at 21:01`, `last Friday at 18:05`, `2 days ago at 08:30`
- **Formatting:** Smart localized defaults are inferred from precision (`yesterday` → `Dec 10, 2026`, `yesterday at 21:01` → `Dec 10, 2026 21:01`, `2 hours ago` → `12:02`, `T-00:01:04` → `14:01:34`). Pass an optional preset (`date`, `date_long`, `date_short`, `weekday`, `weekday_short`, `weekday_date`, `time`, `time_sec`, `time_12`, `datetime`, `datetime_sec`, `iso`, `iso_date`, `iso_datetime`, `iso_datetime_sec`) or custom token pattern (`YYYY`, `YY`, `MMMM`, `MMM`, `MM`, `M`, `dddd`, `ddd`, `DD`, `D`, `HH`, `H`, `hh`, `h`, `mm`, `m`, `ss`, `s`, `A`, `a`, `[literal]`) after a comma.

## Multi-File Ink Scripts (`INCLUDE`)

Split large stories across multiple `.ink` files inside the scenario folder:

```ink
INCLUDE chapters/day1_morning.ink
INCLUDE chapters/day1_afternoon.ink
```

Both the CLI compiler (`npm run compile:ink`) and Vite/browser live compilation resolve `INCLUDE` paths automatically.
