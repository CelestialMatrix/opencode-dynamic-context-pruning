#!/usr/bin/env npx tsx

import type { CompressMode } from "../lib/config"
import { Logger } from "../lib/logger"
import type { IdFormat } from "../lib/message-ids"
import { renderSystemPrompt } from "../lib/prompts"
import { PromptStore, PROMPT_KEYS, type PromptKey, type RuntimePrompts } from "../lib/prompts/store"

function normalizePromptKey(value: string): PromptKey | null {
    const normalized = value.trim().toLowerCase()
    return PROMPT_KEYS.includes(normalized as PromptKey) ? (normalized as PromptKey) : null
}

function getPromptByKey(prompts: RuntimePrompts, key: PromptKey): string {
    switch (key) {
        case "system":
            return prompts.system
        case "compress-range":
            return prompts.compressRange
        case "compress-message":
            return prompts.compressMessage
        case "context-limit-nudge":
            return prompts.contextLimitNudge
        case "turn-nudge":
            return prompts.turnNudge
        case "iteration-nudge":
            return prompts.iterationNudge
    }
}

const args = process.argv.slice(2)
const showHelp = args.includes("-h") || args.includes("--help")

if (showHelp) {
    console.log(`
DCP Prompt Preview CLI

Usage:
  npm run dcp -- [options]

Options:
  --list                   List available prompt keys
  --show <key>             Print effective prompt text for key
  --system                 Print effective system prompt with no extensions
  --system-manual          Print system prompt with manual extension
  --system-subagent        Print system prompt with subagent extension
  --system-all             Print system prompt with both extensions
  --mode <range|message>   Compress mode for the defaults (default: range)
  --format <xml|compact>   ID format for the defaults: xml (V1) or compact (V2) (default: xml)

Prompt keys:
  system, compress-range, compress-message,
  context-limit-nudge, turn-nudge, iteration-nudge

Examples:
  npm run dcp -- --list
  npm run dcp -- --show compress-range
  npm run dcp -- --system-all
  npm run dcp -- --show context-limit-nudge --mode message --format compact
`)
    process.exit(0)
}

function optionValue<T extends string>(name: string, allowed: readonly T[], fallback: T): T {
    const index = args.indexOf(name)
    if (index < 0) return fallback
    const value = args[index + 1]
    if (!allowed.includes(value as T)) {
        console.error(`${name} must be one of: ${allowed.join(", ")}`)
        process.exit(1)
    }
    return value as T
}

const mode = optionValue<CompressMode>("--mode", ["range", "message"], "range")
const format = optionValue<IdFormat>("--format", ["xml", "compact"], "xml")

const store = new PromptStore(new Logger(false), process.cwd(), false, format, mode)
store.reload()

const runtimePrompts = store.getRuntimePrompts()

if (args.includes("--list")) {
    console.log("Available prompts:")
    for (const key of PROMPT_KEYS) {
        console.log(`- ${key}`)
    }
    process.exit(0)
}

const showIndex = args.indexOf("--show")
if (showIndex >= 0) {
    const keyArg = args[showIndex + 1]
    if (!keyArg) {
        console.error("Missing prompt key for --show")
        process.exit(1)
    }

    const key = normalizePromptKey(keyArg)
    if (!key) {
        console.error(`Unknown prompt key: ${keyArg}`)
        process.exit(1)
    }

    console.log(getPromptByKey(runtimePrompts, key))
    process.exit(0)
}

if (args.includes("--system-all")) {
    console.log(renderSystemPrompt(runtimePrompts, undefined, true, true))
    process.exit(0)
}

if (args.includes("--system-manual")) {
    console.log(renderSystemPrompt(runtimePrompts, undefined, true))
    process.exit(0)
}

if (args.includes("--system-subagent")) {
    console.log(renderSystemPrompt(runtimePrompts, undefined, false, true))
    process.exit(0)
}

console.log(renderSystemPrompt(runtimePrompts))
