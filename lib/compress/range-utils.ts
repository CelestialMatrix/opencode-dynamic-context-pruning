import type { CompressionBlock, SessionState } from "../state"
import { resolveAnchorMessageId, resolveBoundaryIds, resolveSelection } from "./search"
import { formatBlockRef, parseBlockRef, type IdFormat } from "../message-ids"
import type {
    BoundaryReference,
    CompressRangeToolArgs,
    InjectedSummaryResult,
    ParsedBlockPlaceholder,
    ResolvedRangeCompression,
    SearchContext,
} from "./types"

const BLOCK_PLACEHOLDER_REGEX = /\(b(\d+)\)|\{block_(\d+)\}/gi

export function validateArgs(args: CompressRangeToolArgs): void {
    if (typeof args.topic !== "string" || args.topic.trim().length === 0) {
        throw new Error("topic is required and must be a non-empty string")
    }

    if (!Array.isArray(args.content) || args.content.length === 0) {
        throw new Error("content is required and must be a non-empty array")
    }

    for (let index = 0; index < args.content.length; index++) {
        const entry = args.content[index]
        const prefix = `content[${index}]`

        if (typeof entry?.startId !== "string" || entry.startId.trim().length === 0) {
            throw new Error(`${prefix}.startId is required and must be a non-empty string`)
        }

        if (typeof entry?.endId !== "string" || entry.endId.trim().length === 0) {
            throw new Error(`${prefix}.endId is required and must be a non-empty string`)
        }

        if (typeof entry?.summary !== "string" || entry.summary.trim().length === 0) {
            throw new Error(`${prefix}.summary is required and must be a non-empty string`)
        }

        if (entry.replaceBlockIds !== undefined) {
            if (
                !Array.isArray(entry.replaceBlockIds) ||
                entry.replaceBlockIds.some((id) => typeof id !== "string" || id.trim() === "")
            ) {
                throw new Error(
                    `${prefix}.replaceBlockIds must be an array of non-empty block ID strings`,
                )
            }
        }
    }
}

// Nearest active block among the ancestors of an inactive (nested) block, so
// the error names a block the model can actually replace.
function findActiveAncestorBlockId(
    state: SessionState,
    block: CompressionBlock,
): number | undefined {
    const blocksById = state.prune.messages.blocksById
    const queue = [...block.parentBlockIds]
    const visited = new Set<number>()
    while (queue.length > 0) {
        const parentId = queue.shift()
        if (parentId === undefined || visited.has(parentId)) {
            continue
        }
        visited.add(parentId)
        const parent = blocksById.get(parentId)
        if (!parent) {
            continue
        }
        if (parent.active) {
            return parent.blockId
        }
        queue.push(...parent.parentBlockIds)
    }
    return undefined
}

function parseReplaceBlockId(raw: string): number | null {
    const normalized = raw.trim().toLowerCase()
    const parenthesized = normalized.match(/^\(b([1-9]\d*)\)$/)
    if (parenthesized) {
        const id = Number.parseInt(parenthesized[1], 10)
        return Number.isSafeInteger(id) ? id : null
    }
    return parseBlockRef(normalized, "xml") ?? parseBlockRef(normalized, "compact")
}

/**
 * Resolves and validates the explicit replace request of one range entry.
 *
 * A block may only be replaced when it is an active compressed block that is
 * part of this range (its anchor lies inside the range, which includes start
 * and end boundary blocks). Anything else is rejected so that a mistyped ID
 * can never silently drop content.
 */
