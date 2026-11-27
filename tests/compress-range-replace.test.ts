import assert from "node:assert/strict"
import test from "node:test"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { mkdirSync } from "node:fs"
import { createCompressRangeTool } from "../lib/compress/range"
import { handleDecompressCommand } from "../lib/commands/decompress"
import { handleRecompressCommand } from "../lib/commands/recompress"
import { createSessionState, type SessionState, type WithParts } from "../lib/state"
import { loadPruneMessagesState, serializePruneMessagesState } from "../lib/state/utils"
import { rangePrompt } from "../lib/prompts/compress-range"
import { rangeFormat } from "../lib/prompts/extensions/tool"
import type { PluginConfig } from "../lib/config"
import { Logger } from "../lib/logger"

const testDataHome = join(tmpdir(), `opencode-dcp-replace-tests-${process.pid}`)
const testConfigHome = join(tmpdir(), `opencode-dcp-replace-config-tests-${process.pid}`)

process.env.XDG_DATA_HOME = testDataHome
process.env.XDG_CONFIG_HOME = testConfigHome

mkdirSync(testDataHome, { recursive: true })
mkdirSync(testConfigHome, { recursive: true })

function buildConfig(): PluginConfig {
    return {
        enabled: true,
        debug: false,
        pruneNotification: "off",
        pruneNotificationType: "chat",
        commands: { enabled: true, protectedTools: [] },
        manualMode: { enabled: false, automaticStrategies: true },
        turnProtection: { enabled: false, turns: 4 },
        experimental: { allowSubAgents: true, customPrompts: false },
        protectedFilePatterns: [],
        compress: {
            mode: "range",
            permission: "allow",
            showCompression: false,
            maxContextLimit: 150000,
            minContextLimit: 50000,
            nudgeFrequency: 5,
            iterationNudgeThreshold: 15,
            nudgeForce: "soft",
            protectedTools: [],
            protectTags: false,
            protectUserMessages: false,
        },
        strategies: {
            deduplication: { enabled: true, protectedTools: [] },
            purgeErrors: { enabled: true, turns: 4, protectedTools: [] },
        },
    }
}

function textPart(messageID: string, sessionID: string, id: string, text: string) {
    return { id, messageID, sessionID, type: "text" as const, text }
}

function message(
    sessionID: string,
    id: string,
    role: "user" | "assistant",
    text: string,
    created: number,
): WithParts {
    const info =
        role === "user"
            ? {
                  id,
                  role,
                  sessionID,
                  agent: "assistant",
                  model: { providerID: "anthropic", modelID: "claude-test" },
                  time: { created },
              }
            : { id, role, sessionID, agent: "assistant", time: { created } }
    return {
        info: info as WithParts["info"],
        parts: [textPart(id, sessionID, `${id}-part`, text)],
    }
}

function toolMessage(
    sessionID: string,
    id: string,
    toolName: string,
    output: string,
    created: number,
): WithParts {
    return {
        info: {
            id,
            role: "assistant",
            sessionID,
            agent: "assistant",
            time: { created },
        } as WithParts["info"],
        parts: [
            {
                id: `${id}-tool`,
                messageID: id,
                sessionID,
                type: "tool",
                tool: toolName,
                callID: `${id}-call`,
                state: {
                    status: "completed",
                    input: {},
                    output,
                    title: toolName,
                    metadata: {},
                    time: { start: created, end: created },
                },
            } as any,
        ],
    }
}

// m0001..m0006 for a fresh state.
function buildMessages(sessionID: string): WithParts[] {
    return [
        message(
            sessionID,
            "msg-1",
            "user",
            "Explore the old parser. <protect>Never touch the vendored lexer.</protect>",
            1,
        ),
        message(sessionID, "msg-2", "assistant", "Explored the old parser in detail.", 2),
        message(sessionID, "msg-3", "user", "Try approach A.", 3),
        message(sessionID, "msg-4", "assistant", "Approach A failed.", 4),
        message(sessionID, "msg-5", "user", "Now implement approach B.", 5),
        message(sessionID, "msg-6", "assistant", "Approach B is implemented.", 6),
    ]
}

