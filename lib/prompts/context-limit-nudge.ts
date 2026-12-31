import type { CompressMode } from "../config"

const RANGE_SELECTION = `FREE A LARGE AMOUNT, NOT A SMALL SLICE
Compress large parts in ONE call, with several ranges if needed. Include every closed range of raw (not yet compressed) content: all finished work, old and recent, and especially bulky tool output. Aim to free at least a quarter of the current context if this is safely possible. Keep verbatim only what the current task still needs.

EXISTING COMPRESSED BLOCKS
Compressing over an existing compressed block keeps its text in full unless you list it in \`replaceBlockIds\`. Without that, it frees nothing from that block. With it, your new summary replaces the old text: carry over what still matters, and drop a block that is no longer needed by using it as both \`startId\` and \`endId\` with a one-line summary. Large old blocks, especially ones full of old subagent results, are the best candidates once their work is finished. User requirements and decisions that still apply are never obsolete. Replacing changes old context and can force one full cache rebuild, so do it when it frees a lot.

If little raw content is left, replace or drop large finished blocks as described above, compress what you can as tightly as is safe, and continue the task on your own. Do not stop to ask the user and do not suggest a new chat.`

const MESSAGE_SELECTION = `FREE A LARGE AMOUNT, NOT A SMALL SLICE
Compress large parts in ONE call, with many messages if needed. Include every closed raw (not yet compressed) message: all finished work, old and recent, and especially bulky tool output. Aim to free at least a quarter of the current context if this is safely possible. Keep verbatim only what the current task still needs.

If little raw content is left, compress what you can as tightly as is safe, and continue the task on your own. Do not stop to ask the user and do not suggest a new chat.`

export function contextLimitNudge(mode: CompressMode = "range"): string {
    return `<dcp-system-reminder>
CRITICAL WARNING: MAX CONTEXT LIMIT REACHED

The context is at or above the configured maximum. Do not rely on any automatic fallback: if the window fills up, the session can fail. You MUST use the \`compress\` tool now. If you are in the middle of an atomic operation, finish that step first, then compress immediately.

${mode === "range" ? RANGE_SELECTION : MESSAGE_SELECTION}

OBSOLETE CONTENT
Raw content that is no longer needed (dead ends, superseded versions, outdated tool output) does not need a detailed record. Reduce it to a line or two that says what it was and why it no longer matters. This overrides the demand for an exhaustive summary for that content only.

SUMMARY REQUIREMENTS
Your summary MUST cover all essential details from the selected messages that are still needed, so work can continue.
If the compressed range includes user messages, preserve user intent exactly. Prefer direct quotes for short user messages to avoid semantic drift.
</dcp-system-reminder>
`
}

export const CONTEXT_LIMIT_NUDGE = contextLimitNudge()
