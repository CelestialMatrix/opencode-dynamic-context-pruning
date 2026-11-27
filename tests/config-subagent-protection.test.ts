import assert from "node:assert/strict"
import test from "node:test"
import { applySubagentResultProtection } from "../lib/subagent-protection"
import type { PluginConfig } from "../lib/config"

function configWith(compress: Partial<PluginConfig["compress"]>): PluginConfig {
    return {
        compress: {
            protectedTools: ["task", "skill", "todowrite", "todoread", "subagent", "my_tool"],
            ...compress,
        },
        strategies: {
            deduplication: { enabled: true, protectedTools: ["task"] },
            purgeErrors: { enabled: true, turns: 4, protectedTools: ["task"] },
        },
    } as unknown as PluginConfig
}

test("subagent results stay protected by default (unchanged upstream behaviour)", () => {
    for (const value of [true, undefined]) {
        const config = configWith({ protectSubagentResults: value as boolean })
        applySubagentResultProtection(config)
        assert.deepEqual(config.compress.protectedTools, [
            "task",
            "skill",
            "todowrite",
            "todoread",
            "subagent",
            "my_tool",
        ])
    }
})

test("protectSubagentResults false removes task/subagent from compress protection only", () => {
    const config = configWith({ protectSubagentResults: false })
    applySubagentResultProtection(config)
    assert.deepEqual(config.compress.protectedTools, ["skill", "todowrite", "todoread", "my_tool"])
    assert.deepEqual(config.strategies.deduplication.protectedTools, ["task"])
    assert.deepEqual(config.strategies.purgeErrors.protectedTools, ["task"])
})
