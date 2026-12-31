# Dynamic Context Pruning (CelestialMatrix fork)

Automatically reduces token usage in OpenCode by managing conversation context.

> **This is the CelestialMatrix fork of DCP, not the original.** It is based on upstream release [v3.2.2](https://github.com/Tarquinen/opencode-dynamic-context-pruning/releases/tag/v3.2.2) of [Dynamic Context Pruning](https://github.com/Tarquinen/opencode-dynamic-context-pruning) by Tarquinen and contributors, who wrote almost all of it. CelestialMatrix has modified it since 27 November 2026. The license is unchanged: AGPL-3.0-or-later.

![DCP in action](assets/images/dcp-demo9.png)

## What This Fork Changes

- **Replace old summaries:** in `range` mode, the model can list earlier compressed blocks in `replaceBlockIds`. Its new summary then replaces their text instead of carrying it along. See [Replacing earlier summaries](#replacing-earlier-summaries).
- **Different defaults:** eight settings have new defaults, such as context limits as percentages of the model's context window and DCP in subagent sessions. See [Changed defaults](#changed-defaults), which also shows how to get the upstream values back.
- **Subagent results are optional:** `compress.protectSubagentResults` decides whether complete subagent outputs are appended to summaries. This fork's default is `false`; `true` is the upstream behavior.
- **Different default prompts:** the `system`, `context-limit-nudge`, `turn-nudge` and `iteration-nudge` prompts are rewritten. The model is told to compress only finished work, routine reminders say that they are optional, and the context limit reminder asks for one large compression that also replaces or drops finished old summaries. The `compress-range` and `compress-message` tool descriptions keep the upstream text with these changes: obsolete content (dead ends, superseded versions, outdated tool output) gets a line or two instead of an exhaustive record, while requirements and decisions that still apply are never obsolete; high-priority messages and general cleanup are limited to finished work; and `compress-range` explains `replaceBlockIds` and says that a missing block placeholder is appended after the summary. The note on protected tools says that replacing a block drops its protected outputs. In `message` mode, the prompts leave out everything about `replaceBlockIds`. See [Prompt overrides](#prompt-overrides) for how to get the upstream wording back.
- **Installed from Git:** the compiled `dist/` is committed, so OpenCode loads the plugin without a build step. This fork has no npm release; the npm package `@tarquinen/opencode-dcp` is the original.
- **`compile` instead of `build`:** the build script is renamed and the npm workspace is removed. Either one would make npm prepare the package during a Git install, which fails inside OpenCode.

Because of the different default prompts and settings, the model decides differently when and how much to compress than with upstream v3.2.2, even if it never uses `replaceBlockIds`. With the upstream prompts restored as overrides and the upstream values from [Changed defaults](#changed-defaults) set in your configuration, compression works as in upstream v3.2.2 as long as the model never uses `replaceBlockIds`. The model still sees some fork text that cannot be overridden: the note on protected tools, the message priority guidance appended to reminders in `message` mode, and in `range` mode the tool format (its `summary` comment and the `replaceBlockIds` field) and the compressed block guidance appended to reminders.

## Installation

These steps are for OpenCode V2. Add the fork to `plugins` in your `opencode.json`, for example the global one in `~/.config/opencode/`:

```jsonc
{
    "plugins": ["github:CelestialMatrix/opencode-dynamic-context-pruning#master"],
}
```

Or let the OpenCode CLI add it to your global config:

```bash
opencode plugin add 'github:CelestialMatrix/opencode-dynamic-context-pruning#master'
```

If the original is already installed, replace its entry instead of adding a second one. Both use the plugin ID `opencode-dcp`.

The code still supports OpenCode V1 (1.18.29 or newer), but installing this fork from Git has not been tested there. For V1, use a local checkout as described in [CONTRIBUTING.md](CONTRIBUTING.md#local-installation).

### Updating

`#master` names a Git branch. According to the [OpenCode plugin documentation](https://opencode.ai/docs/plugins/), OpenCode V2 checks such plugins at startup and every 24 hours, then installs and reloads a newer version by itself. To update at once, run:

```bash
opencode plugin update 'github:CelestialMatrix/opencode-dynamic-context-pruning#master'
```

To stay on one version, use a complete commit hash instead of `master`.

DCP's own `autoUpdate` setting does not update this fork. It only applies to npm installs on OpenCode V1.

### Going back to the original

Replace the fork's entry in `plugins` with the original package:

```jsonc
{
    "plugins": ["@tarquinen/opencode-dcp@latest"],
}
```

Then remove `compress.protectSubagentResults` from your `dcp.jsonc`, because the original reports it as an unknown key. If you use [prompt overrides](#prompt-overrides), also remove any mention of `replaceBlockIds` from them. The rest of your configuration works with both. The original uses its own defaults, listed in [Changed defaults](#changed-defaults); to keep this fork's values, set them explicitly.

## About the Original Project

DCP is developed at [Tarquinen/opencode-dynamic-context-pruning](https://github.com/Tarquinen/opencode-dynamic-context-pruning). According to the original README, its development has slowed because most new context-management work has moved to [Sleev](https://sleev.ai), which it recommends to new users.

To support the original author, you can [donate on Ko-fi](https://ko-fi.com/dansmolsky). Donations go to the author of DCP, not to this fork.

## How It Works

DCP reduces context size through a compress tool and automatic cleanup. Pruning does not modify your session history: DCP replaces pruned content with placeholders before sending requests to your LLM. The only text it edits is new replies, where it removes DCP tags, which models sometimes copy. On OpenCode V1 it removes them anywhere in the reply. On V2 it removes them only at the end, and only for providers that use the OpenAI Responses API.

### Compress

Compress is a tool exposed to your model that replaces closed, stale conversation content with high-fidelity technical summaries. You can think of this as a much smarter version of Opencode's compaction process. Instead of triggering statically when your session reaches its maximum context and on the entire coding session, Compress allows the model to pick when to activate based on task completion, and to only compress the specific messages that are no longer needed verbatim.

DCP supports two compression modes:

- `range` mode compresses contiguous spans of conversation into one or more summaries.
- `message` mode (experimental) compresses individual raw messages independently, letting the model manage context much more surgically.

In `range` mode, when a new compression overlaps an earlier one, the earlier summary is nested inside the new one so information is preserved through layers of compression rather than diluted away. In both modes, protected tool outputs (such as skills) and outputs for protected file patterns are appended to compression summaries. This fork adds two exceptions: replaced blocks do not get their protected tool and file pattern outputs back, and subagent outputs are left out unless `protectSubagentResults` is `true`. You can also enable `protectUserMessages` to preserve your messages verbatim during compression, though note that large prompts (e.g. copy-pasting log files in the prompt) will then never be compressed away.

#### Replacing earlier summaries

This is an addition of this fork. By default, the text of an earlier summary stays inside the new one, so compressing over it frees nothing from that block. In `range` mode, the model can list such blocks in `replaceBlockIds`, and its new summary replaces their text. To drop a block that is no longer needed, it uses the block as both `startId` and `endId` and writes a one-line summary.

- With `protectUserMessages` or `protectTags` enabled, the protected user messages or `<protect>` text from replaced blocks are attached again.
- Protected tool outputs and outputs for protected file patterns from replaced blocks are not attached again.
- On OpenCode V2, `/dcp decompress <n>` with the number of the new block restores the blocks it replaced.

### Deduplication

Identifies repeated tool calls (same tool, same arguments) and keeps only the most recent output. Recalculated when the compress tool runs, so prompt cache is only impacted alongside compression.

### Purge Errors

Prunes inputs from errored tool calls after a configurable number of turns. Error messages are preserved; only the potentially large input content is removed. Recalculated on compress tool use.

## Configuration

DCP uses its own config file, searched in order:

1. Global: `~/.config/opencode/dcp.jsonc` (or `dcp.json`), created automatically on first run
2. Custom config directory: `$OPENCODE_CONFIG_DIR/dcp.jsonc` (or `dcp.json`), if `OPENCODE_CONFIG_DIR` is set
3. Project: `.opencode/dcp.jsonc` (or `dcp.json`) in your project's `.opencode` directory

Each level overrides the previous, so project settings take priority over global. `protectedTools` and `protectedFilePatterns` lists are combined instead of replaced. Restart OpenCode after making config changes.

The file that DCP creates on first run points to this fork's schema. DCP does not change an existing file: if yours was created by the original, its `$schema` line points to the upstream schema, which does not know `compress.protectSubagentResults` and shows upstream's defaults. Replace it with the `$schema` line shown below.

> [!NOTE]
> `compress.maxContextLimit` and `compress.minContextLimit` default to percentages of the model's context window. If OpenCode does not report the window size of a model, a percentage counts as 100000 tokens for the maximum and 50000 tokens for the minimum, upstream's defaults. For such models, set token numbers in `compress.modelMaxLimits` and `compress.modelMinLimits`.

> [!IMPORTANT]
> Defaults are applied automatically. Expand this if you want to review or override settings.

<details>
<summary><strong>Default Configuration</strong> (click to expand)</summary>

```jsonc
{
    "$schema": "https://raw.githubusercontent.com/CelestialMatrix/opencode-dynamic-context-pruning/master/dcp.schema.json",
    // Enable or disable the plugin
    "enabled": true,
    // Only for npm installs of the original DCP on OpenCode V1.
    // Has no effect on this fork, which is installed from Git
    "autoUpdate": true,
    // Enable debug logging to ~/.config/opencode/logs/dcp/
    "debug": false,
    // Notification display: "off", "minimal", or "detailed"
    "pruneNotification": "detailed",
    // Notification type: "chat" (in-conversation) or "toast" (system toast)
    "pruneNotificationType": "chat",
    // Slash commands configuration
    "commands": {
        "enabled": true,
        // Additional tools to protect from pruning via commands (e.g., /dcp sweep)
        "protectedTools": [],
    },
    // Manual mode: disables autonomous context management,
    // tools only run when explicitly triggered via /dcp commands
    "manualMode": {
        "enabled": false,
        // When true, automatic cleanup (deduplication, purgeErrors)
        // still runs even in manual mode
        "automaticStrategies": true,
    },
    // Protect from pruning for <turns> message turns past tool invocation
    "turnProtection": {
        "enabled": false,
        "turns": 4,
    },
    // Experimental settings
    "experimental": {
        // Allow DCP processing in subagent sessions
        "allowSubAgents": true,
        // Enable user-editable prompt overrides under dcp-prompts directories
        // When false (default), prompt override files/directories are ignored
        "customPrompts": false,
    },
    // Protect file operations from pruning via glob patterns
    // Patterns match the file path of a tool call (e.g. read/write/edit/patch)
    "protectedFilePatterns": [],
    // Unified context compression tool and behavior settings
    "compress": {
        // Compression mode: "range" (compress spans into block summaries)
        // or experimental "message" (compress individual raw messages)
        "mode": "range",
        // Permission mode: "allow" (no prompt), "ask" (prompt), "deny" (tool not registered)
        // On OpenCode V2, "ask" needs version 2.0.29 or newer
        "permission": "allow",
        // Show compression content in a chat notification
        "showCompression": false,
        // Let active summary tokens extend the effective maxContextLimit
        "summaryBuffer": false,
        // Soft upper threshold: above this, DCP keeps injecting strong
        // compression nudges (based on nudgeFrequency), so compression is
        // much more likely. Accepts: number or "X%" of model context window.
        // If the window size is unknown, a percentage counts as 100000 tokens
        "maxContextLimit": "80%",
        // Soft lower threshold for reminder nudges: below this, turn/iteration
        // reminders are off (compression less likely). At/above this, reminders
        // are on. Accepts: number or "X%" of model context window.
        // If the window size is unknown, a percentage counts as 50000 tokens
        "minContextLimit": "30%",
        // Optional per-model override for maxContextLimit by providerID/modelID.
        // If present, this wins over the global maxContextLimit.
        // Accepts: number or "X%".
        // Example:
        // "modelMaxLimits": {
        //     "provider/model": "80%"
        // },
        // Optional per-model override for minContextLimit.
        // If present, this wins over the global minContextLimit.
        // "modelMinLimits": {
        //     "provider/model": "25%"
        // },
        // How often the context-limit nudge fires (1 = every fetch, 10 = every 10th)
        "nudgeFrequency": 10,
        // Start adding compression reminders after this many
        // messages have happened since the last user message
        "iterationNudgeThreshold": 40,
        // Controls how likely compression is after user messages
        // ("strong" = more likely, "soft" = less likely)
        "nudgeForce": "soft",
        // Tool names whose completed outputs are appended to the compression
        "protectedTools": [],
        // Preserve text wrapped in <protect>...</protect> when compressed
        "protectTags": true,
        // Preserve your messages during compression.
        // Warning: large copy-pasted prompts will never be compressed away
        "protectUserMessages": false,
        // Fork option: append completed subagent outputs verbatim to summaries,
        // as upstream always does. false summarizes them like any other tool output
        "protectSubagentResults": false,
    },
    // Automatic pruning strategies
    "strategies": {
        // Remove duplicate tool calls (same tool with same arguments)
        "deduplication": {
            "enabled": true,
            // Additional tools to protect from pruning
            "protectedTools": [],
        },
        // Prune tool inputs for errored tools after X turns
        "purgeErrors": {
            "enabled": true,
            // Number of turns before errored tool inputs are pruned
            "turns": 4,
            // Additional tools to protect from pruning
            "protectedTools": [],
        },
    },
}
```

</details>

### Changed defaults

These defaults differ from upstream v3.2.2. Values you set in a configuration file always win over the defaults.

| Setting                            | This fork | Upstream v3.2.2 | Effect of the fork's default                                                                                              |
| ---------------------------------- | --------- | --------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `compress.maxContextLimit`         | `"80%"`   | `100000`        | The mandatory context limit reminder starts at 80 % of the context window.                                                |
| `compress.minContextLimit`         | `"30%"`   | `50000`         | Optional reminders start at 30 % of the context window.                                                                   |
| `compress.nudgeFrequency`          | `10`      | `5`             | Reminders repeat at most every 10 messages instead of 5: above the maximum, and during long runs.                         |
| `compress.iterationNudgeThreshold` | `40`      | `15`            | Optional reminders start 40 messages after your last message, not 15.                                                     |
| `compress.summaryBuffer`           | `false`   | `true`          | Summaries count fully toward the maximum instead of raising it.                                                           |
| `compress.protectTags`             | `true`    | `false`         | Text in `<protect>...</protect>` in your messages is kept verbatim in summaries.                                          |
| `compress.protectSubagentResults`  | `false`   | `true`          | Subagent outputs are summarized instead of appended in full.                                                              |
| `experimental.allowSubAgents`      | `true`    | `false`         | DCP also works in subagent sessions, and subagent results in the parent session show the subagent's complete final reply. |

Upstream has no `protectSubagentResults` setting; it always behaves as `true`. A percentage limit needs the model's context window size; when OpenCode does not report it, the fork counts `"80%"` as 100000 tokens and `"30%"` as 50000 tokens.

To get upstream's behavior back, add these values to your `dcp.jsonc`, or only the ones you want:

```jsonc
{
    "compress": {
        "maxContextLimit": 100000,
        "minContextLimit": 50000,
        "nudgeFrequency": 5,
        "iterationNudgeThreshold": 15,
        "summaryBuffer": true,
        "protectTags": false,
        "protectSubagentResults": true,
    },
    "experimental": {
        "allowSubAgents": false,
    },
}
```

The default prompts differ as well; see [Prompt overrides](#prompt-overrides).

### Commands

DCP provides a TUI panel and a slash command:

- `/dcp` — Opens the DCP panel with context, stats, and manual-mode controls.
- `/dcp-compress [focus]` — Asks the model to run one compression pass. Optional focus text directs what content to compress, following the active `compress.mode`.

On OpenCode V2, `/dcp` also accepts the subcommands `context`, `stats`, `sweep`, `manual`, `compress`, `decompress <n>`, and `recompress <n>`.

> [!NOTE]
> On OpenCode V2, DCP cannot show text replies or notifications yet. `/dcp context` and `/dcp stats` show nothing, so use the panel instead. The other subcommands work without a visible reply, and `pruneNotification`, `pruneNotificationType`, and `showCompression` have no visible effect. With `debug` set to `true`, the replies are written to the DCP log, including the list of blocks from `/dcp decompress` without a number.

### Prompt Overrides

DCP exposes the following editable prompts:

- `system`
- `compress-range`
- `compress-message`
- `context-limit-nudge`
- `turn-nudge`
- `iteration-nudge`

This feature is disabled by default. Set `experimental.customPrompts` to `true` in your DCP config to activate it.

When enabled, managed defaults are written to `~/.config/opencode/dcp-prompts/defaults/` as plain-text prompt files. A single `README.md` in that directory explains each prompt and how to create overrides.

To customize a prompt, add a plain-text file with the same name, such as `system.md`, to one of these directories. The first match wins:

1. `.opencode/dcp-prompts/overrides/` in your project
2. `$OPENCODE_CONFIG_DIR/dcp-prompts/overrides/`, if `OPENCODE_CONFIG_DIR` is set
3. `~/.config/opencode/dcp-prompts/overrides/`

Message and block IDs look different on OpenCode V1 and V2, so an override must use the format of the version it runs on.

To reset an override, delete the matching file from your overrides directory.

All six default prompts of this fork differ from upstream. To get the upstream wording back, take the text of these prompts from upstream's [`lib/prompts/` at v3.2.2](https://github.com/Tarquinen/opencode-dynamic-context-pruning/tree/v3.2.2/lib/prompts) and save each as an override with the matching file name, such as `turn-nudge.md`. Copy only the text inside the template string, write each escaped backtick `` \` `` as a plain `` ` ``, and leave out the `<dcp-system-reminder>` tags. Upstream's `system` prompt inserts the message ID markers for the ID format through `${markers}`. Replace that placeholder with the line for your OpenCode version:

```text
V2: `@4@`, `@b1@`, `@blocked@`, priority labels
V1: `<dcp-message-id>`
```

Upstream's `compress-range` and `compress-message` prompts choose their ID examples with `${...}` expressions, such as `${compact ? "@b2@" : "(b2)"}`, and with constants such as `${placeholder}` that are defined at the top of the file. Replace each expression and constant with its value for your version: the `compact` value on V2, the other value on V1. With an upstream `compress-range` override, the model is no longer told how to use `replaceBlockIds`, although the field stays available.

### Protected Tools

Each `protectedTools` array adds to the defaults of its own section:

- `commands.protectedTools` protects tool outputs from `/dcp sweep`. Defaults: `task`, `skill`, `todowrite`, `todoread`, `compress`, `batch`, `plan_enter`, `plan_exit`, `write`, `edit`.
- `compress.protectedTools` appends the outputs of these tools to the compressed summary. Defaults: `task`, `skill`, `todowrite`, `todoread`. In this fork, `task` only applies while `compress.protectSubagentResults` is `true`.
- `strategies.deduplication.protectedTools` and `strategies.purgeErrors.protectedTools` exclude tools from these strategies. They are empty by default.

On OpenCode V2, an entry for `task` also covers `subagent`, `bash` also covers `shell`, and `apply_patch` also covers `patch`.

In this fork, unless `compress.protectSubagentResults` is `true`, `task` and `subagent` are removed from `compress.protectedTools`, even if you listed them yourself. Wildcard entries that match them still apply.

## Impact on Prompt Caching

LLM providers cache prompts based on exact prefix matching. When DCP prunes content, it changes messages, which invalidates cached prefixes from that point forward.

**Trade-off:** Pruning reduces context size but can increase cache misses. The cost
balance depends on your conversation, compression frequency, and provider pricing.

**No impact for:**

- **Request-based billing** — Some providers charge per request, not tokens.
- **Uniform token pricing** — Providers that bill cached and uncached tokens at the same rate.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, local installation, testing with the V1/V2 sandbox, and the rules for the committed `dist/`.

This repository has no issue tracker. Please report a problem to the original project only if it also occurs with the original package.

## License

AGPL-3.0-or-later, the same as the original. See [LICENSE](LICENSE).
