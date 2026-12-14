import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { listKnownModels } from "../../src/ai/models.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const consumer = resolve(repoRoot, ".model-ids-check/consumer.ts");
type Provider = "openai" | "anthropic" | "opencode-go" | "gemini";

let text = "";
let version = 0;
const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
  types: ["node"],
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  paths: {
    "@pelen/kit": [resolve(repoRoot, "dist/index.d.ts")],
    "@pelen/kit/ai": [resolve(repoRoot, "dist/ai/index.d.ts")],
    "@pelen/kit/eval/server": [resolve(repoRoot, "dist/eval/server/index.d.ts")],
  },
};
const service = ts.createLanguageService(
  {
    getCompilationSettings: () => options,
    getScriptFileNames: () => [consumer],
    getScriptVersion: (f) => (f === consumer ? String(version) : "0"),
    getScriptSnapshot: (f) => {
      const content = f === consumer ? text : ts.sys.readFile(f);
      return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content);
    },
    getCurrentDirectory: () => repoRoot,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: (f) => f === consumer || ts.sys.fileExists(f),
    readFile: (f) => (f === consumer ? text : ts.sys.readFile(f)),
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  },
  ts.createDocumentRegistry(),
);

function setSource(source: string) {
  text = source;
  version += 1;
}
function completionsAt(source: string): string[] {
  const position = source.indexOf("|");
  setSource(source.replace("|", ""));
  const result = service.getCompletionsAtPosition(consumer, position, {});
  return (result?.entries ?? [])
    .filter((entry) => entry.kind === ts.ScriptElementKind.string)
    .map((entry) => entry.name)
    .sort();
}
const current = (provider: Provider) =>
  listKnownModels({ provider, lifecycle: "current" }).map((m) => m.id).sort();
const nonCurrent = (provider: Provider) =>
  listKnownModels({ provider, lifecycle: ["deprecated", "retired"] }).map((m) => m.id);
const allCurrent = () =>
  [...new Set(listKnownModels({ lifecycle: "current" }).map((m) => m.id))].sort();

// TypeScript LanguageService completion against built `dist/` types (including
// `openai` SDK declarations) under CI V8 coverage exceeds Vitest's 5s default.
describe("ModelId editor completion (built dist types)", { timeout: 30_000 }, () => {
  it("has built declarations", () => {
    expect(existsSync(resolve(repoRoot, "dist/ai/models.d.ts")), "run `npm run build` first").toBe(true);
  });

  it.each([
    ["openai", 'import { openai } from "@pelen/kit/ai";\nopenai({ defaultModel: "|" });\n'],
    ["anthropic", 'import { anthropic } from "@pelen/kit/ai";\nanthropic({ defaultModel: "|" });\n'],
    ["opencode-go", 'import { opencodeGo } from "@pelen/kit/ai";\nopencodeGo({ defaultModel: "|" });\n'],
    ["gemini", 'import { gemini } from "@pelen/kit/ai";\ngemini({ defaultModel: "|" });\n'],
    ["openai", 'import { createRouter } from "@pelen/kit";\ncreateRouter({ providers: [{ kind: "openai", defaultModel: "|" }] });\n'],
    ["gemini", 'import { createRouter } from "@pelen/kit";\ncreateRouter({ providers: [{ kind: "gemini", defaultModel: "|" }] });\n'],
  ] as const)("completes only current %s IDs", (provider, source) => {
    const names = completionsAt(source);
    expect(names).toEqual(current(provider));
    for (const old of nonCurrent(provider)) expect(names).not.toContain(old);
  });

  it("completes every current ID for router.complete({ model }) and judge routes", () => {
    expect(
      completionsAt('import type { Router } from "@pelen/kit/ai";\ndeclare const router: Router;\nvoid router.complete({ messages: [], model: "|" });\n'),
    ).toEqual(allCurrent());
    expect(
      completionsAt('import type { JudgeRouteConfig } from "@pelen/kit/eval/server";\nconst route: JudgeRouteConfig = { model: "|" };\nvoid route;\n'),
    ).toEqual(allCurrent());
  });

  it("offers nothing for openaiCompatible and custom providers", () => {
    expect(completionsAt('import { openaiCompatible } from "@pelen/kit/ai";\nopenaiCompatible({ baseURL: "http://localhost:8000/v1", defaultModel: "|" });\n')).toEqual([]);
    expect(completionsAt('import { custom } from "@pelen/kit/ai";\ncustom({ id: "x", transport: {} as never, defaultModel: "|" });\n')).toEqual([]);
  });

  it("still compiles deprecated, retired and arbitrary IDs", () => {
    setSource(
      [
        'import { anthropic, gemini, openai } from "@pelen/kit/ai";',
        'openai({ defaultModel: "gpt-4o-mini" });',
        'openai({ defaultModel: "my-finetune" });',
        'anthropic({ defaultModel: "claude-sonnet-4-5" });',
        'gemini({ defaultModel: "gemini-4-argon" });',
        'gemini({ defaultModel: "gemini-2.5-pro" });',
        'gemini({ defaultModel: "my-private-gemini" });',
        "",
      ].join("\n"),
    );
    const diagnostics = [...service.getSyntacticDiagnostics(consumer), ...service.getSemanticDiagnostics(consumer)];
    expect(diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "))).toEqual([]);
  });

  it("suggests exactly the four current Gemini IDs and hides deprecated ones", () => {
    const names = completionsAt('import { gemini } from "@pelen/kit/ai";\ngemini({ defaultModel: "|" });\n');
    expect(names).toEqual([
      "gemini-3.5-flash",
      "gemini-3.8-flash",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
    ]);
    for (const old of ["gemini-4-argon", "gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"]) {
      expect(names).not.toContain(old);
    }
  });

  it("keeps Gemini @deprecated tags and the open string branch in the emitted declarations", () => {
    const dts = readFileSync(resolve(repoRoot, "dist/ai/models.d.ts"), "utf8");
    expect(dts).toContain("@deprecated Use `gemini-4-carbon`.");
    expect(dts).toContain("@deprecated Use `gemini-4-hydrogen`.");
    expect(dts).toContain("@deprecated Use `gemini-3.8-flash`.");
    expect(dts).toContain('readonly "gemini-4-argon": KnownModelEntry<"deprecated">;');
    // `gemini-4-argon` intentionally carries no retiresOn date in its lifecycle metadata.
    expect(dts).not.toContain("@deprecated Use `gemini-4-carbon`. Retires");
    expect(dts).toMatch(/CurrentModelId<P> \| \(string & \{\}\)/);
  });

  it("keeps @deprecated tags and the open string branch in the emitted declarations", () => {
    const dts = readFileSync(resolve(repoRoot, "dist/ai/models.d.ts"), "utf8");
    expect(dts).toContain("@deprecated Use `gpt-6-luna`.");
    expect(dts).toContain("@deprecated Use `claude-opus-5-5`. Retires 2027-01-22.");
    expect(dts).toMatch(/CurrentModelId<P> \| \(string & \{\}\)/);
  });
});
