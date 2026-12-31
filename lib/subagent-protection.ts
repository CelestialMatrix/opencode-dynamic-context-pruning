import type { PluginConfig } from "./config"

export const SUBAGENT_TOOL_NAMES: ReadonlySet<string> = new Set(["task", "subagent"])

// compress.protectedTools is merged as a union with the defaults, so a user
// cannot remove the default "task" entry by listing tools. The
// compress.protectSubagentResults switch does: unless it is true, completed
// subagent outputs are not appended verbatim to compression summaries. The fork's
// default is false; true restores upstream's behaviour.
export function applySubagentResultProtection(config: PluginConfig): PluginConfig {
    if (config.compress.protectSubagentResults === true) {
        return config
    }
    config.compress.protectedTools = config.compress.protectedTools.filter(
        (name) => !SUBAGENT_TOOL_NAMES.has(name),
    )
    return config
}
