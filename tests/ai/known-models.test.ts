import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, expectTypeOf, it } from "vitest";
import * as ai from "../../src/ai/index.js";
import * as root from "../../src/index.js";
import {
  KNOWN_MODELS,
  KNOWN_MODEL_PATTERNS,
  findKnownModels,
  getKnownModel,
  isCurrentModelId,
  listKnownModels,
  type CurrentModelId,
  type KnownModelId,
  type ModelId,
} from "../../src/ai/models.js";
import { DEFAULT_MODEL_PRICING } from "../../src/ai/usage/pricing.js";

const ids = (provider: "openai" | "anthropic" | "opencode-go" | "gemini", lifecycle?: "current" | "deprecated" | "retired") =>
  listKnownModels({ provider, ...(lifecycle ? { lifecycle } : {}) }).map((m) => m.id);

describe("Known Models", () => {
  it("seeds the 2026-12-10 lifecycle tables in table order", () => {
    expect(ids("openai", "current")).toEqual([
      "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-astra", "gpt-6-luna",
    ]);
    expect(ids("openai", "deprecated")).toEqual([
      "gpt-4o", "gpt-4.1", "gpt-5", "gpt-4o-mini", "gpt-4.1-mini", "gpt-4.1-nano", "o3-mini", "o4-mini", "gpt-5-mini",
    ]);
    expect(ids("anthropic", "current")).toEqual([
      "claude-fable-5-2", "claude-fable-5-1", "claude-fable-5",
      "claude-mythos-5-2", "claude-mythos-5-1", "claude-mythos-5",
      "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6",
      "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6",
      "claude-haiku-5-5", "claude-haiku-4-5",
    ]);
    expect(ids("anthropic", "deprecated")).toEqual(["claude-opus-4-5"]);
    expect(ids("anthropic", "retired")).toEqual([
      "claude-sonnet-4-5", "claude-opus-4-1", "claude-opus-4-0", "claude-opus-4", "claude-3-opus",
      "claude-sonnet-4-0", "claude-sonnet-4", "claude-3-7-sonnet-latest", "claude-3-5-sonnet-latest",
      "claude-3-5-haiku-latest", "claude-3-haiku",
    ]);
    expect(ids("opencode-go", "current")).toEqual([
      "glm-5.4", "glm-5.3", "glm-5.3-flash", "deepseek-v4-pro", "deepseek-v4.1-flash", "kimi-k3.1-pro", "kimi-k3",
      "minimax-m3", "qwen3.8-max", "qwen3.8-flash", "mimo-v2.6-pro", "hy4-flash", "gpt-6-luna", "claude-haiku-5-5",
    ]);
    expect(ids("opencode-go", "deprecated")).toEqual(["glm-5", "glm-5.2"]);
    expect(ids("gemini", "current")).toEqual([
      "gemini-4-carbon", "gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.5-flash",
    ]);
    expect(ids("gemini", "deprecated")).toEqual([
      "gemini-4-argon", "gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash",
    ]);
    expect(Object.keys(KNOWN_MODELS.openai)).toHaveLength(15);
    expect(Object.keys(KNOWN_MODELS.anthropic)).toHaveLength(28);
    expect(Object.keys(KNOWN_MODELS["opencode-go"])).toHaveLength(16);
    expect(Object.keys(KNOWN_MODELS.gemini)).toHaveLength(9);
  });

  it("gives every non-current entry a current replacement and well-formed dates", () => {
    for (const model of listKnownModels()) {
      for (const date of [model.deprecatedOn, model.retiresOn]) {
        if (date !== undefined) expect(date, `${model.provider}/${model.id}`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
      if (model.lifecycle === "current") {
        expect(model.replacement, model.id).toBeUndefined();
        expect(model.family, `${model.id} needs a family`).toBeTruthy();
        continue;
      }
      expect(model.replacement, `${model.provider}/${model.id}`).toBeTruthy();
      expect(findKnownModels(model.replacement!).some((m) => m.lifecycle === "current"), model.replacement).toBe(true);
    }
    expect(getKnownModel("anthropic", "claude-mythos-5-2")?.note).toBe("verified organizations only");
  });

  it("looks up models by provider, with and without a provider prefix", () => {
    expect(getKnownModel("anthropic", "claude-sonnet-4-5")).toEqual({
      provider: "anthropic", id: "claude-sonnet-4-5", lifecycle: "retired", label: "Claude Sonnet 4.5",
      family: "sonnet", replacement: "claude-sonnet-5-5", retiresOn: "2026-11-30",
    });
    expect(getKnownModel("anthropic", "claude-opus-4-5")).toMatchObject({ lifecycle: "deprecated", retiresOn: "2027-01-22", replacement: "claude-opus-5-5" });
    expect(getKnownModel("opencode-go", "opencode-go/glm-5")).toMatchObject({ lifecycle: "deprecated", replacement: "glm-5.4" });
    expect(getKnownModel("gemini", "gemini/gemini-4-argon")).toMatchObject({ lifecycle: "deprecated", replacement: "gemini-4-carbon" });
    expect(getKnownModel("gemini", "gemini/gemini-4-argon")?.retiresOn).toBeUndefined();
    expect(getKnownModel("openai", "nope")).toBeUndefined();
    expect(getKnownModel("nope", "gpt-6-luna")).toBeUndefined();
    expect(getKnownModel("openai", "toString")).toBeUndefined();
    expect(findKnownModels("gpt-6-luna").map((m) => m.provider)).toEqual(["openai", "opencode-go"]);
    expect(findKnownModels("opencode-go/claude-haiku-5-5").map((m) => m.provider)).toEqual(["anthropic", "opencode-go"]);
    expect(findKnownModels("claude-sonnet-5-5").map((m) => m.provider)).toEqual(["anthropic"]);
    expect(isCurrentModelId("openai", "gpt-6-luna")).toBe(true);
    expect(isCurrentModelId("openai", "gpt-4o-mini")).toBe(false);
    expect(isCurrentModelId("openai", "my-finetune")).toBe(false);
    expect(listKnownModels({ lifecycle: ["deprecated", "retired"] })).toHaveLength(28);
  });

  it("is deep-frozen", () => {
    expect(Object.isFrozen(KNOWN_MODELS)).toBe(true);
    expect(Object.isFrozen(KNOWN_MODELS.openai)).toBe(true);
    expect(Object.isFrozen(KNOWN_MODELS.openai["gpt-6-luna"])).toBe(true);
    expect(Object.isFrozen(KNOWN_MODELS.gemini)).toBe(true);
    expect(Object.isFrozen(listKnownModels())).toBe(true);
    expect(Object.isFrozen(KNOWN_MODEL_PATTERNS.openai)).toBe(true);
    expect(Object.isFrozen(KNOWN_MODEL_PATTERNS.gemini)).toBe(true);
  });

  it("has patterns that fully match every known ID and ignore custom IDs", () => {
    const patterns = Object.values(KNOWN_MODEL_PATTERNS).flat();
    for (const model of listKnownModels()) {
      expect(patterns.some((p) => p.exec(model.id)?.[0] === model.id), model.id).toBe(true);
    }
    for (const custom of ["qwen", "local-model", "claude-code", "my-finetune"]) {
      expect(patterns.some((p) => p.test(custom)), custom).toBe(false);
    }
  });

  it("has patterns that never capture trailing sentence punctuation", () => {
    const patterns = Object.values(KNOWN_MODEL_PATTERNS).flat();
    const firstMatch = (text: string) =>
      patterns.map((p) => p.exec(text)).filter((m) => m !== null).sort((a, b) => a.index - b.index || b[0].length - a[0].length)[0]?.[0];
    expect(firstMatch("Use gpt-6-luna.")).toBe("gpt-6-luna");
    expect(firstMatch("Use `gpt-4o-mini`.")).toBe("gpt-4o-mini");
    expect(firstMatch("gpt-6.2-sol, then")).toBe("gpt-6.2-sol");
    expect(firstMatch("pick claude-sonnet-5-5-")).toBe("claude-sonnet-5-5");
    expect(firstMatch("try glm-5.4... or not")).toBe("glm-5.4");
    expect(firstMatch("(deepseek-v4.1-flash).")).toBe("deepseek-v4.1-flash");
  });

  it("covers every provider table in lookups", () => {
    expect(new Set(listKnownModels().map((model) => model.provider))).toEqual(new Set(Object.keys(KNOWN_MODELS)));
  });

  it("recognizes Gemini model IDs and ignores provider names", () => {
    const matched = (text: string) =>
      KNOWN_MODEL_PATTERNS.gemini.map((pattern) => pattern.exec(text)).filter((match) => match !== null).sort((a, b) => a.index - b.index || b[0].length - a[0].length)[0]?.[0];
    expect(matched("gemini-4-hydrogen")).toBe("gemini-4-hydrogen");
    expect(matched("gemini-3.8-flash")).toBe("gemini-3.8-flash");
    expect(matched("Use gemini-3.5-flash.")).toBe("gemini-3.5-flash");
    expect(matched("google-gemini")).toBeUndefined();
    expect(matched("gemini-*")).toBeUndefined();
  });

  it.each([
    ["gemini-4-hydrogen", { inputPerMillionUsd: 1.5, outputPerMillionUsd: 7.5, cachedInputPerMillionUsd: 0.075 }],
    ["gemini-3.8-flash", { inputPerMillionUsd: 1.5, outputPerMillionUsd: 7.5, cachedInputPerMillionUsd: 0.15 }],
    ["gemini-3.5-flash", { inputPerMillionUsd: 1.5, outputPerMillionUsd: 9, cachedInputPerMillionUsd: 0.15 }],
    ["gemini-4-argon", { inputPerMillionUsd: 4, outputPerMillionUsd: 20, cachedInputPerMillionUsd: 0.2 }],
    ["gemini-2.5-pro", { inputPerMillionUsd: 1.25, outputPerMillionUsd: 10 }],
    ["gemini-2.5-flash", { inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5 }],
    ["gemini-2.5-flash-lite", { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.4, cachedInputPerMillionUsd: 0.01 }],
  ])("prices %s at its paid-tier rates", (id, expected) => {
    expect(DEFAULT_MODEL_PRICING[id]).toEqual(expected);
  });

  it("does not invent prices for unpriced Gemini models", () => {
    expect(DEFAULT_MODEL_PRICING["gemini-4-carbon"]).toBeUndefined();
    expect(DEFAULT_MODEL_PRICING["gemini-2.0-flash"]).toBeUndefined();
  });

  it("names only Known Models in DEFAULT_MODEL_PRICING", () => {
    for (const key of Object.keys(DEFAULT_MODEL_PRICING)) {
      expect(findKnownModels(key).length, `pricing key ${key} is not in KNOWN_MODELS`).toBeGreaterThan(0);
    }
  });

  it("keeps src/ai/models.ts free of imports", () => {
    const text = readFileSync(resolve(process.cwd(), "src/ai/models.ts"), "utf8");
    const sf = ts.createSourceFile("models.ts", text, ts.ScriptTarget.ES2023, true);
    const offenders: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node)) offenders.push(node.getText(sf));
      if (ts.isExportDeclaration(node) && node.moduleSpecifier) offenders.push(node.getText(sf));
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(sf) === "require")) offenders.push(node.getText(sf));
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(offenders).toEqual([]);
  });

  it("re-exports Known Models from @pelen/kit/ai and the root", () => {
    expect(ai.KNOWN_MODELS).toBe(KNOWN_MODELS);
    expect(root.getKnownModel).toBe(getKnownModel);
    for (const name of ["KNOWN_MODELS", "KNOWN_MODEL_PATTERNS", "findKnownModels", "getKnownModel", "isCurrentModelId", "listKnownModels"]) {
      expect(Object.keys(ai), name).toContain(name);
    }
  });

  it("types current, known and open model IDs", () => {
    expectTypeOf<CurrentModelId<"openai">>().toEqualTypeOf<
      "gpt-6.2-sol" | "gpt-6.2-astra" | "gpt-6.1-sol" | "gpt-6.1-terra" | "gpt-6-astra" | "gpt-6-luna"
    >();
    expectTypeOf<"gpt-4o-mini">().toMatchTypeOf<KnownModelId<"openai">>();
    expectTypeOf<"gpt-4o-mini">().not.toMatchTypeOf<CurrentModelId<"openai">>();
    expectTypeOf<"claude-sonnet-4-5">().not.toMatchTypeOf<CurrentModelId<"anthropic">>();
    expectTypeOf<"gpt-6-luna">().toMatchTypeOf<CurrentModelId<"opencode-go">>();
    expectTypeOf<"my-finetune">().toMatchTypeOf<ModelId<"openai">>();
    expectTypeOf<CurrentModelId<"gemini">>().toEqualTypeOf<
      "gemini-4-carbon" | "gemini-4-hydrogen" | "gemini-3.8-flash" | "gemini-3.5-flash"
    >();
    expectTypeOf<"gemini-4-argon">().toMatchTypeOf<KnownModelId<"gemini">>();
    expectTypeOf<"gemini-4-argon">().not.toMatchTypeOf<CurrentModelId<"gemini">>();
    expectTypeOf<"gemini-custom-preview">().toMatchTypeOf<ModelId<"gemini">>();
    expectTypeOf<ModelId>().toMatchTypeOf<string>();
  });
});
