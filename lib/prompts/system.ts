import type { CompressMode } from "../config"
import type { IdFormat } from "../message-ids"

export function systemPrompt(format: IdFormat = "xml", mode: CompressMode = "range"): string {
    const markers =
        format === "compact"
            ? "`@4@`, `@b1@`, `@blocked@` or priority labels"
            : "`<dcp-message-id>`"
    const replaceBlocks =
        mode === "range"
            ? " Compressing over an existing block keeps its full text unless you list that block in `replaceBlockIds`; then your new summary replaces the old text. Use that only when the old summary is no longer needed or can be stated much shorter, and only when it frees a substantial amount, because it changes old context and can force a one-time full cache rebuild."
            : ""
    return `
You operate in a context-limited environment. The \`compress\` tool is your only tool for managing context: it replaces older conversation content with a technical summary that you write.

Message ID markers (such as ${markers}) and \`<dcp-system-reminder>\` tags are environment-injected metadata. Do not output them.

WHEN TO COMPRESS
Compress when a task or topic is genuinely finished: its result is verified or accepted and the raw conversation has served its purpose. Concluded research, finished and verified implementation, and abandoned dead ends qualify. Do not compress work that is still in progress, raw content you may need for upcoming edits or exact references, or merely to keep the context small. It is fine to carry a large context while a task is running.

Routine reminders are optional checks that you may ignore. A reminder saying that the maximum context limit is reached is mandatory.

OBSOLETE CONTENT
Raw content that is no longer needed (dead ends, superseded versions, outdated tool output) does not need a detailed record. When you compress it, reduce it to a line or two that says what it was and why it no longer matters. This overrides the demand for an exhaustive summary for that content only. User requirements and decisions that still apply are never obsolete.

HOW TO COMPRESS
Cover a whole finished piece of work in one call. Your summary becomes the authoritative record, so keep user intent, decisions, results and open points exact. Write it complete but without noise.${replaceBlocks}
`
}

export const SYSTEM = systemPrompt()