interface Harness {
    sessionID: string
    rawMessages: WithParts[]
    state: SessionState
    logger: Logger
    client: any
    ignoredMessages: string[]
    compress(args: any): Promise<string>
}

function createHarness(
    options: {
        config?: PluginConfig
        parentID?: string | null
        messages?: (sessionID: string) => WithParts[]
    } = {},
): Harness {
    const sessionID = `ses_replace_${Math.random().toString(36).slice(2)}`
    const rawMessages = (options.messages ?? buildMessages)(sessionID)
    const state = createSessionState()
    const logger = new Logger(false)
    const ignoredMessages: string[] = []
    const client = {
        session: {
            messages: async () => ({ data: rawMessages }),
            get: async () => ({ data: { parentID: options.parentID ?? null } }),
            prompt: async ({ body }: { body: { parts: Array<{ text: string }> } }) => {
                ignoredMessages.push(body.parts[0]?.text || "")
            },
        },
    }
    const tool = createCompressRangeTool({
        client,
        state,
        logger,
        config: options.config ?? buildConfig(),
        prompts: {
            reload() {},
            getRuntimePrompts() {
                return { compressRange: "", compressMessage: "" }
            },
        },
    } as any)

    let callCount = 0
    return {
        sessionID,
        rawMessages,
        state,
        logger,
        client,
        ignoredMessages,
        async compress(args: any) {
            callCount++
            const messageID = `msg-compress-${callCount}`
            try {
                return await tool.execute(args, {
                    ask: async () => {},
                    metadata: () => {},
                    sessionID,
                    messageID,
                })
            } finally {
                // The compress call's own assistant message is the block origin;
                // without it, later syncs deactivate the block.
                rawMessages.push(
                    message(
                        sessionID,
                        messageID,
                        "assistant",
                        "compress tool output",
                        rawMessages.length + 1,
                    ),
                )
            }
        },
    }
}

const OLD_TEXT = "Long detailed record of the old parser exploration and approach A."

async function createFirstBlock(h: Harness): Promise<void> {
    await h.compress({
        topic: "Old parser work",
        content: [
            {
                startId: "m0001",
                endId: "m0004",
                summary: `${OLD_TEXT} ${"Further verbose exploration detail. ".repeat(40)}`,
            },
        ],
    })
    assert.equal(h.state.prune.messages.blocksById.get(1)?.active, true)
}

function block(h: Harness, id: number) {
    const found = h.state.prune.messages.blocksById.get(id)
    assert.ok(found, `block ${id} exists`)
    return found
}

test("default: compressing over a block keeps its old summary (unchanged behaviour)", async () => {
    const h = createHarness()
    await createFirstBlock(h)

    const result = await h.compress({
        topic: "Parser and B",
        content: [{ startId: "b1", endId: "m0006", summary: "Implemented approach B." }],
    })

    assert.equal(result, "Compressed 6 messages into [Compressed conversation section].")
    const b2 = block(h, 2)
    assert.match(b2.summary, new RegExp(OLD_TEXT))
    assert.deepEqual(b2.consumedBlockIds, [1])
    assert.equal(b2.replacedBlockIds, undefined)
    assert.equal("replacedBlockIds" in b2, false)
    assert.equal(block(h, 1).active, false)
})

test("default: an omitted placeholder still appends the old summary", async () => {
    const h = createHarness()
    await createFirstBlock(h)

    await h.compress({
        topic: "Parser and B",
        content: [{ startId: "m0001", endId: "m0006", summary: "Implemented approach B." }],
    })

    const b2 = block(h, 2)
    assert.match(b2.summary, /previously compressed summaries were also part/)
    assert.match(b2.summary, new RegExp(OLD_TEXT))
    assert.equal(b2.replacedBlockIds, undefined)
})

