import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import type { CompressMode } from "../lib/config"
import type { IdFormat } from "../lib/message-ids"

const root = mkdtempSync(join(tmpdir(), "dcp-default-prompts-"))
const previousEnv = {
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR,
}
process.env.XDG_DATA_HOME = join(root, "data")
process.env.XDG_CONFIG_HOME = join(root, "config")
delete process.env.OPENCODE_CONFIG_DIR
test.after(() => {
    for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    }
    rmSync(root, { recursive: true, force: true })
})

// Persistence resolves its storage path when imported, after the test home is set.
// lib/config cannot be imported at runtime under tsx (jsonc-parser ESM), so the plugin
// entry points are not loaded here; a source check below covers how they build the store.
const { Logger } = await import("../lib/logger")
const { PromptStore } = await import("../lib/prompts/store")
const { renderSystemPrompt } = await import("../lib/prompts")
const { buildCompressedBlockGuidance } = await import("../lib/prompts/extensions/nudge")
const { createSessionState } = await import("../lib/state")
const { buildProtectedToolsExtension } = await import("../lib/prompts/extensions/system")
const { renderMessagePriorityGuidance } = await import("../lib/prompts/extensions/nudge")
const { rangeFormat } = await import("../lib/prompts/extensions/tool")

const logger = new Logger(false)
const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "default-prompts")
const MODES: CompressMode[] = ["range", "message"]
const FORMATS: IdFormat[] = ["compact", "xml"]

// The user's prompt texts these defaults were taken from. Only the ID marker list of the
// system prompt adapts to the ID format, plus the deliberate edits in FORK_EDITS;
// everything else must match word for word.
function userText(name: string): string {
    return readFileSync(join(fixturesDir, `${name}.md`), "utf8").trim()
}

// The compress tool descriptions now carry the exception for obsolete content themselves,
// so the sentence that overrode their old demand is gone. "compressed range" also reads
// wrong in message mode.
const OVERRIDE_SENTENCE =
    " This overrides the demand for an exhaustive summary for that content only."
const FORK_EDITS: Record<string, [string, string][]> = {
    system: [[OVERRIDE_SENTENCE, ""]],
    "context-limit-nudge": [
        [OVERRIDE_SENTENCE, ""],
        [
            "If the compressed range includes user messages",
            "If the compressed content includes user messages",
        ],
    ],
}

function forkText(name: string): string {
    let text = userText(name)
    for (const [from, to] of FORK_EDITS[name] ?? []) {
        assert.ok(text.includes(from), `fixture lost: ${from}`)
        text = text.replace(from, to)
    }
    return text
}

const USER_MARKERS = "(such as `@4@`, `@b1@` or `<dcp-message-id>`)"
const FORMAT_MARKERS: Record<IdFormat, string> = {
    compact: "(such as `@4@`, `@b1@`, `@blocked@` or priority labels)",
    xml: "(such as `<dcp-message-id>`)",
}

// The user's context limit nudge without its block advice, which needs replaceBlockIds.
function messageModeContextLimitNudge(): string {
    const replacements: [string, string][] = [
        [
            "Compress large parts in ONE call, with several ranges if needed. Include every closed range of raw (not yet compressed) content:",
            "Compress large parts in ONE call, with many messages if needed. Include every closed raw (not yet compressed) message:",
        ],
        [
            "If little raw content is left, replace or drop large finished blocks as described above, compress what you can",
            "If little raw content is left, compress what you can",
        ],
    ]
    let text = forkText("context-limit-nudge").replace(/EXISTING COMPRESSED BLOCKS\n[^\n]*\n\n/, "")
    for (const [from, to] of replacements) {
        assert.ok(text.includes(from), `fixture lost: ${from}`)
        text = text.replace(from, to)
    }
    assert.doesNotMatch(text, /EXISTING COMPRESSED BLOCKS/)
    return text
}

function unwrap(text: string): string {
    return text
        .trim()
        .replace(/^<dcp-system-reminder>\n/, "")
        .replace(/\n<\/dcp-system-reminder>$/, "")
        .trim()
}

let workspaceCounter = 0
function newWorkspace(): string {
    const dir = join(root, `workspace-${workspaceCounter++}`)
    mkdirSync(dir, { recursive: true })
    return dir
}

function store(
    mode: CompressMode,
    format: IdFormat,
    customPrompts = false,
    workspace = newWorkspace(),
) {
    return new PromptStore(logger, workspace, customPrompts, format, mode)
}

const globalOverrides = join(root, "config", "opencode", "dcp-prompts", "overrides")

function withOverride<T>(dir: string, fileName: string, content: string, run: () => T): T {
    mkdirSync(dir, { recursive: true })
    const path = join(dir, fileName)
    writeFileSync(path, content, "utf8")
    try {
        return run()
    } finally {
        rmSync(path, { force: true })
    }
}

