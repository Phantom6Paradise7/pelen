import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KNOWN_MODEL_PATTERNS, findKnownModels, listKnownModels } from "../../src/ai/models.js";
import { loadApiModel, typesEntries } from "../../scripts/lib/api-model.mjs";
import { renderApiReferenceMarkdown } from "../../scripts/lib/api-reference.mjs";
import { createMemoryContext, generatedApiReference } from "../../scripts/lib/docs-sync/index.mjs";
import { findingsOf, fixtureContext, md, pick } from "./helpers.js";

const registry = { patterns: Object.values(KNOWN_MODEL_PATTERNS).flat(), find: findKnownModels, list: () => listKnownModels() };
const modelIds = { exclude: ["src/ai/models.ts", "docs/adr/**", "tests/**"], tablePath: "src/ai/models.ts", registry: async () => registry };
const scan = (files: Record<string, string>, now = new Date("2026-12-10T00:00:00Z")) =>
  findingsOf("model-ids", fixtureContext(files, { now, config: { modelIds } }));

describe("model-ids gate: Google Gemini IDs", () => {
  it("accepts current Gemini IDs", async () => {
    expect(
      await scan({
        "docs/a.md": md(["Use gemini-4-hydrogen for fast calls and gemini-3.8-flash for long context."]),
      }),
    ).toEqual([]);
  });

  it("flags the deprecated Gemini 4 Argon ID with its replacement", async () => {
    const out = await scan({ "docs/a.md": md(["Replace gemini-4-argon with the flagship."]) });
    expect(out.map((f) => [f.code, f.subject, f.line])).toEqual([["MODEL_DEPRECATED", "gemini-4-argon", 1]]);
    expect(out[0]!.message).toBe("`gemini-4-argon` is a deprecated gemini model in KNOWN_MODELS.");
    expect(out[0]!.fix).toContain("`gemini-4-carbon`");
  });

  it("flags unknown Gemini-shaped IDs", async () => {
    const out = await scan({ "docs/a.md": md(["Try gemini-99-unknown here."]) });
    expect(out.map((f) => [f.code, f.subject, f.line, f.column])).toEqual([["MODEL_UNKNOWN", "gemini-99-unknown", 1, 5]]);
    expect(out[0]!.message).toContain("`gemini-99-unknown`");
  });

  it("ignores the google-gemini provider kind and gemini-* allowlist globs", async () => {
    expect(
      await scan({
        "docs/a.md": md(["provider: google-gemini", 'gemini({ defaultModel: "gemini-4-hydrogen", allow: ["gemini-*"] })']),
      }),
    ).toEqual([]);
  });

  it("excludes sentence punctuation following a Gemini ID", async () => {
    expect(await scan({ "docs/a.md": md(["Use gemini-3.5-flash."]) })).toEqual([]);
  });
});