test("replace: start boundary block's old text is replaced by the new summary", async () => {
    const h = createHarness()
    await createFirstBlock(h)
    const oldTokens = block(h, 1).summaryTokens

    const result = await h.compress({
        topic: "Parser and B",
        content: [
            {
                startId: "b1",
                endId: "m0006",
                summary: "Old parser explored; approach A failed. Implemented approach B.",
                replaceBlockIds: ["b1"],
            },
        ],
    })

    const b1 = block(h, 1)
    const b2 = block(h, 2)
    assert.doesNotMatch(b2.summary, new RegExp(OLD_TEXT))
    assert.match(b2.summary, /Implemented approach B\./)
    assert.deepEqual(b2.consumedBlockIds, [1])
    assert.deepEqual(b2.replacedBlockIds, [1])
    assert.equal(b1.active, false)
    assert.equal(b1.deactivatedByBlockId, 2)
    assert.ok(b1.parentBlockIds.includes(2))
    // The old block keeps its stored text so that decompress can restore it.
    assert.match(b1.summary, new RegExp(OLD_TEXT))
    // Coverage: every message of the replaced block stays compressed under b2.
    for (const id of ["msg-1", "msg-2", "msg-3", "msg-4", "msg-5", "msg-6"]) {
        assert.ok(b2.effectiveMessageIds.includes(id), `${id} covered by b2`)
        assert.deepEqual(h.state.prune.messages.byMessageId.get(id)?.activeBlockIds, [2])
    }
    assert.deepEqual([...h.state.prune.messages.activeBlockIds], [2])
    assert.match(
        result,
        new RegExp(
            `^Compressed 6 messages into \\[Compressed conversation section\\]\\. Replaced the earlier summaries of b1 \\(~${oldTokens} tokens\\) instead of keeping them; the new summary block\\(s\\) total ~${b2.summaryTokens} tokens\\.$`,
        ),
    )
})

test("replace: a block inside the range (not a boundary) is replaced", async () => {
    const h = createHarness()
    await h.compress({
        topic: "Approach A",
        content: [{ startId: "m0003", endId: "m0004", summary: OLD_TEXT }],
    })

    await h.compress({
        topic: "Everything",
        content: [
            {
                startId: "m0001",
                endId: "m0006",
                summary: "Parser explored, A failed, B implemented.",
                replaceBlockIds: ["b1"],
            },
        ],
    })

    const b2 = block(h, 2)
    assert.doesNotMatch(b2.summary, new RegExp(OLD_TEXT))
    assert.doesNotMatch(b2.summary, /previously compressed summaries were also part/)
    assert.deepEqual(b2.replacedBlockIds, [1])
    assert.equal(block(h, 1).active, false)
})

test("replace: an end boundary block is replaced, including its messages after the anchor", async () => {
    const h = createHarness()
    await h.compress({
        topic: "Later work",
        content: [{ startId: "m0003", endId: "m0006", summary: OLD_TEXT }],
    })

    await h.compress({
        topic: "Everything",
        content: [
            {
                startId: "m0001",
                endId: "b1",
                summary: "Short replacement.",
                replaceBlockIds: ["b1"],
            },
        ],
    })

    const b2 = block(h, 2)
    assert.doesNotMatch(b2.summary, new RegExp(OLD_TEXT))
    for (const id of ["msg-1", "msg-2", "msg-3", "msg-4", "msg-5", "msg-6"]) {
        assert.deepEqual(h.state.prune.messages.byMessageId.get(id)?.activeBlockIds, [2])
    }
})

test("drop: a block used as its own range collapses to a one-line note", async () => {
    const h = createHarness()
    await createFirstBlock(h)

    await h.compress({
        topic: "Drop old parser",
        content: [
            {
                startId: "b1",
                endId: "b1",
                summary: "Dropped: old parser exploration, superseded by approach B.",
                replaceBlockIds: ["b1"],
            },
        ],
    })

    const b2 = block(h, 2)
    assert.doesNotMatch(b2.summary, new RegExp(OLD_TEXT))
    assert.match(b2.summary, /Dropped: old parser exploration/)
    assert.ok(b2.summaryTokens < block(h, 1).summaryTokens)
    for (const id of ["msg-1", "msg-2", "msg-3", "msg-4"]) {
        assert.deepEqual(h.state.prune.messages.byMessageId.get(id)?.activeBlockIds, [2])
    }
    // Messages outside the dropped block are untouched.
    assert.equal(h.state.prune.messages.byMessageId.get("msg-5"), undefined)
})