test("range-mode defaults carry the user's prompt wording", async (t) => {
    for (const format of FORMATS) {
        await t.test(format, () => {
            const prompts = store("range", format).getRuntimePrompts()
            const expectedSystem = forkText("system").replace(USER_MARKERS, FORMAT_MARKERS[format])

            assert.notEqual(expectedSystem, forkText("system"), "marker list must be replaced")
            assert.equal(unwrap(prompts.system), expectedSystem)
            assert.equal(unwrap(prompts.contextLimitNudge), forkText("context-limit-nudge"))
            assert.equal(unwrap(prompts.turnNudge), userText("turn-nudge"))
            assert.equal(unwrap(prompts.iterationNudge), userText("iteration-nudge"))
        })
    }
})

test("default prompt files written for overrides use the same wording", () => {
    const defaultsDir = join(root, "config", "opencode", "dcp-prompts", "defaults")
    store("range", "compact", true)

    const read = (name: string) => readFileSync(join(defaultsDir, `${name}.md`), "utf8").trim()
    assert.equal(read("system"), forkText("system").replace(USER_MARKERS, FORMAT_MARKERS.compact))
    for (const name of ["context-limit-nudge", "turn-nudge", "iteration-nudge"]) {
        assert.equal(read(name), forkText(name))
    }
})

test("system prompt ID markers follow the ID format", async (t) => {
    for (const mode of MODES) {
        await t.test(mode, () => {
            const compact = store(mode, "compact").getRuntimePrompts().system
            const xml = store(mode, "xml").getRuntimePrompts().system

            assert.match(compact, /`@4@`, `@b1@`, `@blocked@` or priority labels/)
            assert.doesNotMatch(compact, /dcp-message-id/)
            assert.match(xml, /\(such as `<dcp-message-id>`\)/)
            assert.doesNotMatch(xml, /`@4@`|`@b1@`|@blocked@/)
        })
    }
})

test("message-mode defaults never mention replaceBlockIds or block ranges", async (t) => {
    for (const format of FORMATS) {
        await t.test(format, () => {
            const prompts = store("message", format).getRuntimePrompts()
            const rendered = [
                renderSystemPrompt(prompts, "", true, true),
                prompts.compressMessage,
                prompts.contextLimitNudge,
                prompts.turnNudge,
                prompts.iterationNudge,
            ]

            for (const text of rendered) {
                assert.doesNotMatch(text, /replaceBlockIds/)
                assert.doesNotMatch(text, /startId|endId/)
                assert.doesNotMatch(text, /EXISTING COMPRESSED BLOCKS/)
                assert.doesNotMatch(text, /several ranges|closed range/)
            }

            const range = store("range", format).getRuntimePrompts()
            const expectedSystem = forkText("system")
                .replace(USER_MARKERS, FORMAT_MARKERS[format])
                .replace(/ Compressing over an existing block[^\n]*$/, "")
            assert.equal(unwrap(prompts.system), expectedSystem)
            assert.equal(unwrap(prompts.contextLimitNudge), messageModeContextLimitNudge())
            assert.equal(prompts.turnNudge, range.turnNudge)
            assert.equal(prompts.iterationNudge, range.iterationNudge)
        })
    }
})

test("range-mode compress prompts keep replaceBlockIds", () => {
    const prompts = store("range", "compact").getRuntimePrompts()
    assert.match(prompts.system, /replaceBlockIds/)
    assert.match(prompts.contextLimitNudge, /replaceBlockIds/)
    assert.match(prompts.compressRange, /replaceBlockIds/)
})

test("compress tool descriptions carry the obsolete-content exception", async (t) => {
    for (const format of FORMATS) {
        await t.test(format, () => {
            const prompts = store("range", format).getRuntimePrompts()
            for (const text of [prompts.compressRange, prompts.compressMessage]) {
                assert.match(text, /must be EXHAUSTIVE/)
                assert.ok(
                    text.includes(
                        "Obsolete content (dead ends, superseded versions, outdated tool output) gets a line or two saying what it was and why it no longer matters",
                    ),
                    text,
                )
                assert.ok(
                    text.includes(
                        "User requirements and decisions that still apply are never obsolete.",
                    ),
                    text,
                )
            }
            assert.match(
                prompts.compressRange,
                /except blocks you list in `replaceBlockIds` \(see below\)\. A missing one is appended after your summary, out of chronological order\./,
            )
        })
    }
})

