import type { IdFormat } from "../message-ids"

export function rangePrompt(format: IdFormat = "xml"): string {
    const compact = format === "compact"
    const message = compact ? "@4@" : "mNNNN"
    const block = compact ? "@b1@" : "bN"
    const placeholder = compact ? "@b1@" : "(bN)"
    return `Collapse a range in the conversation into a detailed summary.

THE SUMMARY
Your summary must be EXHAUSTIVE. Capture file paths, function signatures, decisions made, constraints discovered, key findings... EVERYTHING that maintains context integrity. This is not a brief note - it is an authoritative record so faithful that the original conversation adds no value.

USER INTENT FIDELITY
When the compressed range includes user messages, preserve the user's intent with extra care. Do not change scope, constraints, priorities, acceptance criteria, or requested outcomes.
Directly quote user messages when they are short enough to include safely. Direct quotes are preferred when they best preserve exact meaning.

Yet be LEAN. Strip away the noise: failed attempts that led nowhere, verbose tool outputs, back-and-forth exploration. What remains should be pure signal - golden nuggets of detail that preserve full understanding with zero ambiguity.

COMPRESSED BLOCK PLACEHOLDERS
When the selected range includes previously compressed blocks, use this exact placeholder format when referencing one:

- \`${placeholder}\`

Compressed block sections in context are clearly marked with a header:

- \`[Compressed conversation section]\`

${compact ? "Compressed block IDs look like `@b1@`, distinct from raw message IDs like `@4@`." : "Compressed block IDs always use the `bN` form (never `mNNNN`) and are represented in the same XML metadata tag format."}

Rules:

- Include every required block placeholder exactly once, except blocks you list in \`replaceBlockIds\` (see below).
- Do not invent placeholders for blocks outside the selected range.
- Treat \`${placeholder}\` placeholders as RESERVED TOKENS. Do not emit \`${placeholder}\` text anywhere except intentional placeholders.
- If you need to mention a block in prose, use plain text like \`compressed ${compact ? "block 1" : "bN"}\` (not as a placeholder).
- Preflight check before finalizing: the set of \`${placeholder}\` placeholders in your summary must exactly match the required set minus any replaced blocks, with no duplicates.

These placeholders are semantic references. They will be replaced with the full stored compressed block content when the tool processes your output.

FLOW PRESERVATION WITH PLACEHOLDERS
When you use compressed block placeholders, write the surrounding summary text so it still reads correctly AFTER placeholder expansion.

- Treat each placeholder as a stand-in for a full conversation segment, not as a short label.
- Ensure transitions before and after each placeholder preserve chronology and causality.
- Do not write text that depends on the placeholder staying literal (for example, "as noted in \`${compact ? "@b2@" : "(b2)"}\`").
- Your final meaning must be coherent once each placeholder is replaced with its full compressed block content.

REPLACING OR DROPPING EARLIER SUMMARIES
By default, every compressed block inside the range keeps its full text in the new summary (through its placeholder, or appended automatically when the placeholder is missing). Compressing over a block therefore frees nothing from that block.

When an earlier summary is no longer needed, or can be stated much shorter, list its block ID in \`replaceBlockIds\` of that range entry and write the replacement yourself:

- Your summary replaces the old text completely. Carry over everything from it that still matters.
- To drop a block that is entirely obsolete, use that block as both \`startId\` and \`endId\`, list it in \`replaceBlockIds\`, and write one line saying what it was and why it no longer matters.
- Only content that is no longer needed may be dropped or shortened: dead ends, superseded versions, finished work that nothing depends on anymore. User requirements, decisions and constraints that still apply are never obsolete; keep them.
- Do not put the placeholder of a replaced block in the summary.
- Only active blocks inside the range can be replaced. A block nested inside another block is replaced through its outer block.
- Protected user messages and protected tags from replaced blocks are re-attached automatically. Protected tool outputs (for example subagent results) inside replaced blocks are NOT re-attached: copy into your summary whatever from them still matters.
- Rewriting an earlier summary changes old context and can force a one-time full prompt cache rebuild. Do it when it frees a substantial amount, not for small savings.
- If you omit \`replaceBlockIds\`, nothing is replaced.

BOUNDARY IDS
You specify boundaries by ID using the injected IDs visible in the conversation:

- \`${message}\` IDs identify raw messages
- \`${block}\` IDs identify previously compressed blocks

${compact ? "Each message has an ID like `@4@`. Copy the whole marker, including both `@` characters, into `startId` and `endId`." : "Each message has an ID inside XML metadata tags like `<dcp-message-id>...</dcp-message-id>`."}
The same ID tag appears in every tool output of the message it belongs to — each unique ID identifies one complete message.
Treat these tags as boundary metadata only, not as tool result content.

Rules:

- Pick \`startId\` and \`endId\` directly from injected IDs in context.
- IDs must exist in the current visible context.
- \`startId\` must appear before \`endId\`.
- Do not invent IDs. Use only IDs that are present in context.

BATCHING
When multiple independent ranges are ready and their boundaries do not overlap, include all of them as separate entries in the \`content\` array of a single tool call. Each entry should have its own \`startId\`, \`endId\`, and \`summary\`.
`
}

export const COMPRESS_RANGE = rangePrompt()
