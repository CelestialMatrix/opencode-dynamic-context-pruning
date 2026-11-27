import { tool } from "@opencode-ai/plugin"
import type { ToolContext } from "./types"
import { countTokens } from "../token-utils"
import { rangeFormat } from "../prompts/extensions/tool"
import { formatMessageRef, formatBlockRef, type IdFormat } from "../message-ids"
import { finalizeSession, prepareSession, type NotificationEntry } from "./pipeline"
import {
    appendProtectedPromptInfo,
    appendProtectedTools,
    appendProtectedUserMessages,
} from "./protected-content"
import {
    appendMissingBlockSummaries,
    collectReopenedMessageIds,
    injectBlockPlaceholders,
    parseBlockPlaceholders,
    resolveRanges,
    resolveReplaceBlockIds,
    validateArgs,
    validateNonOverlapping,
    validateReplacePlaceholderConflicts,
    validateSummaryPlaceholders,
} from "./range-utils"
import {
    COMPRESSED_BLOCK_HEADER,
    allocateBlockId,
    allocateRunId,
    applyCompressionState,
    wrapCompressedSummary,
} from "./state"
import type { CompressRangeToolArgs } from "./types"

function buildSchema(format: IdFormat) {
    return {
        topic: tool.schema
            .string()
            .describe("Short label (3-5 words) for display - e.g., 'Auth System Exploration'"),
        content: tool.schema
            .array(
                tool.schema.object({
                    startId: tool.schema
                        .string()
                        .describe(
                            `Message or block ID marking the beginning of range (e.g. ${formatMessageRef(1, format)}, ${formatBlockRef(2, format)})`,
                        ),
                    endId: tool.schema
                        .string()
                        .describe(
                            `Message or block ID marking the end of range (e.g. ${formatMessageRef(12, format)}, ${formatBlockRef(5, format)})`,
                        ),
                    summary: tool.schema
                        .string()
                        .describe("Complete technical summary replacing all content in range"),
                    replaceBlockIds: tool.schema
                        .array(tool.schema.string())
                        .optional()
                        .describe(
                            `Optional. IDs of compressed blocks inside this range (e.g. ${formatBlockRef(3, format)}) whose earlier summary is no longer needed. Their old text is NOT carried over; your summary replaces it. Omit to keep existing summaries.`,
                        ),
                }),
            )
            .describe(
                "One or more ranges to compress, each with start/end boundaries and a summary",
            ),
    }
}

