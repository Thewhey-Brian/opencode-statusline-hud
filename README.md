# opencode-statusline-hud

A btop-inspired, multi-row statusline HUD for the [OpenCode](https://opencode.ai) V2 terminal UI. It is the OpenCode sibling of [claude-statusline-hud](https://github.com/Thewhey-Brian/claude-statusline-hud) and [codex-statusline-hud](https://github.com/Thewhey-Brian/codex-statusline-hud). It works on macOS and Linux and with any provider or model OpenCode can run.

![License](https://img.shields.io/badge/license-MIT-blue)
![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey)
![OpenCode](https://img.shields.io/badge/OpenCode-V2-black)

## Preview

![Full preset](assets/preview-full.png)
*Full preset (default): model and provider, folder, git branch and diff, context, prompt cache, cost, time, tokens, steps*

![Vitals preset](assets/preview-vitals.png)
*Vitals preset: adds CPU, memory, free disk, battery and load*

### Presets

<details>
<summary><b>minimal</b>: 1 row</summary>

```
[Claude Opus 5.5 · anthropic]  │  ~/code/my-app  │  ⎇ main +7 -2
```
</details>

<details>
<summary><b>essential</b>: 2 rows</summary>

```
[Claude Opus 5.5 · anthropic]  │  ~/code/my-app  │  ⎇ main +7 -2
Ctx ███░░░░░░░░░ 214k/1M 21%  │  Cache 92% warm 4m  │  ● working · 2 subagents · 1 shell
```
</details>

<details open>
<summary><b>full</b>: 3 rows (default)</summary>

```
[Claude Opus 5.5 · anthropic]  │  ~/code/my-app  │  ⎇ main +7 -2
Ctx ███░░░░░░░░░ 214k/1M 21%  │  Cache 92% warm 4m  │  ● working · 2 subagents
Cost $1.84  │  Time 1h12m  │  Tok in 3.1M out 41k think 18k  │  Steps 87
```
</details>

<details>
<summary><b>vitals</b>: 4 rows</summary>

```
[Claude Opus 5.5 · anthropic]  │  ~/code/my-app  │  ⎇ main +7 -2
Ctx ███░░░░░░░░░ 214k/1M 21%  │  Cache 92% warm 4m  │  ● working · 2 subagents
Cost $1.84  │  Time 1h12m  │  Tok in 3.1M out 41k think 18k  │  Steps 87
CPU █░░░░░ 26%  │  Mem █████░ 14G/16G  │  Disk 66G free  │  ⚡100%  │  Load 6.5
```
</details>

Rows 2 and 3 appear once a session exists. On the home screen the HUD shows row 1 only.

## Install

Requires OpenCode V2 (`@opencode/cli` 2.x). V1 plugins and V2 plugins are not compatible.

```bash
opencode plugin add git+https://github.com/Thewhey-Brian/opencode-statusline-hud.git
```

This adds the plugin to your global `opencode.jsonc`. Start `opencode` and the HUD replaces the built-in prompt footer.

### Update

OpenCode caches a plugin installed from git and does not pull new commits by itself (`opencode plugin update` only covers npm packages). To get the latest version, delete the cached copy and restart OpenCode, which installs it again:

```bash
rm -r ~/.cache/opencode/npm/git-opencode-statusline-hud-*
opencode service restart
```

### Uninstall

```bash
opencode plugin remove git+https://github.com/Thewhey-Brian/opencode-statusline-hud.git
```

### Alternative: local copy

Clone the repository into OpenCode's plugin folder. OpenCode loads every folder in `~/.config/opencode/plugins/` automatically.

```bash
git clone https://github.com/Thewhey-Brian/opencode-statusline-hud.git \
  ~/.config/opencode/plugins/opencode-statusline-hud
```

Use either the package install or the local copy, not both, or two HUDs will compete for the footer.

## Presets

| Preset | Rows | Shows |
|---|---|---|
| `minimal` | 1 | model and provider, folder, git branch, lines added and removed |
| `essential` | 2 | + context bar, prompt-cache hit rate and warm time, live work |
| `full` (default) | 3 | + session cost, elapsed time, cumulative tokens, steps |
| `vitals` | 4 | + CPU, memory, free disk, battery, load average |

### Switch preset

```text
/hud            cycle minimal → essential → full → vitals
/hud vitals     pick one by name
```

The choice is saved and survives restarts. `/hud` is also in the command palette as **HUD: switch preset**.

The starting preset is chosen in this order:

1. Environment variable for one run: `OPENCODE_HUD_PRESET=vitals opencode`
2. Plugin option `preset` (see below)
3. The last choice made with `/hud`
4. `full`

The `preset` option is set in `cli.json`; see Options.

### Options

The HUD is a terminal-UI plugin, so its options go in OpenCode's TUI config, `~/.config/opencode/cli.json` (create it if missing), not in `opencode.jsonc`:

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": [
    {
      "package": "git+https://github.com/Thewhey-Brian/opencode-statusline-hud.git",
      "options": { "preset": "essential", "slot": "after" }
    }
  ]
}
```

| Option | Values | Default | Effect |
|---|---|---|---|
| `preset` | `minimal`, `essential`, `full`, `vitals` | saved choice | starting preset |
| `slot` | `replace`, `after`, `before` | `replace` | `replace` takes over the built-in prompt footer. `after` / `before` keeps the built-in footer (token count, cost, `ctrl+p commands` hint) and puts the HUD to its right or left. |

## What each metric means

### Row 1: identity and location

| Segment | Meaning |
|---|---|
| `[Model · provider]` | Display name of the model that answered last (or the selected model before the first reply), and its provider ID |
| folder | Session folder, with `~` for home and long paths shortened to `/…/parent/name` |
| `⎇ branch +a -d` | Current git branch, plus lines added and removed in uncommitted changes (refreshed at most every 30 s) |

### Row 2: context and live work

| Segment | Meaning |
|---|---|
| `Ctx` bar | Tokens in the model's context after the last step (input + output + reasoning + cache read and write), measured against the model's context limit. Usage resets after a compaction. Turns yellow at 40% and red at 70%. |
| `Cache` | Share of the last prompt served from the provider's prompt cache, and the time left before the cache goes cold (5-minute TTL from the last reply) |
| `● working · N subagents · N shells` | Shown while the session is running, with running subagent sessions and background shells |

### Row 3: session stats

| Segment | Meaning |
|---|---|
| `Cost` | Session cost as OpenCode computes it from the model's prices. Turns yellow at $1 and red at $5. |
| `Time` | Time since the session was created |
| `Tok` | Cumulative input (including cache), output and reasoning tokens over all steps |
| `Steps` | Number of assistant steps |

### Row 4: system vitals (btop-style)

| Segment | macOS | Linux |
|---|---|---|
| `CPU` | All-core utilisation from CPU time deltas | same |
| `Mem` | App + wired + compressed memory, the "Memory Used" figure Activity Monitor shows (`vm_stat`) | total − `MemAvailable` (`/proc/meminfo`), as `free` and btop report |
| `Disk` | Free space on `/` | same |
| battery | `pmset -g batt`, ⚡ while charging | `/sys/class/power_supply/BAT*`, hidden on machines without a battery |
| `Load` | 1-minute load average, yellow above the core count | same |

Vitals are sampled every 5 seconds, and only while the `vitals` preset is active.

## Performance

- Session numbers come from OpenCode's live session store, so drawing them costs no extra requests.
- Git diff counts use OpenCode's own VCS API and are asked for at most every 30 seconds.
- System vitals use Node's `os` module plus one short `vm_stat` call on macOS. Battery is read every 30 seconds.
- Nothing is sampled for presets that do not show it.

## Requirements

- OpenCode V2 (`@opencode/cli` 2.4 or newer)
- macOS or Linux. On other systems the HUD works but memory falls back to Node's figure and battery is hidden.

## File structure

```
opencode-statusline-hud/
├── index.ts          # server entry (empty; OpenCode pairs it with the TUI entry)
├── tui.tsx           # the HUD: presets, rows, /hud command, footer slot
├── package.json      # exports "." and "./tui"
├── tsconfig.json     # for `npm run typecheck`
├── assets/           # preview images
└── LICENSE
```

## Contributing

1. Fork the repository
2. Test locally: clone it into `~/.config/opencode/plugins/` and start `opencode`
3. Type-check: `npm install && npm run typecheck`
4. Try every preset with `/hud`
5. Submit a PR

## Credits

The context and prompt-cache logic is adapted from [opencode-plugin-statusline](https://github.com/Zorato/opencode-plugin-statusline) by Zorato (MIT). See [LICENSE](LICENSE).

## License

MIT