export function resolveReplaceBlockIds(
    rawIds: string[] | undefined,
    requiredBlockIds: number[],
    state: SessionState,
    prefix: string,
): number[] {
    if (!rawIds || rawIds.length === 0) {
        return []
    }

    const format = state.idFormat
    const example = formatBlockRef(1, format)
    const required = new Set(requiredBlockIds)
    const resolved: number[] = []
    const issues: string[] = []

    for (const rawId of rawIds) {
        const blockId = parseReplaceBlockId(rawId)
        if (blockId === null) {
            issues.push(
                `${prefix}.replaceBlockIds: "${rawId}" is not a block ID. Use block IDs like ${example}.`,
            )
            continue
        }

        const ref = formatBlockRef(blockId, format)
        const block = state.prune.messages.blocksById.get(blockId)
        if (!block) {
            issues.push(`${prefix}.replaceBlockIds: ${ref} does not exist.`)
            continue
        }

        if (!block.active) {
            const parent = block.deactivatedByUser
                ? undefined
                : findActiveAncestorBlockId(state, block)
            issues.push(
                block.deactivatedByUser
                    ? `${prefix}.replaceBlockIds: ${ref} was decompressed by the user; its messages are raw again and need no replacing.`
                    : parent !== undefined
                      ? `${prefix}.replaceBlockIds: ${ref} is not active; it is already inside ${formatBlockRef(parent, format)}. Replace the active outer block instead.`
                      : `${prefix}.replaceBlockIds: ${ref} is not active.`,
            )
            continue
        }

        if (!required.has(blockId)) {
            issues.push(
                `${prefix}.replaceBlockIds: ${ref} is outside this range. Only blocks inside the range (including boundary blocks) can be replaced. Use ${ref} as startId or endId, or extend the range to include it.`,
            )
            continue
        }

        if (!resolved.includes(blockId)) {
            resolved.push(blockId)
        }
    }

    if (issues.length > 0) {
        throw new Error(
            issues.length === 1 ? issues[0] : issues.map((issue) => `- ${issue}`).join("\n"),
        )
    }

    return resolved
}

/**
 * A block cannot be both kept (via its placeholder) and replaced in the same
 * summary. Reject the ambiguity instead of guessing.
 */
export function validateReplacePlaceholderConflicts(
    placeholders: ParsedBlockPlaceholder[],
    replacedBlockIds: number[],
    format: IdFormat,
    prefix: string,
): void {
    if (replacedBlockIds.length === 0) {
        return
    }
    const replaced = new Set(replacedBlockIds)
    const conflicts = [
        ...new Set(placeholders.map((p) => p.blockId).filter((id) => replaced.has(id))),
    ]
    if (conflicts.length === 0) {
        return
    }
    const refs = conflicts.map((id) => formatBlockRef(id, format)).join(", ")
    throw new Error(
        `${prefix}: ${refs} is listed in replaceBlockIds but its placeholder is also in the summary. Either keep the block (placeholder) or replace it (replaceBlockIds), not both.`,
    )
}

/**
 * Messages covered only by replaced blocks. Their protected content (protected
 * user messages, <protect> tags, protected tools) was carried inside the old
 * summaries, so it must be re-extracted from the raw messages when the old
 * text is replaced. Messages that are still covered by another active block
 * keep their protected content in that block and are not re-opened.
 */
export function collectReopenedMessageIds(
    replacedBlockIds: number[],
    state: SessionState,
    searchContext: SearchContext,
): string[] {
    if (replacedBlockIds.length === 0) {
        return []
    }

    const replaced = new Set(replacedBlockIds)
    const messagesState = state.prune.messages
    const seen = new Set<string>()
    const reopened: Array<{ messageId: string; rawIndex: number }> = []

    for (const blockId of replacedBlockIds) {
        const block = messagesState.blocksById.get(blockId)
        if (!block) {
            continue
        }
        for (const messageId of block.effectiveMessageIds) {
            if (seen.has(messageId)) {
                continue
            }
            seen.add(messageId)

            const rawIndex = searchContext.rawIndexById.get(messageId)
            if (rawIndex === undefined) {
                continue
            }
            const entry = messagesState.byMessageId.get(messageId)
            const activeIds = entry?.activeBlockIds ?? []
            if (activeIds.some((id) => !replaced.has(id))) {
                continue
            }
            reopened.push({ messageId, rawIndex })
        }
    }

    reopened.sort((a, b) => a.rawIndex - b.rawIndex)
    return reopened.map((item) => item.messageId)
}

export function resolveRanges(
    args: CompressRangeToolArgs,
    searchContext: SearchContext,
    state: SessionState,
): ResolvedRangeCompression[] {
    return args.content.map((entry, index) => {
        const normalizedEntry = {
            startId: entry.startId.trim(),
            endId: entry.endId.trim(),
            summary: entry.summary,
            ...(entry.replaceBlockIds && entry.replaceBlockIds.length > 0
                ? { replaceBlockIds: entry.replaceBlockIds.map((id) => id.trim()) }
                : {}),
        }

        const { startReference, endReference } = resolveBoundaryIds(
            searchContext,
            state,
            normalizedEntry.startId,
            normalizedEntry.endId,
        )
        const selection = resolveSelection(searchContext, startReference, endReference)

        return {
            index,
            entry: normalizedEntry,
            selection,
            anchorMessageId: resolveAnchorMessageId(startReference),
        }
    })
}