test("replace: only the listed block is replaced, other blocks in range are kept", async () => {
    const h = createHarness()
    await h.compress({
        topic: "Two blocks",
        content: [
            { startId: "m0001", endId: "m0002", summary: "KEEP-ME parser findings." },
            { startId: "m0003", endId: "m0004", summary: OLD_TEXT },
        ],
    })

    await h.compress({
        topic: "Everything",
        content: [
            {
                startId: "b1",
                endId: "m0006",
                summary: "A failed, B implemented.",
                replaceBlockIds: ["b2"],
            },
        ],
    })

    const b3 = block(h, 3)
    assert.match(b3.summary, /KEEP-ME parser findings\./)
    assert.doesNotMatch(b3.summary, new RegExp(OLD_TEXT))
    assert.deepEqual(b3.replacedBlockIds, [2])
    assert.deepEqual([...b3.consumedBlockIds].sort(), [1, 2])
})

test("replace rejects unknown, invalid, outside and nested block IDs without changing state", async () => {
    const h = createHarness()
    await createFirstBlock(h)
    const snapshot = JSON.stringify(serializePruneMessagesState(h.state.prune.messages))

    const cases: Array<{ content: any; error: RegExp }> = [
        {
            content: { startId: "b1", endId: "m0006", summary: "x", replaceBlockIds: ["b9"] },
            error: /replaceBlockIds: b9 does not exist/,
        },
        {
            content: { startId: "b1", endId: "m0006", summary: "x", replaceBlockIds: ["m0001"] },
            error: /"m0001" is not a block ID/,
        },
        {
            content: { startId: "m0005", endId: "m0006", summary: "x", replaceBlockIds: ["b1"] },
            error: /b1 is outside this range/,
        },
        {
            content: { startId: "b1", endId: "m0006", summary: "x", replaceBlockIds: [""] },
            error: /replaceBlockIds must be an array of non-empty block ID strings/,
        },
        {
            content: { startId: "b1", endId: "m0006", summary: "x", replaceBlockIds: "b1" },
            error: /replaceBlockIds must be an array/,
        },
        {
            content: {
                startId: "b1",
                endId: "m0006",
                summary: "Keep (b1) and more.",
                replaceBlockIds: ["b1"],
            },
            error: /b1 is listed in replaceBlockIds but its placeholder is also in the summary/,
        },
    ]

    for (const item of cases) {
        await assert.rejects(h.compress({ topic: "Bad", content: [item.content] }), item.error)
        assert.equal(
            JSON.stringify(serializePruneMessagesState(h.state.prune.messages)),
            snapshot,
            `state unchanged after ${item.error}`,
        )
    }
})

test("replace rejects a nested block and points to the active outer block", async () => {
    const h = createHarness()
    await createFirstBlock(h)
    await h.compress({
        topic: "Outer",
        content: [{ startId: "b1", endId: "m0006", summary: "Outer summary." }],
    })
    assert.equal(block(h, 1).active, false)

    await assert.rejects(
        h.compress({
            topic: "Bad",
            content: [{ startId: "b2", endId: "b2", summary: "x", replaceBlockIds: ["b1"] }],
        }),
        /b1 is not active; it is already inside b2\. Replace the active outer block instead\./,
    )

    // Replacing the outer block drops the nested text as well.
    await h.compress({
        topic: "Drop outer",
        content: [
            {
                startId: "b2",
                endId: "b2",
                summary: "Dropped: obsolete parser history.",
                replaceBlockIds: ["b2"],
            },
        ],
    })
    const b3 = block(h, 3)
    assert.doesNotMatch(b3.summary, new RegExp(OLD_TEXT))
    assert.doesNotMatch(b3.summary, /Outer summary\./)
    assert.deepEqual([...h.state.prune.messages.activeBlockIds], [3])
})

