import type { IdFormat } from "../message-ids"

export function messagePrompt(format: IdFormat = "xml"): string {
    const compact = format === "compact"
    const message = compact ? "@4@" : "mNNNN"
    return `Collapse selected individual messages in the conversation into detailed summaries.

THE SUMMARY
Your summary must be EXHAUSTIVE. Capture file paths, function signatures, decisions made, constraints discovered, key findings, tool outcomes, and user intent details that matter... EVERYTHING that preserves the value of the selected message after the raw message is removed.
Yet be LEAN. Strip away the noise: verbose tool output and repetition. Obsolete content (dead ends, superseded versions, outdated tool output) gets a line or two saying what it was and why it no longer matters; a message without significant decisions, code changes or user requirements gets one line. User requirements and decisions that still apply are never obsolete.

USER INTENT FIDELITY
When a selected message contains user intent, preserve that intent with extra care. Do not change scope, constraints, priorities, acceptance criteria, or requested outcomes.
Directly quote short user instructions when that best preserves exact meaning.

MESSAGE IDS
You specify individual raw messages by ID using the injected IDs visible in the conversation:

- \`${message}\` IDs identify raw messages

${compact ? "Each message has an ID like `@7@ [high]`." : 'Each message has an ID inside XML metadata tags like `<dcp-message-id priority="high">m0007</dcp-message-id>`.'}
The same ID tag appears in every tool output of the message it belongs to — each unique ID identifies one complete message.
Treat these tags as message metadata only, not as content to summarize. ${compact ? "Copy the whole ID, including both `@` characters, into `messageId`, without the priority label." : "Use only the inner `mNNNN` value as the `messageId`."}
${compact ? "The `[low]`, `[medium]`, and `[high]` labels indicate relative context cost." : "The `priority` attribute indicates relative context cost."} When you compress finished work, start with its high-priority messages.
Compress earlier compress-tool results only within a broader compression pass, with a minimal summary. Never call the compress tool just to re-compress them.
Messages marked as \`${compact ? "@blocked@" : "<dcp-message-id>BLOCKED</dcp-message-id>"}\` cannot be compressed.

Rules:

- Pick each \`messageId\` directly from injected IDs visible in context.
- Only use raw message IDs of the form \`${message}\`.
- ${compact ? "Ignore priority labels when copying an ID: use `@7@`, not `@7@ [high]`. Summary IDs like `@b1@` are not valid message targets." : "Ignore XML attributes such as `priority` when copying the ID; use only the inner `mNNNN` value."}
- Do not invent IDs. Use only IDs that are present in context.

BATCHING
Select MANY messages in a single tool call when they are safe to compress.
Each entry should summarize exactly one message, and the tool can receive as many entries as needed in one batch.

GENERAL CLEANUP
Use the topic "general cleanup" for broad cleanup passes.
During general cleanup, compress medium and high-priority messages whose work is finished and that the active task no longer needs.
Optimize for reducing context footprint, not for grouping messages by topic.
Do not compress away still-active instructions, unresolved questions, or constraints that are likely to matter soon.
Prioritize the earliest messages in the context as they will be the least relevant to the active task.
General cleanup supplements normal compression passes; it is not the primary form of compression.
`
}

export const COMPRESS_MESSAGE = messagePrompt()
