import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build } from "esbuild"
import type { PluginConfig } from "../lib/config"

const repo = join(dirname(fileURLToPath(import.meta.url)), "..")
const root = mkdtempSync(join(tmpdir(), "dcp-config-defaults-"))
const previousEnv = {
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR,
}
delete process.env.OPENCODE_CONFIG_DIR
test.after(() => {
    for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    }
    rmSync(root, { recursive: true, force: true })
})

// lib/config imports jsonc-parser's ESM build, which tsx loads as CommonJS. The plugin
// is shipped bundled, so the test bundles the config module the same way.
const bundle = join(root, "config.mjs")
const result = await build({
    stdin: {
        contents: [
            'export { getConfig, CONFIG_SCHEMA_URL } from "./lib/config.ts"',
            'export { parse } from "jsonc-parser/lib/esm/main.js"',
        ].join("\n"),
        resolveDir: repo,
        loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
})
writeFileSync(bundle, result.outputFiles[0].text)

type ConfigModule = {
    getConfig(ctx: unknown): PluginConfig
    CONFIG_SCHEMA_URL: string
    parse(text: string, errors?: unknown[], options?: unknown): any
}

let loadCounter = 0
// The global config directory is read when the module loads, so each test home gets a
// fresh module instance.
async function loadConfig(home: string): Promise<ConfigModule> {
    process.env.XDG_CONFIG_HOME = join(home, "config")
    return import(`${pathToFileURL(bundle).href}?home=${loadCounter++}`)
}

let homeCounter = 0
function newHome(): { home: string; project: string } {
    const home = join(root, `home-${homeCounter++}`)
    const project = join(home, "project")
    mkdirSync(project, { recursive: true })
    return { home, project }
}

function ctx(directory: string) {
    return { directory, client: { tui: { showToast: () => undefined } } }
}

function plain<T>(value: T): T {
    return JSON.parse(JSON.stringify(value))
}

const { parse } = await loadConfig(newHome().home)

const EXPECTED_DEFAULTS = {
    enabled: true,
    autoUpdate: true,
    debug: false,
    pruneNotification: "detailed",
    pruneNotificationType: "chat",
    commands: {
        enabled: true,
        protectedTools: [
            "task",
            "skill",
            "todowrite",
            "todoread",
            "compress",
            "batch",
            "plan_enter",
            "plan_exit",
            "write",
            "edit",
        ],
    },
    manualMode: { enabled: false, automaticStrategies: true },
    turnProtection: { enabled: false, turns: 4 },
    experimental: { allowSubAgents: true, customPrompts: false },
    protectedFilePatterns: [],
    compress: {
        mode: "range",
        permission: "allow",
        showCompression: false,
        summaryBuffer: false,
        maxContextLimit: "80%",
        minContextLimit: "30%",
        nudgeFrequency: 10,
        iterationNudgeThreshold: 40,
        nudgeForce: "soft",
        // protectSubagentResults false removes "task" from the defaults.
        protectedTools: ["skill", "todowrite", "todoread"],
        protectTags: true,
        protectUserMessages: false,
        protectSubagentResults: false,
        modelMaxLimits: {},
        modelMinLimits: {},
    },
    strategies: {
        deduplication: { enabled: true, protectedTools: [] },
        purgeErrors: { enabled: true, turns: 4, protectedTools: [] },
    },
}

// Upstream v3.2.2 values of the settings whose default this fork changed. Upstream has no
// protectSubagentResults setting and always behaves as true.
const UPSTREAM_DEFAULTS: Record<string, unknown> = {
    "compress.maxContextLimit": 100000,
    "compress.minContextLimit": 50000,
    "compress.nudgeFrequency": 5,
    "compress.iterationNudgeThreshold": 15,
    "compress.summaryBuffer": true,
    "compress.protectTags": false,
    "compress.protectSubagentResults": true,
    "experimental.allowSubAgents": false,
}

function valueAt(object: any, path: string): unknown {
    return path.split(".").reduce((value, key) => value?.[key], object)
}

const readme = readFileSync(join(repo, "README.md"), "utf8")

function readmeSection(heading: string): string {
    const start = readme.indexOf(`\n${heading}\n`)
    assert.ok(start >= 0, `README section missing: ${heading}`)
    const next = readme.indexOf("\n### ", start + heading.length + 2)
    return readme.slice(start, next < 0 ? undefined : next)
}

function jsoncBlock(section: string): any {
    const match = section.match(/```jsonc\n([\s\S]*?)\n```/)
    assert.ok(match, "jsonc block missing")
    const errors: unknown[] = []
    const value = parse(match[1], errors, { allowTrailingComma: true })
    assert.deepEqual(errors, [])
    return value
}

test("defaults without any config file are the fork's defaults", async () => {
    const { home, project } = newHome()
    const { getConfig, CONFIG_SCHEMA_URL } = await loadConfig(home)
    const config = getConfig(ctx(project))

    assert.deepEqual(plain(config), EXPECTED_DEFAULTS)

    const created = readFileSync(join(home, "config", "opencode", "dcp.jsonc"), "utf8")
    assert.equal(
        CONFIG_SCHEMA_URL,
        "https://raw.githubusercontent.com/CelestialMatrix/opencode-dynamic-context-pruning/master/dcp.schema.json",
    )
    assert.deepEqual(JSON.parse(created), { $schema: CONFIG_SCHEMA_URL })
})

test("explicit values win, including upstream's old values", async () => {
    const { home, project } = newHome()
    mkdirSync(join(home, "config", "opencode"), { recursive: true })
    writeFileSync(
        join(home, "config", "opencode", "dcp.jsonc"),
        JSON.stringify({
            compress: {
                maxContextLimit: 100000,
                minContextLimit: 50000,
                nudgeFrequency: 5,
                iterationNudgeThreshold: 15,
                summaryBuffer: true,
                protectTags: false,
                protectSubagentResults: true,
            },
            experimental: { allowSubAgents: false, customPrompts: true },
        }),
    )
    mkdirSync(join(project, ".opencode"))
    writeFileSync(
        join(project, ".opencode", "dcp.jsonc"),
        '{ "compress": { "maxContextLimit": "60%", "nudgeFrequency": 3 } }',
    )

    const { getConfig } = await loadConfig(home)
    const globalOnly = getConfig(ctx(home))
    for (const [path, value] of Object.entries(UPSTREAM_DEFAULTS)) {
        assert.deepEqual(valueAt(globalOnly, path), value, path)
    }
    assert.equal(globalOnly.experimental.customPrompts, true)
    assert.deepEqual(globalOnly.compress.protectedTools, ["task", "skill", "todowrite", "todoread"])

    const withProject = getConfig(ctx(project))
    assert.equal(withProject.compress.maxContextLimit, "60%")
    assert.equal(withProject.compress.nudgeFrequency, 3)
    assert.equal(withProject.compress.minContextLimit, 50000)
    assert.equal(withProject.experimental.allowSubAgents, false)
})

test("dcp.schema.json states the same defaults and the fork's schema URL", async () => {
    const schema = JSON.parse(readFileSync(join(repo, "dcp.schema.json"), "utf8"))
    const { CONFIG_SCHEMA_URL } = await loadConfig(newHome().home)
    assert.equal(schema.$id, CONFIG_SCHEMA_URL)

    let checked = 0
    const walk = (properties: Record<string, any>, prefix: string) => {
        for (const [key, property] of Object.entries(properties)) {
            const path = prefix ? `${prefix}.${key}` : key
            if (property.properties) walk(property.properties, path)
            if (!("default" in property) || key === "protectedTools") continue
            // Object defaults list the defaults of their properties, which add to code defaults
            // for protectedTools lists.
            let expected = valueAt(EXPECTED_DEFAULTS, path) as any
            if (property.type === "object" && expected) {
                expected = Object.fromEntries(
                    Object.keys(property.default).map((name) => [
                        name,
                        name === "protectedTools" ? [] : expected[name],
                    ]),
                )
            }
            assert.deepEqual(property.default, expected, path)
            checked++
        }
    }
    walk(schema.properties, "")
    assert.ok(checked > 30, `only ${checked} schema defaults checked`)
})

test("README default configuration matches the code", async () => {
    const shown = jsoncBlock(
        readme.slice(readme.indexOf("<summary><strong>Default Configuration</strong>")),
    )
    const { CONFIG_SCHEMA_URL } = await loadConfig(newHome().home)
    assert.equal(shown.$schema, CONFIG_SCHEMA_URL)
    delete shown.$schema

    // The README shows the user-facing lists, which add to the built-in protected tools.
    const expected = plain(EXPECTED_DEFAULTS) as any
    expected.commands.protectedTools = []
    expected.compress.protectedTools = []
    // The per-model limits appear only as commented examples.
    delete expected.compress.modelMaxLimits
    delete expected.compress.modelMinLimits
    assert.deepEqual(shown, expected)
})

test("README table lists exactly the changed defaults, and its snippet restores upstream", async () => {
    const section = readmeSection("### Changed defaults")
    const rows = [...section.matchAll(/^\| `([\w.]+)` +\| `([^`]+)` +\| `([^`]+)` +\|/gm)]
    const table = Object.fromEntries(
        rows.map(([, path, fork, upstream]) => [path, [JSON.parse(fork), JSON.parse(upstream)]]),
    )

    assert.deepEqual(Object.keys(table).sort(), Object.keys(UPSTREAM_DEFAULTS).sort())
    for (const [path, [fork, upstream]] of Object.entries(table)) {
        assert.deepEqual(fork, valueAt(EXPECTED_DEFAULTS, path), path)
        assert.deepEqual(upstream, UPSTREAM_DEFAULTS[path], path)
        assert.notDeepEqual(fork, upstream, path)
    }

    const { home, project } = newHome()
    mkdirSync(join(home, "config", "opencode"), { recursive: true })
    writeFileSync(
        join(home, "config", "opencode", "dcp.jsonc"),
        section.match(/```jsonc\n([\s\S]*?)\n```/)![1],
    )
    const { getConfig } = await loadConfig(home)
    const restored = getConfig(ctx(project))
    for (const [path, value] of Object.entries(UPSTREAM_DEFAULTS)) {
        assert.deepEqual(valueAt(restored, path), value, path)
    }
})