export function validateNonOverlapping(plans: ResolvedRangeCompression[]): void {
    const sortedPlans = [...plans].sort(
        (left, right) =>
            left.selection.startReference.rawIndex - right.selection.startReference.rawIndex ||
            left.selection.endReference.rawIndex - right.selection.endReference.rawIndex ||
            left.index - right.index,
    )

    const issues: string[] = []

    for (let index = 1; index < sortedPlans.length; index++) {
        const previous = sortedPlans[index - 1]
        const current = sortedPlans[index]
        if (!previous || !current) {
            continue
        }

        if (current.selection.startReference.rawIndex > previous.selection.endReference.rawIndex) {
            continue
        }

        issues.push(
            `content[${previous.index}] (${previous.entry.startId}..${previous.entry.endId}) overlaps content[${current.index}] (${current.entry.startId}..${current.entry.endId}). Overlapping ranges cannot be compressed in the same batch.`,
        )
    }

    if (issues.length > 0) {
        throw new Error(
            issues.length === 1 ? issues[0] : issues.map((issue) => `- ${issue}`).join("\n"),
        )
    }
}

export function parseBlockPlaceholders(
    summary: string,
    format: IdFormat = "xml",
): ParsedBlockPlaceholder[] {
    const placeholders: ParsedBlockPlaceholder[] = []
    const regex = format === "compact" ? /@b([1-9]\d*)@/gi : new RegExp(BLOCK_PLACEHOLDER_REGEX)

    let match: RegExpExecArray | null
    while ((match = regex.exec(summary)) !== null) {
        const full = match[0]
        const blockIdPart = match[1] || match[2]
        const parsed = Number.parseInt(blockIdPart, 10)
        if (!Number.isInteger(parsed)) {
            continue
        }

        placeholders.push({
            raw: full,
            blockId: parsed,
            startIndex: match.index,
            endIndex: match.index + full.length,
        })
    }

    return placeholders
}

export function validateSummaryPlaceholders(
    placeholders: ParsedBlockPlaceholder[],
    requiredBlockIds: number[],
    startReference: BoundaryReference,
    endReference: BoundaryReference,
    summaryByBlockId: Map<number, CompressionBlock>,
): number[] {
    const boundaryOptionalIds = new Set<number>()
    if (startReference.kind === "compressed-block") {
        if (startReference.blockId === undefined) {
            throw new Error("Failed to map boundary matches back to raw messages")
        }
        boundaryOptionalIds.add(startReference.blockId)
    }
    if (endReference.kind === "compressed-block") {
        if (endReference.blockId === undefined) {
            throw new Error("Failed to map boundary matches back to raw messages")
        }
        boundaryOptionalIds.add(endReference.blockId)
    }

    const strictRequiredIds = requiredBlockIds.filter((id) => !boundaryOptionalIds.has(id))
    const requiredSet = new Set(requiredBlockIds)
    const keptPlaceholderIds = new Set<number>()
    const validPlaceholders: ParsedBlockPlaceholder[] = []

    for (const placeholder of placeholders) {
        const isKnown = summaryByBlockId.has(placeholder.blockId)
        const isRequired = requiredSet.has(placeholder.blockId)
        const isDuplicate = keptPlaceholderIds.has(placeholder.blockId)

        if (isKnown && isRequired && !isDuplicate) {
            validPlaceholders.push(placeholder)
            keptPlaceholderIds.add(placeholder.blockId)
        }
    }

    placeholders.length = 0
    placeholders.push(...validPlaceholders)

    return strictRequiredIds.filter((id) => !keptPlaceholderIds.has(id))
}