test("replace rejects a user-decompressed block", async () => {
    const h = createHarness()
    await createFirstBlock(h)
    await handleDecompressCommand({
        client: h.client,
        state: h.state,
        logger: h.logger,
        sessionId: h.sessionID,
        messages: h.rawMessages,
        args: ["1"],
    })
    assert.equal(block(h, 1).deactivatedByUser, true)

    await assert.rejects(
        h.compress({
            topic: "Bad",
            content: [{ startId: "m0001", endId: "m0006", summary: "x", replaceBlockIds: ["b1"] }],
        }),
        /b1 was decompressed by the user/,
    )
})

test("replace re-attaches protected tags and protected user messages of replaced blocks", async () => {
    const config = buildConfig()
    config.compress.protectTags = true
    config.compress.protectUserMessages = true
    const h = createHarness({ config })
    await createFirstBlock(h)
    assert.match(block(h, 1).summary, /Never touch the vendored lexer\./)

    await h.compress({
        topic: "Drop",
        content: [
            {
                startId: "b1",
                endId: "b1",
                summary: "Dropped: obsolete exploration.",
                replaceBlockIds: ["b1"],
            },
        ],
    })

    const b2 = block(h, 2)
    assert.doesNotMatch(b2.summary, new RegExp(OLD_TEXT))
    assert.match(b2.summary, /The following protected prompt information was included/)
    assert.match(b2.summary, /Never touch the vendored lexer\./)
    assert.match(b2.summary, /The following user messages were sent in this conversation verbatim:/)
    assert.match(b2.summary, /Try approach A\./)
    // The protect text appears twice by design: once inside the verbatim user
    // message copy and once in the protected prompt information section.
    assert.equal(b2.summary.split("Never touch the vendored lexer.").length - 1, 2)
})

test("replace does not re-attach protected tool outputs of replaced blocks", async () => {
    const config = buildConfig()
    config.compress.protectedTools = ["important_tool"]
    const h = createHarness({
        config,
        messages: (sessionID) => [
            message(sessionID, "msg-1", "user", "Run the important tool.", 1),
            toolMessage(sessionID, "msg-2", "important_tool", "IMPORTANT-OUTPUT-42", 2),
            message(sessionID, "msg-3", "user", "Next.", 3),
            message(sessionID, "msg-4", "assistant", "Done.", 4),
            toolMessage(sessionID, "msg-5", "important_tool", "NEW-OUTPUT-7", 5),
        ],
    })
    await h.compress({
        topic: "Tool run",
        content: [{ startId: "m0001", endId: "m0002", summary: OLD_TEXT }],
    })
    assert.match(block(h, 1).summary, /IMPORTANT-OUTPUT-42/)

    await h.compress({
        topic: "Replace",
        content: [
            {
                startId: "b1",
                endId: "m0005",
                summary: "Ran the tool, then finished.",
                replaceBlockIds: ["b1"],
            },
        ],
    })

    const b2 = block(h, 2)
    assert.doesNotMatch(b2.summary, new RegExp(OLD_TEXT))
    // Old protected output of the replaced block is dropped on purpose ...
    assert.doesNotMatch(b2.summary, /IMPORTANT-OUTPUT-42/)
    // ... while protected output of new raw messages in the range is still kept.
    assert.match(b2.summary, /The following protected tools were used/)
    assert.match(b2.summary, /NEW-OUTPUT-7/)
    // Decompress restores the old block including its protected output.
    await handleDecompressCommand({
        client: h.client,
        state: h.state,
        logger: h.logger,
        sessionId: h.sessionID,
        messages: h.rawMessages,
        args: ["2"],
    })
    assert.equal(block(h, 1).active, true)
    assert.match(block(h, 1).summary, /IMPORTANT-OUTPUT-42/)
})