test("prompts no longer contradict compressing only finished work", () => {
    const outdated = [
        /This overrides the demand/,
        /You MUST compress high-priority messages/,
        /compress all medium and high-priority messages/,
        /periodically/,
        /should be compressed right away/,
        /always compress and summarize them minimally only/,
        /must exactly match the required set/,
        /Complete technical summary replacing all content in range/,
        /If the compressed range includes user messages/,
    ]
    for (const mode of MODES) {
        for (const format of FORMATS) {
            const prompts = store(mode, format).getRuntimePrompts()
            const texts = [
                ...Object.values(prompts),
                renderMessagePriorityGuidance("high", ["@4@"]),
                rangeFormat(format),
            ]
            for (const text of texts) {
                for (const pattern of outdated) {
                    assert.doesNotMatch(text, pattern, `${mode}/${format}`)
                }
            }
        }
    }
})

test("protected tools note says that replaced blocks lose their protected outputs", () => {
    const range = buildProtectedToolsExtension(["skill", "todowrite"], "range")
    const message = buildProtectedToolsExtension(["skill", "todowrite"], "message")

    assert.match(range, /`skill`, `todowrite`/)
    assert.match(
        range,
        /so do not copy them into summaries, unless the block holding them is listed in `replaceBlockIds`: then copy what still matters\./,
    )
    assert.match(message, /Compression keeps their outputs, so do not copy them into summaries\./)
    assert.doesNotMatch(message, /replaceBlockIds/)
    assert.equal(buildProtectedToolsExtension([], "range"), "")
})

test("compressed block guidance exempts blocks listed in replaceBlockIds", async (t) => {
    for (const [format, placeholder] of [
        ["compact", "@b1@"],
        ["xml", "(bN)"],
    ] as const) {
        await t.test(format, () => {
            const state = createSessionState(format)
            state.prune.messages.activeBlockIds.add(1)
            state.prune.messages.activeBlockIds.add(3)
            const guidance = buildCompressedBlockGuidance(state)

            assert.match(guidance, format === "compact" ? /\(@b1@, @b3@\)/ : /\(b1, b3\)/)
            assert.ok(
                guidance.includes(
                    `include each required placeholder exactly once in the summary using \`${placeholder}\`, except blocks you list in \`replaceBlockIds\``,
                ),
                guidance,
            )
        })
    }
})

test("custom prompt overrides take precedence over the new defaults", async (t) => {
    await t.test("global override replaces each default in both modes", () => {
        for (const mode of MODES) {
            for (const [fileName, field] of [
                ["system.md", "system"],
                ["context-limit-nudge.md", "contextLimitNudge"],
                ["turn-nudge.md", "turnNudge"],
                ["iteration-nudge.md", "iterationNudge"],
            ] as const) {
                withOverride(globalOverrides, fileName, `Override for ${field}\n`, () => {
                    const prompts = store(mode, "compact", true).getRuntimePrompts()
                    assert.equal(
                        prompts[field],
                        `<dcp-system-reminder>\nOverride for ${field}\n</dcp-system-reminder>`,
                    )
                })
            }
        }
    })

    await t.test("project override beats the global one", () => {
        const workspace = newWorkspace()
        const projectOverrides = join(workspace, ".opencode", "dcp-prompts", "overrides")
        withOverride(globalOverrides, "turn-nudge.md", "Global turn nudge\n", () =>
            withOverride(projectOverrides, "turn-nudge.md", "Project turn nudge\n", () => {
                const prompts = store("range", "xml", true, workspace).getRuntimePrompts()
                assert.match(prompts.turnNudge, /Project turn nudge/)
                assert.doesNotMatch(prompts.turnNudge, /Global turn nudge/)
            }),
        )
    })

    await t.test("a range-mode override is used as written in message mode", () => {
        const text = "Use replaceBlockIds freely.\n"
        withOverride(globalOverrides, "context-limit-nudge.md", text, () => {
            const prompts = store("message", "compact", true).getRuntimePrompts()
            assert.match(prompts.contextLimitNudge, /Use replaceBlockIds freely\./)
        })
    })

    await t.test("overrides are ignored while customPrompts is disabled", () => {
        withOverride(globalOverrides, "system.md", "Ignored override\n", () => {
            const prompts = store("range", "compact", false).getRuntimePrompts()
            assert.doesNotMatch(prompts.system, /Ignored override/)
            assert.match(prompts.system, /WHEN TO COMPRESS/)
        })
    })
})

test("both plugin entry points pass their ID format and the compress mode to the store", () => {
    const repo = join(dirname(fileURLToPath(import.meta.url)), "..")
    for (const [file, format] of [
        ["index.ts", "xml"],
        [join("lib", "v2", "index.ts"), "compact"],
    ] as const) {
        const source = readFileSync(join(repo, file), "utf8")
        assert.match(
            source,
            new RegExp(
                `new PromptStore\\(\\s*logger,\\s*[\\w.]+,\\s*config\\.experimental\\.customPrompts,\\s*"${format}",\\s*config\\.compress\\.mode,?\\s*\\)`,
            ),
            file,
        )
    }
})
