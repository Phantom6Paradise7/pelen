import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const doc = readFileSync(resolve(root, "site/content/ai.md"), "utf8");
const skill = readFileSync(resolve(root, "skills/pelen-ai/SKILL.md"), "utf8");

describe("AI router docs: Cloudflare Workers", () => {
  const worker = doc.slice(doc.indexOf("Where there is no process environment")).match(/```ts\n([\s\S]*?)```/)![1]!;
  const moduleScope = worker.slice(0, worker.indexOf("export default"));
  const handlerBody = worker.slice(worker.indexOf("export default"));

  it("builds the router once per env with module-scope cooldowns, never per request", () => {
    expect(moduleScope).toContain("const cooldowns = memoryCooldownStore()");
    expect(moduleScope).toContain("new WeakMap<object, Router>()");
    expect(handlerBody).toContain("routers.get(env)");
    expect(handlerBody).toContain("routers.set(env, router)");
    expect(handlerBody).toContain("pelen({ env, cooldowns,");
    expect(handlerBody).not.toContain("memoryCooldownStore(");
  });

  it("rejects unauthenticated requests with a secret read from env before spending the API key", () => {
    expect(handlerBody).toContain('readEnv("API_TOKEN", env)');
    expect(handlerBody).toContain("status: 401");
    expect(handlerBody.indexOf("status: 401")).toBeLessThan(handlerBody.indexOf("router.complete("));
  });

  it("teaches the same pattern in the pelen-ai skill", () => {
    expect(skill).toContain("const cooldowns = memoryCooldownStore()");
    expect(skill).toContain("once per `env`");
    expect(skill).not.toContain("cooldowns: memoryCooldownStore()");
  });
});

describe("AI router docs: Google Gemini", () => {
  it("documents the native gemini() provider, its provider kind, models and schema support", () => {
    for (const needle of [
      "gemini(",
      "google-gemini",
      "gemini-4-hydrogen",
      "responseJsonSchema",
      "RouterConfig.pricing",
    ]) {
      expect(doc, `site/content/ai.md should mention ${needle}`).toContain(needle);
    }
  });

  it("documents the Gemini credential precedence and Credential Source fallback", () => {
    expect(doc).toContain("GEMINI_API_KEY");
    expect(doc).toContain("GOOGLE_API_KEY");
    expect(doc).toContain("credentialSource");
    expect(doc.indexOf("GEMINI_API_KEY"), "GEMINI_API_KEY is checked before GOOGLE_API_KEY").toBeLessThan(
      doc.indexOf("GOOGLE_API_KEY"),
    );
  });

  it("teaches header-based API-key auth and never a ?key= query parameter", () => {
    expect(doc).toContain("x-goog-api-key");
    expect(doc).not.toContain("?key=");
  });
});

describe("Key resolution wording", () => {
  const sources = {
    "site/content/index.md": readFileSync(resolve(root, "site/content/index.md"), "utf8"),
    "AGENTS.md": readFileSync(resolve(root, "AGENTS.md"), "utf8"),
    "skills/pelen/SKILL.md": readFileSync(resolve(root, "skills/pelen/SKILL.md"), "utf8"),
  };

  it("describes apiKey, Env Source and Credential Source instead of environment variables only", () => {
    for (const [file, text] of Object.entries(sources)) {
      expect(text, file).not.toMatch(/environment variables only|strictly (from|in) (server )?environment variables/i);
      for (const needle of ["`apiKey`", "Env Source", "Credential Source", "openCodeAuthFile()"]) {
        expect(text, `${file} should mention ${needle}`).toContain(needle);
      }
    }
  });
});