export function createCompressRangeTool(ctx: ToolContext): ReturnType<typeof tool> {
    ctx.prompts.reload()
    const runtimePrompts = ctx.prompts.getRuntimePrompts()

    return tool({
        description: runtimePrompts.compressRange + rangeFormat(ctx.state.idFormat),
        args: buildSchema(ctx.state.idFormat),
        async execute(args, toolCtx) {
            const input = args as CompressRangeToolArgs
            validateArgs(input)
            const callId =
                typeof (toolCtx as unknown as { callID?: unknown }).callID === "string"
                    ? (toolCtx as unknown as { callID: string }).callID
                    : undefined

            const { rawMessages, searchContext } = await prepareSession(
                ctx,
                toolCtx,
                `Compress Range: ${input.topic}`,
            )
            const resolvedPlans = resolveRanges(input, searchContext, ctx.state)
            validateNonOverlapping(resolvedPlans)

            const notifications: NotificationEntry[] = []
            const preparedPlans: Array<{
                entry: (typeof resolvedPlans)[number]["entry"]
                selection: (typeof resolvedPlans)[number]["selection"]
                anchorMessageId: string
                finalSummary: string
                consumedBlockIds: number[]
                replacedBlockIds: number[]
            }> = []
            let totalCompressedMessages = 0
            const replacements: Array<{ replacedBlockIds: number[]; newBlockId: number }> = []

            for (const plan of resolvedPlans) {
                const prefix = `content[${plan.index}]`
                const replacedBlockIds = resolveReplaceBlockIds(
                    plan.entry.replaceBlockIds,
                    plan.selection.requiredBlockIds,
                    ctx.state,
                    prefix,
                )
                const parsedPlaceholders = parseBlockPlaceholders(
                    plan.entry.summary,
                    ctx.state.idFormat,
                )
                validateReplacePlaceholderConflicts(
                    parsedPlaceholders,
                    replacedBlockIds,
                    ctx.state.idFormat,
                    prefix,
                )
                const reopenedMessageIds = collectReopenedMessageIds(
                    replacedBlockIds,
                    ctx.state,
                    searchContext,
                )
                // Protected user messages and <protect> text are collected from raw
                // messages of this range plus messages re-opened by replaced blocks.
                // Without a replace request this is exactly the original selection.
                const protectedSelection =
                    reopenedMessageIds.length === 0
                        ? plan.selection
                        : {
                              ...plan.selection,
                              messageIds: mergeByRawIndex(
                                  plan.selection.messageIds,
                                  reopenedMessageIds,
                                  searchContext.rawIndexById,
                              ),
                          }
                const reopened = new Set(reopenedMessageIds)
                const missingBlockIds = validateSummaryPlaceholders(
                    parsedPlaceholders,
                    plan.selection.requiredBlockIds,
                    plan.selection.startReference,
                    plan.selection.endReference,
                    searchContext.summaryByBlockId,
                )

                const injected = injectBlockPlaceholders(
                    plan.entry.summary,
                    parsedPlaceholders,
                    searchContext.summaryByBlockId,
                    plan.selection.startReference,
                    plan.selection.endReference,
                    replacedBlockIds,
                )

                const summaryWithUsers = appendProtectedUserMessages(
                    injected.expandedSummary,
                    protectedSelection,
                    searchContext,
                    ctx.state,
                    ctx.config.compress.protectUserMessages,
                    reopened,
                )

                const summaryWithPromptInfo = appendProtectedPromptInfo(
                    summaryWithUsers,
                    protectedSelection,
                    searchContext,
                    ctx.state,
                    ctx.config.compress.protectTags,
                    reopened,
                )

                const summaryWithTools = await appendProtectedTools(
                    ctx.client,
                    ctx.state,
                    ctx.config.experimental.allowSubAgents,
                    summaryWithPromptInfo,
                    // Protected tool outputs of replaced blocks are deliberately not
                    // re-attached: an explicit replace declares that old output obsolete
                    // (it is usually the bulk of an old block, e.g. subagent reports).
                    // Decompress restores the replaced block with its outputs.
                    plan.selection,
                    searchContext,
                    ctx.config.compress.protectedTools,
                    ctx.config.protectedFilePatterns,
                )

                const completedSummary = appendMissingBlockSummaries(
                    summaryWithTools,
                    missingBlockIds,
                    searchContext.summaryByBlockId,
                    injected.consumedBlockIds,
                    ctx.state.idFormat,
                )

                preparedPlans.push({
                    entry: plan.entry,
                    selection: plan.selection,
                    anchorMessageId: plan.anchorMessageId,
                    finalSummary: completedSummary.expandedSummary,
                    consumedBlockIds: completedSummary.consumedBlockIds,
                    replacedBlockIds,
                })
            }

            const runId = allocateRunId(ctx.state)

            for (const preparedPlan of preparedPlans) {
                const blockId = allocateBlockId(ctx.state)
                const storedSummary = wrapCompressedSummary(
                    blockId,
                    preparedPlan.finalSummary,
                    ctx.state.idFormat,
                )
                const summaryTokens = countTokens(storedSummary)

                const applied = applyCompressionState(
                    ctx.state,
                    {
                        topic: input.topic,
                        batchTopic: input.topic,
                        startId: preparedPlan.entry.startId,
                        endId: preparedPlan.entry.endId,
                        mode: "range",
                        runId,
                        compressMessageId: toolCtx.messageID,
                        compressCallId: callId,
                        summaryTokens,
                        ...(preparedPlan.replacedBlockIds.length > 0
                            ? { replacedBlockIds: preparedPlan.replacedBlockIds }
                            : {}),
                    },
                    preparedPlan.selection,
                    preparedPlan.anchorMessageId,
                    blockId,
                    storedSummary,
                    preparedPlan.consumedBlockIds,
                )

                totalCompressedMessages += applied.messageIds.length
                if (preparedPlan.replacedBlockIds.length > 0) {
                    replacements.push({
                        replacedBlockIds: preparedPlan.replacedBlockIds,
                        newBlockId: blockId,
                    })
                }

                notifications.push({
                    blockId,
                    runId,
                    summary: preparedPlan.finalSummary,
                    summaryTokens,
                })
            }

            await finalizeSession(ctx, toolCtx, rawMessages, notifications, input.topic)

            const result = `Compressed ${totalCompressedMessages} messages into ${COMPRESSED_BLOCK_HEADER}.`
            if (replacements.length === 0) {
                return result
            }
            return `${result} ${formatReplacementNote(ctx, replacements)}`
        },
    })
}

function formatReplacementNote(
    ctx: ToolContext,
    replacements: Array<{ replacedBlockIds: number[]; newBlockId: number }>,
): string {
    const blocksById = ctx.state.prune.messages.blocksById
    const format = ctx.state.idFormat
    const replacedIds = replacements.flatMap((item) => item.replacedBlockIds)
    const oldTokens = replacedIds.reduce(
        (sum, id) => sum + (blocksById.get(id)?.summaryTokens ?? 0),
        0,
    )
    const newTokens = replacements.reduce(
        (sum, item) => sum + (blocksById.get(item.newBlockId)?.summaryTokens ?? 0),
        0,
    )
    const refs = replacedIds.map((id) => formatPlainBlockRef(id, format)).join(", ")
    return `Replaced the earlier summaries of ${refs} (~${oldTokens} tokens) instead of keeping them; the new summary block(s) total ~${newTokens} tokens.`
}

// Plain-text block reference for tool output. In compact format, "@bN@" is a
// reserved placeholder token, so prose uses "compressed block N" instead.
function formatPlainBlockRef(blockId: number, format: IdFormat): string {
    return format === "compact" ? `compressed block ${blockId}` : formatBlockRef(blockId, format)
}

function mergeByRawIndex(
    first: string[],
    second: string[],
    rawIndexById: Map<string, number>,
): string[] {
    const seen = new Set<string>()
    const merged: string[] = []
    for (const messageId of [...first, ...second]) {
        if (seen.has(messageId)) {
            continue
        }
        seen.add(messageId)
        merged.push(messageId)
    }
    return merged.sort(
        (left, right) =>
            (rawIndexById.get(left) ?? Number.MAX_SAFE_INTEGER) -
            (rawIndexById.get(right) ?? Number.MAX_SAFE_INTEGER),
    )
}