describe("model-ids gate", () => {
  it("flags a deprecated ID in prose with its replacement", async () => {
    const out = await scan({ "docs/a.md": md(["# AI", "", "Use gpt-4o-mini for cheap calls."]) });
    expect(out.map(pick)).toEqual([{ gate: "model-ids", severity: "error", code: "MODEL_DEPRECATED", file: "docs/a.md", line: 3, column: 5 }]);
    expect(out[0]!.message).toBe("`gpt-4o-mini` is a deprecated openai model in KNOWN_MODELS.");
    expect(out[0]!.fix).toBe("replace with `gpt-6-luna` (src/ai/models.ts lists current IDs).");
  });

  it("flags a retired ID inside a JSON string", async () => {
    const json = JSON.stringify([{ slug: "x", usage: 'route({ model: "claude-3-5-sonnet-latest" })' }], null, 2);
    const out = await scan({ "docs/components.json": json });
    expect(out.map((f) => [f.code, f.file, f.line])).toEqual([["MODEL_RETIRED", "docs/components.json", 4]]);
    expect(out[0]!.fix).toContain("`claude-sonnet-5-5`");
  });

  it("reports unknown model-shaped IDs with a family suggestion", async () => {
    const out = await scan({ "docs/a.md": md(["Try gpt-9-x today."]) });
    expect(out.map((f) => [f.code, f.line, f.column])).toEqual([["MODEL_UNKNOWN", 1, 5]]);
    expect(out[0]!.fix).toBe("add it to KNOWN_MODELS in src/ai/models.ts (with its lifecycle) or use `gpt-6.2-sol`.");
    expect((await scan({ "docs/a.md": md(["claude-3-7-sonnet-20250219"]) }))[0]!.fix).toContain("`claude-sonnet-5-5`");
  });

  it("accepts current, proxied, prefixed and custom IDs", async () => {
    expect(
      await scan({
        "docs/a.md": md([
          "Serve qwen via vLLM, or opencode-go/glm-5.4, or gpt-6-luna.",
          "opencodeGo can route claude-sonnet-5-5 too; local-model and claude-code are not model IDs.",
        ]),
      }),
    ).toEqual([]);
  });

  it("honours reasoned ignore markers and rejects reasonless ones", async () => {
    expect(await scan({ "docs/a.md": md(["<!-- docs-check-ignore model-ids: migration guide names the old ID gpt-4o -->", "Replace gpt-4o-mini with gpt-6-luna."]) })).toEqual([]);
    const out = await scan({ "docs/a.md": md(["<!-- docs-check-ignore model-ids -->", "Replace gpt-4o-mini."]) });
    expect(out.map((f) => [f.code, f.line])).toEqual([["IGNORE_WITHOUT_REASON", 1], ["MODEL_DEPRECATED", 2]]);
  });

  it("scans source strings, honours code ignore markers, and skips excluded files", async () => {
    const hint = `const hint = 'e.g. {"model":"gpt-4o-mini"}';`;
    expect((await scan({ "src/ui/x.tsx": `${hint}\n` })).map((f) => [f.code, f.file, f.line])).toEqual([["MODEL_DEPRECATED", "src/ui/x.tsx", 1]]);
    expect(await scan({ "src/ui/x.tsx": `// docs-check-ignore model-ids: fixture\n${hint}\n` })).toEqual([]);
    expect(await scan({ "src/ai/models.ts": '"gpt-4o": {}\n' })).toEqual([]);
  });

  it("scans the docs site's own TypeScript sources for deprecated IDs (C4)", async () => {
    const out = await findingsOf(
      "model-ids",
      createMemoryContext({
        files: { "site/src/registry/demo.ts": 'export const demo = { model: "glm-5" };\n' },
        now: new Date("2026-12-10T00:00:00Z"),
        config: { modelIds },
      }),
    );
    expect(out.map((f) => [f.code, f.file, f.line])).toEqual([["MODEL_DEPRECATED", "site/src/registry/demo.ts", 1]]);
    expect(out[0]!.fix).toContain("`glm-5.4`");
  });

  it("reports every ID on a line with its own column", async () => {
    const out = await scan({ "docs/a.md": md(["gpt-4o and o3-mini"]) });
    expect(out.map((f) => [f.code, f.column])).toEqual([["MODEL_DEPRECATED", 1], ["MODEL_DEPRECATED", 12]]);
  });

  it("flags deprecated entries whose retiresOn has passed (KNOWN_MODELS_STALE)", async () => {
    const table = readFileSync("src/ai/models.ts", "utf8");
    const expectedLine = table.split("\n").findIndex((l) => /^\s*"claude-opus-4-5"\s*:\s*\{/.test(l)) + 1;
    const out = await scan({ "src/ai/models.ts": table }, new Date("2027-01-22T00:00:00Z"));
    expect(out.map(pick)).toEqual([{ gate: "model-ids", severity: "error", code: "KNOWN_MODELS_STALE", file: "src/ai/models.ts", line: expectedLine, column: undefined }]);
    expect(out[0]!.subject).toBe("anthropic/claude-opus-4-5");
    expect(out[0]!.fix).toContain('lifecycle: "retired"');
    expect(await scan({ "src/ai/models.ts": table }, new Date("2027-01-21T00:00:00Z"))).toEqual([]);
  });

  it("locates a stale entry in its own provider block and names that provider in the fix (H1)", async () => {
    const table = [
      "export const KNOWN_MODELS = {",
      "  openai: {",
      '    "gpt-6-luna": { lifecycle: "current", label: "GPT-6 Luna" },',
      "  },",
      '  "opencode-go": {',
      '    "gpt-6-luna": { lifecycle: "deprecated", label: "GPT-6 Luna (via OpenCode Go)", retiresOn: "2026-01-01" },',
      "  },",
      "};",
      "",
    ].join("\n");
    const stale = { provider: "opencode-go", id: "gpt-6-luna", lifecycle: "deprecated" as const, replacement: "glm-5.4", retiresOn: "2026-01-01" };
    const out = await findingsOf(
      "model-ids",
      fixtureContext(
        { "src/ai/models.ts": table },
        {
          now: new Date("2027-02-01T00:00:00Z"),
          config: {
            modelIds: {
              exclude: ["src/ai/models.ts", "tests/**"],
              tablePath: "src/ai/models.ts",
              registry: async () => ({ patterns: [], find: () => [], list: () => [stale] }),
            },
          },
        },
      ),
    );
    expect(out.map((f) => [f.code, f.line])).toEqual([["KNOWN_MODELS_STALE", 6]]);
    expect(out[0]!.fix).toContain("opencode-go");
  });

  it("locates a duplicate ID in its own const provider block, and omits the line when no block matches (A5)", async () => {
    const table = [
      "const OPENAI: OpenAIKnownModels = {",
      '  "gpt-6-luna": { lifecycle: "current", label: "GPT-6 Luna" },',
      "};",
      "",
      "const OPENCODE_GO: OpenCodeGoKnownModels = {",
      '  "gpt-6-luna": { lifecycle: "deprecated", label: "GPT-6 Luna (via OpenCode Go)", retiresOn: "2026-01-01" },',
      "};",
      "",
    ].join("\n");
    const stale = (provider: string) => ({ provider, id: "gpt-6-luna", lifecycle: "deprecated" as const, replacement: "glm-5.4", retiresOn: "2026-01-01" });
    const run = (provider: string) =>
      findingsOf(
        "model-ids",
        fixtureContext(
          { "src/ai/models.ts": table },
          {
            now: new Date("2027-02-01T00:00:00Z"),
            config: {
              modelIds: {
                exclude: ["src/ai/models.ts"],
                tablePath: "src/ai/models.ts",
                registry: async () => ({ patterns: [], find: () => [], list: () => [stale(provider)] }),
              },
            },
          },
        ),
      );
    expect((await run("opencode-go")).map((f) => [f.code, f.line])).toEqual([["KNOWN_MODELS_STALE", 6]]);
    const orphan = await run("anthropic");
    expect(orphan.map((f) => f.code)).toEqual(["KNOWN_MODELS_STALE"]);
    expect(orphan[0]!.line).toBeUndefined();
  });

  it("keeps the KNOWN_MODELS_STALE message date-free so fingerprints are stable (H2)", async () => {
    const table = readFileSync("src/ai/models.ts", "utf8");
    const feb1 = await scan({ "src/ai/models.ts": table }, new Date("2027-02-01T00:00:00Z"));
    const feb8 = await scan({ "src/ai/models.ts": table }, new Date("2027-02-08T00:00:00Z"));
    expect(feb1.map((f) => f.message)).toEqual(feb8.map((f) => f.message));
    expect(feb1[0]!.message).not.toContain("today is");
  });

  it("flags deprecated and retired model IDs in generated API reference TSDoc examples while honouring modelIds.exclude", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pelen-api-model-ids-"));
    try {
      mkdirSync(join(dir, "dist/ai"), { recursive: true });
      mkdirSync(join(dir, "src/ai"), { recursive: true });
      const pkg = {
        name: "@fixture/api-model-ids",
        version: "0.0.0",
        exports: {
          ".": { types: "./dist/index.d.ts" },
          "./ai": { types: "./dist/ai/index.d.ts" },
        },
      };
      writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2));
      writeFileSync(join(dir, "dist/index.d.ts"), 'export * from "./ai/index.js";\n');
      writeFileSync(join(dir, "dist/ai/index.d.ts"), 'export * from "./models.js";\nexport * from "./router.js";\n');
      writeFileSync(
        join(dir, "dist/ai/models.d.ts"),
        [
          "/**",
          " * Known Models table entry for gpt-4o-mini.",
          " * @deprecated Use `gpt-6-luna`.",
          " */",
          "export declare const EXCLUDED_TABLE: string;",
          "//# sourceMappingURL=models.d.ts.map",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "dist/ai/models.d.ts.map"),
        JSON.stringify({
          version: 3,
          file: "models.d.ts",
          sourceRoot: "",
          sources: ["../../src/ai/models.ts"],
          names: [],
          mappings: "AAAA;AAAA;AAAA;AAAA;AAAA",
        }),
      );
      writeFileSync(
        join(dir, "dist/ai/router.d.ts"),
        [
          "/**",
          " * Routes a prompt.",
          " * @example",
          " * ```ts",
          ' * const fast = "gpt-5-mini";',
          ' * const legacy = "claude-3-5-sonnet-latest";',
          " * ```",
          " */",
          "export declare function routePrompt(): void;",
          "",
        ].join("\n"),
      );

      const ctx = createMemoryContext({
        files: {},
        repoRoot: dir,
        packageJson: pkg,
        now: new Date("2026-12-10T00:00:00Z"),
        config: {
          corpus: [generatedApiReference({ id: "api-reference" })],
          modelIds,
        },
      });

      const out = await findingsOf("model-ids", ctx);
      expect(out.map((f) => [f.code, f.file, f.subject])).toEqual([
        ["MODEL_DEPRECATED", "site/generated/docs/api/ai.md", "gpt-5-mini"],
        ["MODEL_RETIRED", "site/generated/docs/api/ai.md", "claude-3-5-sonnet-latest"],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports exact 1-based lines matching renderApiReferenceMarkdown for generated API reference findings (F6)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pelen-api-model-ids-lines-"));
    try {
      mkdirSync(join(dir, "dist/ai"), { recursive: true });
      mkdirSync(join(dir, "src/ai"), { recursive: true });
      const pkg = {
        name: "@fixture/api-model-ids-lines",
        version: "0.0.0",
        exports: {
          ".": { types: "./dist/index.d.ts" },
          "./ai": { types: "./dist/ai/index.d.ts" },
        },
      };
      writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2));
      writeFileSync(join(dir, "dist/index.d.ts"), 'export * from "./ai/index.js";\n');
      writeFileSync(join(dir, "dist/ai/index.d.ts"), 'export * from "./models.js";\nexport * from "./router.js";\n');
      writeFileSync(
        join(dir, "dist/ai/models.d.ts"),
        [
          "/**",
          " * Excluded helper mentioning gpt-4o-mini before routePrompt alphabetically.",
          " * @example",
          " * ```ts",
          ' * const old = "gpt-4o";',
          " * ```",
          " */",
          "export declare function aExcludedHelper(): void;",
          "//# sourceMappingURL=models.d.ts.map",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "dist/ai/models.d.ts.map"),
        JSON.stringify({
          version: 3,
          file: "models.d.ts",
          sourceRoot: "",
          sources: ["../../src/ai/models.ts"],
          names: [],
          mappings: "AAAA;AAAA;AAAA;AAAA;AAAA;AAAA;AAAA;AAAA",
        }),
      );
      writeFileSync(
        join(dir, "dist/ai/router.d.ts"),
        [
          "/**",
          " * Routes a prompt.",
          " * @example",
          " * ```ts",
          ' * const fast = "gpt-5-mini";',
          ' * const legacy = "claude-3-5-sonnet-latest";',
          " * ```",
          " */",
          "export declare function routePrompt(): void;",
          "",
        ].join("\n"),
      );

      const model = loadApiModel({ packageRoot: dir, entries: typesEntries(pkg, dir) });
      const rendered = renderApiReferenceMarkdown(model, "ai");
      const renderedLines = rendered.split("\n");
      const gptLineIdx = renderedLines.findIndex((l) => l.includes("gpt-5-mini"));
      const claudeLineIdx = renderedLines.findIndex((l) => l.includes("claude-3-5-sonnet-latest"));
      expect(gptLineIdx).toBeGreaterThan(0);
      expect(claudeLineIdx).toBeGreaterThan(gptLineIdx);

      const ctx = createMemoryContext({
        files: {},
        repoRoot: dir,
        packageJson: pkg,
        now: new Date("2026-12-10T00:00:00Z"),
        config: {
          corpus: [generatedApiReference({ id: "api-reference" })],
          modelIds,
        },
      });

      const out = await findingsOf("model-ids", ctx);
      expect(out.map((f) => [f.code, f.file, f.subject, f.line, f.column])).toEqual([
        [
          "MODEL_DEPRECATED",
          "site/generated/docs/api/ai.md",
          "gpt-5-mini",
          gptLineIdx + 1,
          renderedLines[gptLineIdx]!.indexOf("gpt-5-mini") + 1,
        ],
        [
          "MODEL_RETIRED",
          "site/generated/docs/api/ai.md",
          "claude-3-5-sonnet-latest",
          claudeLineIdx + 1,
          renderedLines[claudeLineIdx]!.indexOf("claude-3-5-sonnet-latest") + 1,
        ],
      ]);
      for (const finding of out) {
        expect(renderedLines[finding.line! - 1]).toContain(finding.subject!);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blanks excluded member rows and member blocks inside non-excluded symbols while preserving line numbers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pelen-api-model-ids-members-"));
    try {
      mkdirSync(join(dir, "dist/ai"), { recursive: true });
      mkdirSync(join(dir, "src/ai"), { recursive: true });
      const pkg = {
        name: "@fixture/api-model-ids-members",
        version: "0.0.0",
        exports: {
          ".": { types: "./dist/index.d.ts" },
          "./ai": { types: "./dist/ai/index.d.ts" },
        },
      };
      writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2));
      writeFileSync(join(dir, "dist/index.d.ts"), 'export * from "./ai/index.js";\n');
      writeFileSync(join(dir, "dist/ai/index.d.ts"), 'export * from "./router.js";\n');
      writeFileSync(
        join(dir, "dist/ai/models.d.ts"),
        [
          "export interface ExcludedBase {",
          "  /**",
          "   * Legacy alias for gpt-4o-mini.",
          "   * @remarks",
          "   * First paragraph mentioning gpt-4o.",
          "   *",
          "   * Second paragraph mentioning o3-mini.",
          "   * @example",
          "   * ```ts",
          '   * const legacy = "gpt-4.1";',
          "   * ```",
          "   */",
          "  legacyField: string;",
          "}",
          "//# sourceMappingURL=models.d.ts.map",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "dist/ai/models.d.ts.map"),
        JSON.stringify({
          version: 3,
          file: "models.d.ts",
          sourceRoot: "",
          sources: ["../../src/ai/models.ts"],
          names: [],
          mappings: "AAAA;AAAA;AAAA;AAAA;AAAA;AAAA;AAAA;AAAA;AAAA;AAAA;AAAA;AAAA;AAAA;AAAA",
        }),
      );
      writeFileSync(
        join(dir, "dist/ai/router.d.ts"),
        [
          'import type { ExcludedBase } from "./models.js";',
          "/**",
          " * Router configuration.",
          " * @example",
          " * ```ts",
          ' * const fast = "gpt-5-mini";',
          " * ```",
          " */",
          "export interface RouterConfig extends ExcludedBase {",
          "  /** Active model id (`gpt-6-luna`). */",
          "  activeField: string;",
          "}",
          "",
        ].join("\n"),
      );

      const model = loadApiModel({ packageRoot: dir, entries: typesEntries(pkg, dir) });
      const rendered = renderApiReferenceMarkdown(model, "ai");
      const renderedLines = rendered.split("\n");
      const gptLineIdx = renderedLines.findIndex((l) => l.includes("gpt-5-mini"));
      expect(gptLineIdx).toBeGreaterThan(0);

      const ctx = createMemoryContext({
        files: {},
        repoRoot: dir,
        packageJson: pkg,
        now: new Date("2026-12-10T00:00:00Z"),
        config: {
          corpus: [generatedApiReference({ id: "api-reference" })],
          modelIds,
        },
      });

      const out = await findingsOf("model-ids", ctx);
      expect(out.map((f) => [f.code, f.file, f.subject, f.line, f.column])).toEqual([
        [
          "MODEL_DEPRECATED",
          "site/generated/docs/api/ai.md",
          "gpt-5-mini",
          gptLineIdx + 1,
          renderedLines[gptLineIdx]!.indexOf("gpt-5-mini") + 1,
        ],
      ]);
      expect(renderedLines[out[0]!.line! - 1]).toContain("gpt-5-mini");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
