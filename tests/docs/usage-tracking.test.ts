import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { KNOWN_MODELS, isCurrentModelId, type KnownModelProvider } from "../../src/ai/models.js";
import { ENTRY_POINTS, publicSpecifier } from "../../scripts/lib/entry-points.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function read(relativePath: string): string {
  return readFileSync(resolve(repoRoot, relativePath), "utf8");
}

/** Extracts every fenced code block from a Markdown document, in order. */
function fencedBlocks(markdown: string): string[] {
  return [...markdown.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((match) => match[1] ?? "");
}

/** Collapses Markdown emphasis/backticks and whitespace so prose phrases match reliably. */
function prose(markdown: string): string {
  return markdown
    .replaceAll("`", " ")
    .replaceAll("*", " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when `block` imports `symbol` as a type from `specifier`. */
function importsTypeFrom(block: string, symbol: string, specifier: string): boolean {
  const escapedSpecifier = specifier.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const statement = new RegExp(`import\\s+([\\s\\S]*?)\\s+from\\s+"${escapedSpecifier}"`, "g");
  for (const match of block.matchAll(statement)) {
    const clause = match[1] ?? "";
    const imported = clause.match(/\{([\s\S]*)\}/)?.[1] ?? "";
    if (!new RegExp(`\\b${symbol}\\b`).test(imported)) {
      continue;
    }
    if (/^\s*type\s*\{/.test(clause) || new RegExp(`\\btype\\s+${symbol}\\b`).test(imported)) {
      return true;
    }
  }
  return false;
}

/** Returns the argument object text of every `.pricing({ … })` call in `block`. */
function pricingTables(block: string): string[] {
  return [...block.matchAll(/\.pricing\(\{([\s\S]*?)\}\)/g)].map((match) => match[1] ?? "");
}

function isKnownCurrentModelId(id: string): boolean {
  return (Object.keys(KNOWN_MODELS) as KnownModelProvider[]).some((provider) =>
    isCurrentModelId(provider, id),
  );
}

const PROVIDER_PRICING_DOCS = ["site/content/agents.md", "skills/pelen-ai/SKILL.md"];

describe("pricing examples use typed ModelPricing references (#104)", () => {
  it.each(PROVIDER_PRICING_DOCS)("%s imports type ModelPricing from @pelen/kit/ai", (file) => {
    expect(importsTypeFrom(read(file), "ModelPricing", "@pelen/kit/ai")).toBe(true);
  });

  it.each(PROVIDER_PRICING_DOCS)("%s documents .pricing() with typed constants, not literal rates", (file) => {
    const blocks = fencedBlocks(read(file)).filter((block) => block.includes(".pricing("));
    expect(blocks.length, `${file} must document .pricing()`).toBeGreaterThan(0);

    for (const block of blocks) {
      expect(block, `${file} must declare typed ModelPricing constants`).toMatch(
        /declare const \w+\s*:\s*ModelPricing/,
      );

      const tables = pricingTables(block);
      expect(tables.length, `${file} .pricing() call must pass a pricing table`).toBeGreaterThan(0);

      for (const table of tables) {
        expect(table, `${file} .pricing() must not embed inputPerMillionUsd rates`).not.toMatch(
          /\binputPerMillionUsd\s*:/,
        );
        expect(table, `${file} .pricing() must not embed outputPerMillionUsd rates`).not.toMatch(
          /\boutputPerMillionUsd\s*:/,
        );
        expect(table, `${file} .pricing() must not embed cachedInputPerMillionUsd rates`).not.toMatch(
          /\bcachedInputPerMillionUsd\s*:/,
        );

        const entries = [...table.matchAll(/^\s*"([^"]+)"\s*:\s*([^,\n]+?)\s*,?\s*$/gm)].map(
          (match) => ({ id: match[1] ?? "", value: (match[2] ?? "").trim() }),
        );
        expect(entries.length, `${file} .pricing() table must list model rates`).toBeGreaterThan(0);

        for (const entry of entries) {
          expect(
            /^[A-Za-z_$][\w$]*$/.test(entry.value),
            `${file} .pricing() entry for "${entry.id}" must reference a typed ModelPricing constant`,
          ).toBe(true);
          expect(
            isKnownCurrentModelId(entry.id),
            `${file} .pricing() entry "${entry.id}" must be a current KNOWN_MODELS id`,
          ).toBe(true);
        }
      }
    }
  });
});

const TESTING_DOCS = ["site/content/testing.md", "skills/pelen-testing/SKILL.md"];

describe("testing docs cover the default usage rig (#95)", () => {
  it.each(TESTING_DOCS)("%s documents the default recordingUsageLedger()", (file) => {
    const text = prose(read(file));

    expect(text).toContain("createTestRouter");
    expect(text, `${file} must name recordingUsageLedger`).toContain("recordingUsageLedger");
    expect(
      /recordingUsageLedger(?:\(\))?[^.]{0,160}default|default[^.]{0,160}recordingUsageLedger/.test(text),
      `${file} must document recordingUsageLedger() as the createTestRouter default`,
    ).toBe(true);
  });

  it.each(TESTING_DOCS)("%s documents the empty provider usage block on router.status()", (file) => {
    const text = prose(read(file));

    expect(text).toMatch(/rig\.router\.status\(|router\.status\(/);

    const blockIndex = text.search(/\busage\s+block\b/);
    expect(blockIndex, `${file} must document the provider usage block`).toBeGreaterThanOrEqual(0);
    const around = text.slice(Math.max(0, blockIndex - 200), blockIndex + 200);
    expect(
      /empty|zero|before (?:any )?requests/.test(around),
      `${file} must document that status() exposes an empty provider usage block`,
    ).toBe(true);
  });

  it.each(TESTING_DOCS)("%s documents queryable rig.usage.query() and clear()", (file) => {
    const text = prose(read(file));

    expect(text, `${file} must document usage.query()`).toContain("usage.query(");
    expect(text, `${file} must document usage.clear()`).toContain("usage.clear(");
  });
});

describe("usage cost components are catalogued", () => {
  const catalog = JSON.parse(read("site/content/components.json")) as {
    slug: string;
    name: string;
    export: string;
    description?: string;
    usage?: string;
  }[];

  it.each(["UsageCostPanel", "CostBadge"])("catalogues %s", (component) => {
    const entry = catalog.find((item) => item.export === component || item.name === component);
    expect(entry, `site/content/components.json must catalogue ${component}`).toBeDefined();
    expect(entry?.description?.trim().length ?? 0).toBeGreaterThan(0);
    expect(entry?.usage ?? "", `the ${component} usage snippet must show ${component}`).toContain(
      component,
    );
  });

  it("skills/pelen-ui/SKILL.md documents the panel, badge, formatters and controller", () => {
    const text = read("skills/pelen-ui/SKILL.md");

    for (const symbol of [
      "UsageCostPanel",
      "CostBadge",
      "formatCostUsd",
      "formatTokenCount",
      "createUsageCost",
    ]) {
      expect(text, `skills/pelen-ui/SKILL.md must document ${symbol}`).toContain(symbol);
    }
  });
});

describe("usage reporting is documented across the public Entry Points", () => {
  it("site/content/server.md documents usageFeature", () => {
    const text = read("site/content/server.md");

    expect(text).toContain("usageFeature");
    expect(text).toContain("/ai/usage");
  });

  it("site/content/rpc.md documents the usage router and client adapter", () => {
    const text = read("site/content/rpc.md");

    expect(text).toContain("createUsageTrpcRouter");
    expect(text).toContain("trpcUsageClient");
  });

  it("skills/pelen/SKILL.md mentions usageFeature and keeps 18 Entry Points", () => {
    const text = read("skills/pelen/SKILL.md");

    expect(text).toContain("usageFeature");
    expect(prose(text)).toContain("18 Entry Points");

    for (const entry of ENTRY_POINTS) {
      expect(text, `skills/pelen/SKILL.md must keep the ${publicSpecifier(entry)} Entry Point`).toContain(
        publicSpecifier(entry),
      );
    }
  });
});