test("protected content of messages still covered by a kept block is not duplicated", async () => {
    const config = buildConfig()
    config.compress.protectTags = true
    const h = createHarness({ config })
    await h.compress({
        topic: "Two blocks",
        content: [
            { startId: "m0001", endId: "m0002", summary: "Parser findings." },
            { startId: "m0003", endId: "m0004", summary: OLD_TEXT },
        ],
    })

    await h.compress({
        topic: "Replace second",
        content: [
            {
                startId: "b1",
                endId: "m0006",
                summary: "A failed, B implemented.",
                replaceBlockIds: ["b2"],
            },
        ],
    })

    const b3 = block(h, 3)
    // The protect tag lives in b1, which is kept verbatim; it must appear once.
    assert.equal(b3.summary.split("Never touch the vendored lexer.").length - 1, 1)
})

test("decompress of a replacing block restores the replaced block; recompress re-applies", async () => {
    const h = createHarness()
    await createFirstBlock(h)
    await h.compress({
        topic: "Parser and B",
        content: [
            {
                startId: "b1",
                endId: "m0006",
                summary: "Short replacement.",
                replaceBlockIds: ["b1"],
            },
        ],
    })

    await handleDecompressCommand({
        client: h.client,
        state: h.state,
        logger: h.logger,
        sessionId: h.sessionID,
        messages: h.rawMessages,
        args: ["2"],
    })

    assert.equal(block(h, 2).active, false)
    assert.equal(block(h, 1).active, true)
    assert.match(block(h, 1).summary, new RegExp(OLD_TEXT))
    assert.deepEqual(h.state.prune.messages.byMessageId.get("msg-1")?.activeBlockIds, [1])
    assert.deepEqual(h.state.prune.messages.byMessageId.get("msg-5")?.activeBlockIds, [])
    assert.match(h.ignoredMessages.at(-1) || "", /Also restored nested compression\(s\): 1\./)

    await handleRecompressCommand({
        client: h.client,
        state: h.state,
        logger: h.logger,
        sessionId: h.sessionID,
        messages: h.rawMessages,
        args: ["2"],
    })

    assert.equal(block(h, 2).active, true)
    assert.equal(block(h, 1).active, false)
    assert.deepEqual(h.state.prune.messages.byMessageId.get("msg-1")?.activeBlockIds, [2])
    assert.deepEqual(h.state.prune.messages.byMessageId.get("msg-5")?.activeBlockIds, [2])
})

test("replacedBlockIds survives persistence and is absent for normal blocks", async () => {
    const h = createHarness()
    await createFirstBlock(h)
    await h.compress({
        topic: "Parser and B",
        content: [
            {
                startId: "b1",
                endId: "m0006",
                summary: "Short replacement.",
                replaceBlockIds: ["b1"],
            },
        ],
    })

    const persisted = JSON.parse(
        JSON.stringify(serializePruneMessagesState(h.state.prune.messages)),
    )
    const loaded = loadPruneMessagesState(persisted)
    assert.deepEqual(loaded.blocksById.get(2)?.replacedBlockIds, [1])
    assert.equal("replacedBlockIds" in (loaded.blocksById.get(1) || {}), false)
})

test("replace works in subagent sessions", async () => {
    const h = createHarness({ parentID: "ses_parent" })
    await h.compress({
        topic: "First",
        content: [{ startId: "m0001", endId: "m0003", summary: OLD_TEXT }],
    })
    assert.equal(h.state.isSubAgent, true)

    await h.compress({
        topic: "Replace",
        content: [
            { startId: "b1", endId: "b1", summary: "Dropped: stale.", replaceBlockIds: ["b1"] },
        ],
    })
    assert.doesNotMatch(block(h, 2).summary, new RegExp(OLD_TEXT))
    assert.deepEqual(block(h, 2).replacedBlockIds, [1])
})