export function injectBlockPlaceholders(
    summary: string,
    placeholders: ParsedBlockPlaceholder[],
    summaryByBlockId: Map<number, CompressionBlock>,
    startReference: BoundaryReference,
    endReference: BoundaryReference,
    replacedBlockIds: number[] = [],
): InjectedSummaryResult {
    let cursor = 0
    let expanded = summary
    const consumed: number[] = []
    const consumedSeen = new Set<number>()

    // Replaced blocks are consumed (deactivated, coverage kept) without
    // carrying their old summary text into the new one.
    for (const blockId of replacedBlockIds) {
        if (!summaryByBlockId.has(blockId)) {
            throw new Error(`Compressed block not found: (b${blockId})`)
        }
        if (!consumedSeen.has(blockId)) {
            consumedSeen.add(blockId)
            consumed.push(blockId)
        }
    }

    if (placeholders.length > 0) {
        expanded = ""
        for (const placeholder of placeholders) {
            const target = summaryByBlockId.get(placeholder.blockId)
            if (!target) {
                throw new Error(`Compressed block not found: (b${placeholder.blockId})`)
            }

            expanded += summary.slice(cursor, placeholder.startIndex)
            expanded += restoreSummary(target.summary)
            cursor = placeholder.endIndex

            if (!consumedSeen.has(placeholder.blockId)) {
                consumedSeen.add(placeholder.blockId)
                consumed.push(placeholder.blockId)
            }
        }

        expanded += summary.slice(cursor)
    }

    expanded = injectBoundarySummary(
        expanded,
        startReference,
        "start",
        summaryByBlockId,
        consumed,
        consumedSeen,
    )
    expanded = injectBoundarySummary(
        expanded,
        endReference,
        "end",
        summaryByBlockId,
        consumed,
        consumedSeen,
    )

    return {
        expandedSummary: expanded,
        consumedBlockIds: consumed,
    }
}

export function appendMissingBlockSummaries(
    summary: string,
    missingBlockIds: number[],
    summaryByBlockId: Map<number, CompressionBlock>,
    consumedBlockIds: number[],
    format: IdFormat = "xml",
): InjectedSummaryResult {
    const consumedSeen = new Set<number>(consumedBlockIds)
    const consumed = [...consumedBlockIds]

    const missingSummaries: string[] = []
    for (const blockId of missingBlockIds) {
        if (consumedSeen.has(blockId)) {
            continue
        }

        const target = summaryByBlockId.get(blockId)
        if (!target) {
            throw new Error(`Compressed block not found: (b${blockId})`)
        }

        const label = format === "compact" ? `compressed block ${blockId}` : `(b${blockId})`
        missingSummaries.push(`\n### ${label}\n${restoreSummary(target.summary)}`)
        consumedSeen.add(blockId)
        consumed.push(blockId)
    }

    if (missingSummaries.length === 0) {
        return {
            expandedSummary: summary,
            consumedBlockIds: consumed,
        }
    }

    const heading =
        "\n\nThe following previously compressed summaries were also part of this conversation section:"

    return {
        expandedSummary: summary + heading + missingSummaries.join(""),
        consumedBlockIds: consumed,
    }
}

function restoreSummary(summary: string): string {
    const headerMatch = summary.match(/^\s*\[Compressed conversation(?: section)?(?: b\d+)?\]/i)
    if (!headerMatch) {
        return summary
    }

    const afterHeader = summary.slice(headerMatch[0].length)
    const withoutLeadingBreaks = afterHeader.replace(/^(?:\r?\n)+/, "")
    return withoutLeadingBreaks
        .replace(/(?:\r?\n)*<dcp-message-id>b\d+<\/dcp-message-id>\s*$/i, "")
        .replace(/(?:\r?\n)*@b[1-9]\d*@\s*$/i, "")
        .replace(/(?:\r?\n)+$/, "")
}

function injectBoundarySummary(
    summary: string,
    reference: BoundaryReference,
    position: "start" | "end",
    summaryByBlockId: Map<number, CompressionBlock>,
    consumed: number[],
    consumedSeen: Set<number>,
): string {
    if (reference.kind !== "compressed-block" || reference.blockId === undefined) {
        return summary
    }
    if (consumedSeen.has(reference.blockId)) {
        return summary
    }

    const target = summaryByBlockId.get(reference.blockId)
    if (!target) {
        throw new Error(`Compressed block not found: (b${reference.blockId})`)
    }

    const injectedBody = restoreSummary(target.summary)
    const left = position === "start" ? injectedBody.trim() : summary.trim()
    const right = position === "start" ? summary.trim() : injectedBody.trim()
    const next = !left ? right : !right ? left : `${left}\n\n${right}`

    consumedSeen.add(reference.blockId)
    consumed.push(reference.blockId)
    return next
}