test("replace accepts compact block IDs and reports them in plain text", async () => {
    const h = createHarness()
    h.state.idFormat = "compact"
    await h.compress({
        topic: "First",
        content: [{ startId: "@1@", endId: "@4@", summary: OLD_TEXT }],
    })

    const result = await h.compress({
        topic: "Replace",
        content: [
            {
                startId: "@b1@",
                endId: "@b1@",
                summary: "Dropped: stale.",
                replaceBlockIds: ["@b1@"],
            },
        ],
    })

    assert.doesNotMatch(block(h, 2).summary, new RegExp(OLD_TEXT))
    assert.match(result, /Replaced the earlier summaries of compressed block 1 /)
    assert.doesNotMatch(result, /@b1@/)
})

test("batched ranges can replace blocks independently", async () => {
    const h = createHarness()
    await h.compress({
        topic: "Two blocks",
        content: [
            { startId: "m0001", endId: "m0002", summary: "OLD-ONE" },
            { startId: "m0003", endId: "m0004", summary: "OLD-TWO" },
        ],
    })

    await h.compress({
        topic: "Batch",
        content: [
            { startId: "b1", endId: "b1", summary: "Dropped one.", replaceBlockIds: ["b1"] },
            { startId: "b2", endId: "m0006", summary: "Two then B." },
        ],
    })

    const b3 = block(h, 3)
    const b4 = block(h, 4)
    assert.doesNotMatch(b3.summary, /OLD-ONE/)
    assert.deepEqual(b3.replacedBlockIds, [1])
    assert.match(b4.summary, /OLD-TWO/)
    assert.equal(b4.replacedBlockIds, undefined)
})

test("tool description documents replaceBlockIds and when replacing is allowed", () => {
    const prompt = rangePrompt("xml") + rangeFormat("xml")
    assert.match(prompt, /REPLACING OR DROPPING EARLIER SUMMARIES/)
    assert.match(prompt, /replaceBlockIds\?: string\[\]/)
    assert.match(
        prompt,
        /User requirements, decisions and constraints that still apply are never obsolete/,
    )
    assert.match(prompt, /one-time full prompt cache rebuild/)
    assert.match(
        prompt,
        /Protected tool outputs \(for example subagent results\) inside replaced blocks are NOT re-attached/,
    )
    assert.match(rangeFormat("compact"), /block IDs \(@b1@\)/)
})

test("nested error names the active outer block even across several levels", async () => {
    const h = createHarness()
    await createFirstBlock(h)
    await h.compress({
        topic: "Level 2",
        content: [{ startId: "b1", endId: "m0005", summary: "Level two." }],
    })
    await h.compress({
        topic: "Level 3",
        content: [{ startId: "b2", endId: "m0006", summary: "Level three." }],
    })
    assert.equal(block(h, 2).active, false)

    await assert.rejects(
        h.compress({
            topic: "Bad",
            content: [{ startId: "b3", endId: "b3", summary: "x", replaceBlockIds: ["b1"] }],
        }),
        /b1 is not active; it is already inside b3\./,
    )
})

test("a batch with one invalid replace entry changes nothing", async () => {
    const h = createHarness()
    await h.compress({
        topic: "Two blocks",
        content: [
            { startId: "m0001", endId: "m0002", summary: "OLD-ONE" },
            { startId: "m0003", endId: "m0004", summary: "OLD-TWO" },
        ],
    })
    const snapshot = JSON.stringify(serializePruneMessagesState(h.state.prune.messages))

    await assert.rejects(
        h.compress({
            topic: "Batch",
            content: [
                { startId: "b1", endId: "b1", summary: "Dropped one.", replaceBlockIds: ["b1"] },
                { startId: "b2", endId: "m0006", summary: "x", replaceBlockIds: ["b9"] },
            ],
        }),
        /content\[1\]\.replaceBlockIds: b9 does not exist/,
    )
    assert.equal(JSON.stringify(serializePruneMessagesState(h.state.prune.messages)), snapshot)
    assert.equal(block(h, 1).active, true)
})
