import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PelenError } from "../../../src/ai/errors.js";
import { detectEnvIn } from "../../../src/ai/env.js";
import { openCodeAuthFile } from "../../../src/ai/fs/index.js";
import {
  anthropic,
  createRuntimeProvider,
  custom,
  gemini,
  lmstudio,
  openai,
  openaiCompatible,
  opencodeGo,
} from "../../../src/ai/providers/index.js";
import { describeMissingCredential, resolveCredential } from "../../../src/ai/providers/credentials.js";
import type { StreamEvent, Transport } from "../../../src/ai/types.js";

const MANAGED_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "HOME",
  "OPENAI_API_KEY",
  "OPENCODE_API_KEY",
  "USERPROFILE",
  "XDG_DATA_HOME",
] as const;

const CREDENTIAL_ENV_KEYS = new Set<string>([
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "HOME",
  "OPENAI_API_KEY",
  "OPENCODE_API_KEY",
  "USERPROFILE",
]);

const savedEnv = new Map<string, string | undefined>();
const temporaryDirectories: string[] = [];

function withEnv(
  overrides: Readonly<Record<string, string | undefined>>,
  run: () => Promise<void>,
): Promise<void> {
  const previous = new Map<string, string | undefined>();

  for (const [name, value] of Object.entries(overrides)) {
    previous.set(name, process.env[name]);
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }

  return run().finally(() => {
    for (const [name, value] of previous) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });
}

function countCredentialEnvReads(run: () => void): number {
  const realEnv = process.env;
  let reads = 0;

  const probe = new Proxy(realEnv, {
    get(target, property, receiver) {
      if (typeof property === "string" && CREDENTIAL_ENV_KEYS.has(property)) {
        reads += 1;
      }
      return Reflect.get(target, property, receiver) as string | undefined;
    },
  });

  Object.defineProperty(process, "env", {
    value: probe,
    configurable: true,
    writable: true,
    enumerable: true,
  });

  try {
    run();
  } finally {
    Object.defineProperty(process, "env", {
      value: realEnv,
      configurable: true,
      writable: true,
      enumerable: true,
    });
  }

  return reads;
}

async function makeDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "pelen-credentials-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function writeAuthJson(payload: unknown): Promise<string> {
  const directory = await makeDirectory();
  const file = join(directory, "auth.json");
  await writeFile(file, JSON.stringify(payload), "utf8");
  return file;
}

async function writeRawAuthFile(contents: string): Promise<string> {
  const directory = await makeDirectory();
  const file = join(directory, "auth.json");
  await writeFile(file, contents, "utf8");
  return file;
}

function stubTransport(): Transport {
  return {
    async complete() {
      return {
        route: { provider: "custom-provider", model: "custom-model" },
        text: "",
        toolCalls: [],
        finishReason: "stop",
      };
    },
    stream(): AsyncIterable<StreamEvent> {
      throw new PelenError("internal");
    },
    listModels(): Promise<readonly never[]> {
      return Promise.resolve([]);
    },
  };
}

beforeEach(() => {
  savedEnv.clear();
  for (const key of MANAGED_ENV_KEYS) {
    savedEnv.set(key, process.env[key]);
    delete process.env[key];
  }
});

afterEach(async () => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("resolveCredential", () => {
  describe("opencode go", () => {
    it("prefers an explicit API key over the environment and the auth file", async () => {
      process.env.OPENCODE_API_KEY = "env-key";
      const authFile = await writeAuthJson({ "opencode-go": { key: "file-key" } });

      const credential = await resolveCredential(
        opencodeGo({
          defaultModel: "deepseek-v4.1-flash",
          apiKey: "explicit-key",
          credentialSource: openCodeAuthFile({ path: authFile }),
        }),
      );

      expect(credential).toBe("explicit-key");
    });

    it("prefers OPENCODE_API_KEY over the configured auth file", async () => {
      process.env.OPENCODE_API_KEY = "env-key";
      const authFile = await writeAuthJson({ "opencode-go": { key: "file-key" } });

      const credential = await resolveCredential(
        opencodeGo({
          defaultModel: "deepseek-v4.1-flash",
          credentialSource: openCodeAuthFile({ path: authFile }),
        }),
      );

      expect(credential).toBe("env-key");
    });

    it("reads only the opencode-go key from the auth file", async () => {
      const authFile = await writeAuthJson({
        openai: { key: "openai-key" },
        "opencode-go": { key: "go-key" },
        opencode: { key: "zen-key" },
      });

      const credential = await resolveCredential(
        opencodeGo({
          defaultModel: "deepseek-v4.1-flash",
          credentialSource: openCodeAuthFile({ path: authFile }),
        }),
      );

      expect(credential).toBe("go-key");
    });

    it("ignores unrelated auth file entries", async () => {
      const authFile = await writeAuthJson({
        openai: { key: "openai-key" },
        opencode: { key: "zen-key" },
      });

      const credential = await resolveCredential(
        opencodeGo({
          defaultModel: "deepseek-v4.1-flash",
          credentialSource: openCodeAuthFile({ path: authFile }),
        }),
      );

      expect(credential).toBeUndefined();
    });

    it("returns undefined for a missing auth file", async () => {
      const directory = await makeDirectory();
      const authFile = join(directory, "does-not-exist.json");

      await expect(
        resolveCredential(
          opencodeGo({
            defaultModel: "deepseek-v4.1-flash",
            credentialSource: openCodeAuthFile({ path: authFile }),
          }),
        ),
      ).resolves.toBeUndefined();
    });

    it("returns undefined for a malformed auth file", async () => {
      const authFile = await writeRawAuthFile("this is not json");

      await expect(
        resolveCredential(
          opencodeGo({
            defaultModel: "deepseek-v4.1-flash",
            credentialSource: openCodeAuthFile({ path: authFile }),
          }),
        ),
      ).resolves.toBeUndefined();
    });

    it("returns undefined for an auth file without an opencode-go key", async () => {
      const authFile = await writeAuthJson({ "opencode-go": { type: "oauth" } });

      await expect(
        resolveCredential(
          opencodeGo({
            defaultModel: "deepseek-v4.1-flash",
            credentialSource: openCodeAuthFile({ path: authFile }),
          }),
        ),
      ).resolves.toBeUndefined();
    });

    it("reads the default auth path under the isolated home directory", async () => {
      const home = await makeDirectory();
      const authDirectory = join(home, ".local", "share", "opencode");
      await mkdir(authDirectory, { recursive: true });
      await writeFile(
        join(authDirectory, "auth.json"),
        JSON.stringify({ "opencode-go": { key: "home-key" } }),
        "utf8",
      );

      await withEnv({ HOME: home, USERPROFILE: home }, async () => {
        const credential = await resolveCredential(
          opencodeGo({
            defaultModel: "deepseek-v4.1-flash",
            credentialSource: openCodeAuthFile(),
          }),
        );
        expect(credential).toBe("home-key");
      });
    });

    it("core never reads auth.json without a Credential Source", async () => {
      const home = await makeDirectory();
      await mkdir(join(home, ".local", "share", "opencode"), { recursive: true });
      await writeFile(
        join(home, ".local", "share", "opencode", "auth.json"),
        JSON.stringify({ "opencode-go": { key: "home-key" } }),
        "utf8",
      );
      await withEnv({ HOME: home, USERPROFILE: home, OPENCODE_API_KEY: undefined }, async () => {
        await expect(
          resolveCredential(opencodeGo({ defaultModel: "deepseek-v4.1-flash" })),
        ).resolves.toBeUndefined();
        await expect(
          resolveCredential(
            opencodeGo({
              defaultModel: "deepseek-v4.1-flash",
              credentialSource: openCodeAuthFile(),
            }),
          ),
        ).resolves.toBe("home-key");
      });
    });

    it("adds the openCodeAuthFile migration hint for OpenCode Go", async () => {
      const runtime = createRuntimeProvider(opencodeGo({ defaultModel: "deepseek-v4.1-flash" }), {
        env: {},
      });
      const error = (await runtime
        .transportFor({ provider: "opencode-go", model: "deepseek-v4.1-flash" })
        .catch((caught: unknown) => caught)) as PelenError;
      expect(error.code).toBe("auth");
      expect(error.message).toContain('credentialSource: openCodeAuthFile() from "@pelen/kit/ai/fs"');
    });
  });

  describe("cloud providers", () => {
    it("prefers an explicit OpenAI key over the environment", async () => {
      process.env.OPENAI_API_KEY = "env-openai";

      await expect(
        resolveCredential(openai({ defaultModel: "gpt-test", apiKey: "explicit-openai" })),
      ).resolves.toBe("explicit-openai");
    });

    it("reads OPENAI_API_KEY only for OpenAI", async () => {
      process.env.OPENAI_API_KEY = "openai-key";
      process.env.ANTHROPIC_API_KEY = "anthropic-key";
      process.env.OPENCODE_API_KEY = "go-key";

      await expect(resolveCredential(openai({ defaultModel: "gpt-test" }))).resolves.toBe(
        "openai-key",
      );
    });

    it("returns undefined for OpenAI without OPENAI_API_KEY", async () => {
      process.env.ANTHROPIC_API_KEY = "anthropic-key";
      process.env.OPENCODE_API_KEY = "go-key";

      await expect(
        resolveCredential(openai({ defaultModel: "gpt-test" })),
      ).resolves.toBeUndefined();
    });

    it("prefers an explicit Anthropic key over the environment", async () => {
      process.env.ANTHROPIC_API_KEY = "env-anthropic";

      await expect(
        resolveCredential(anthropic({ defaultModel: "claude-test", apiKey: "explicit-anthropic" })),
      ).resolves.toBe("explicit-anthropic");
    });

    it("reads ANTHROPIC_API_KEY only for Anthropic", async () => {
      process.env.OPENAI_API_KEY = "openai-key";
      process.env.ANTHROPIC_API_KEY = "anthropic-key";
      process.env.OPENCODE_API_KEY = "go-key";

      await expect(resolveCredential(anthropic({ defaultModel: "claude-test" }))).resolves.toBe(
        "anthropic-key",
      );
    });

    it("returns undefined for Anthropic without ANTHROPIC_API_KEY", async () => {
      process.env.OPENAI_API_KEY = "openai-key";
      process.env.OPENCODE_API_KEY = "go-key";

      await expect(
        resolveCredential(anthropic({ defaultModel: "claude-test" })),
      ).resolves.toBeUndefined();
    });
  });

  describe("gemini", () => {
    it("prefers apiKey, then GEMINI_API_KEY, then GOOGLE_API_KEY, then the Credential Source", async () => {
      const source = vi.fn(async () => "from-source");

      await expect(
        resolveCredential(
          gemini({
            defaultModel: "gemini-4-hydrogen",
            apiKey: "  explicit-key  ",
            credentialSource: source,
          }),
          { env: { GEMINI_API_KEY: "env-gemini", GOOGLE_API_KEY: "env-google" } },
        ),
      ).resolves.toBe("explicit-key");
      expect(source).not.toHaveBeenCalled();

      await expect(
        resolveCredential(gemini({ defaultModel: "gemini-4-hydrogen", credentialSource: source }), {
          env: { GEMINI_API_KEY: "  env-gemini  ", GOOGLE_API_KEY: "env-google" },
        }),
      ).resolves.toBe("env-gemini");
      expect(source).not.toHaveBeenCalled();

      await expect(
        resolveCredential(gemini({ defaultModel: "gemini-4-hydrogen", credentialSource: source }), {
          env: { GOOGLE_API_KEY: "  env-google  " },
        }),
      ).resolves.toBe("env-google");
      expect(source).not.toHaveBeenCalled();

      await expect(
        resolveCredential(gemini({ defaultModel: "gemini-4-hydrogen", credentialSource: source }), {
          env: {},
        }),
      ).resolves.toBe("from-source");

      await expect(
        resolveCredential(gemini({ defaultModel: "gemini-4-hydrogen" }), { env: {} }),
      ).resolves.toBeUndefined();
    });

    it("treats a blank apiKey and a blank GEMINI_API_KEY as missing", async () => {
      await expect(
        resolveCredential(gemini({ defaultModel: "gemini-4-hydrogen", apiKey: "   " }), {
          env: { GEMINI_API_KEY: " ", GOOGLE_API_KEY: "env-google" },
        }),
      ).resolves.toBe("env-google");
    });

    it("lets an explicit provider env override the router env", async () => {
      const source = vi.fn(async () => "from-source");

      // A provider Env Source wins outright: the router's GEMINI_API_KEY and
      // GOOGLE_API_KEY are never consulted.
      await expect(
        resolveCredential(
          gemini({ defaultModel: "gemini-4-hydrogen", env: {}, credentialSource: source }),
          { env: { GEMINI_API_KEY: "router-gemini", GOOGLE_API_KEY: "router-google" } },
        ),
      ).resolves.toBe("from-source");
      expect(source).toHaveBeenCalledWith({ provider: "gemini", kind: "gemini", env: {} });

      // A provider env with only GOOGLE_API_KEY never sees the router's GEMINI_API_KEY.
      await expect(
        resolveCredential(
          gemini({ defaultModel: "gemini-4-hydrogen", env: { GOOGLE_API_KEY: "provider-google" } }),
          { env: { GEMINI_API_KEY: "router-gemini" } },
        ),
      ).resolves.toBe("provider-google");
    });

    it("never falls back to the ambient environment with an explicit Env Source", async () => {
      await withEnv(
        { GEMINI_API_KEY: "ambient-gemini", GOOGLE_API_KEY: "ambient-google" },
        async () => {
          await expect(
            resolveCredential(gemini({ defaultModel: "gemini-4-hydrogen" }), { env: {} }),
          ).resolves.toBeUndefined();
          await expect(
            resolveCredential(gemini({ defaultModel: "gemini-4-hydrogen" })),
          ).resolves.toBe("ambient-gemini");
        },
      );
    });

    it("treats throwing, rejecting, and blank Credential Sources as missing without leaking messages", async () => {
      const throwing = (): string => {
        throw new Error("vault down sk-test-leak");
      };
      const rejecting = async (): Promise<string> => {
        throw new Error("vault down sk-test-leak");
      };

      for (const credentialSource of [throwing, rejecting, () => "   "]) {
        await expect(
          resolveCredential(gemini({ defaultModel: "gemini-4-hydrogen", credentialSource }), {
            env: {},
          }),
        ).resolves.toBeUndefined();
      }

      const hint = describeMissingCredential(
        gemini({ defaultModel: "gemini-4-hydrogen", credentialSource: throwing }),
        { env: {} },
      );
      expect(hint).toBeDefined();
      expect(hint).not.toContain("vault down");
      expect(hint).not.toContain("sk-test-leak");
    });

    it("passes the provider id, kind and Env Source to the Credential Source", async () => {
      const source = vi.fn(async () => "from-source");
      const env = { GEMINI_API_KEY: undefined, GOOGLE_API_KEY: undefined };

      await expect(
        resolveCredential(
          gemini({ id: "google", defaultModel: "gemini-4-hydrogen", credentialSource: source }),
          { env },
        ),
      ).resolves.toBe("from-source");

      expect(source).toHaveBeenCalledWith({ provider: "google", kind: "gemini", env });
    });

    it("describes missing credentials by source name only", () => {
      const hint = describeMissingCredential(gemini({ defaultModel: "gemini-4-hydrogen" }), {
        env: {},
      });
      expect(hint).toBeDefined();
      expect(hint).toContain("apiKey");
      expect(hint).toContain("GEMINI_API_KEY");
      expect(hint).toContain("GOOGLE_API_KEY");
      expect(hint).toContain("credentialSource");

      const withSource = describeMissingCredential(
        gemini({ defaultModel: "gemini-4-hydrogen", credentialSource: () => undefined }),
        { env: {} },
      );
      expect(withSource).toContain("the configured credentialSource");

      const detected = describeMissingCredential(gemini({ defaultModel: "gemini-4-hydrogen" }));
      expect(detected).toContain("the detected runtime environment");
    });

    it("suggests --allow-env for denied Gemini environment reads", () => {
      const denied = {
        Deno: {
          env: {
            get(): string | undefined {
              throw new Error("PermissionDenied");
            },
          },
        },
      };
      const allowed = { Deno: { env: { get: (): string | undefined => undefined } } };

      try {
        expect(detectEnvIn(denied, "GEMINI_API_KEY")).toBeUndefined();
        expect(detectEnvIn(denied, "GOOGLE_API_KEY")).toBeUndefined();

        const hint = describeMissingCredential(gemini({ defaultModel: "gemini-4-hydrogen" }));
        expect(hint).toMatch(/--allow-env[^\n]*GEMINI_API_KEY/);
        expect(hint).toMatch(/--allow-env[^\n]*GOOGLE_API_KEY/);
        // An explicit Env Source never gets the Deno suffix.
        expect(
          describeMissingCredential(gemini({ defaultModel: "gemini-4-hydrogen" }), { env: {} }),
        ).not.toContain("--allow-env");
      } finally {
        detectEnvIn(allowed, "GEMINI_API_KEY");
        detectEnvIn(allowed, "GOOGLE_API_KEY");
      }
    });
  });

  describe("local providers", () => {
    it("uses an explicit compatible key", async () => {
      await expect(
        resolveCredential(
          openaiCompatible({
            defaultModel: "local-model",
            baseURL: "http://127.0.0.1:1234/v1",
            apiKey: "local-key",
          }),
        ),
      ).resolves.toBe("local-key");
    });

    it("falls back to a local placeholder that never comes from cloud env vars", async () => {
      process.env.OPENAI_API_KEY = "cloud-openai";
      process.env.ANTHROPIC_API_KEY = "cloud-anthropic";
      process.env.OPENCODE_API_KEY = "cloud-go";

      const credential = await resolveCredential(
        openaiCompatible({ defaultModel: "local-model", baseURL: "http://127.0.0.1:1234/v1" }),
      );

      expect(typeof credential).toBe("string");
      expect(credential).toBeTruthy();
      expect(credential).not.toBe("cloud-openai");
      expect(credential).not.toBe("cloud-anthropic");
      expect(credential).not.toBe("cloud-go");
    });

    it("never leaves lmstudio unconfigured", async () => {
      const credential = await resolveCredential(lmstudio({ defaultModel: "local-model" }));

      expect(typeof credential).toBe("string");
      expect(credential).toBeTruthy();
    });

    it("treats custom providers as configured", async () => {
      const config = custom({
        id: "custom-provider",
        defaultModel: "custom-model",
        transport: stubTransport(),
      });

      await expect(resolveCredential(config)).resolves.toBeUndefined();
      await expect(createRuntimeProvider(config).isConfigured()).resolves.toBe(true);
    });

    it("reports cloud provider configured status lazily from resolved credentials", async () => {
      const runtime = createRuntimeProvider(openai({ defaultModel: "gpt-test" }));

      await expect(runtime.isConfigured()).resolves.toBe(false);

      process.env.OPENAI_API_KEY = "lazy-openai-key";
      await expect(runtime.isConfigured()).resolves.toBe(true);
    });
  });

  describe("laziness", () => {
    it("reads the auth file at operation time, not at construction time", async () => {
      const authFile = await writeAuthJson({ "opencode-go": { key: "first-key" } });
      const config = opencodeGo({
        defaultModel: "deepseek-v4.1-flash",
        credentialSource: openCodeAuthFile({ path: authFile }),
      });

      await writeFile(authFile, JSON.stringify({ "opencode-go": { key: "second-key" } }), "utf8");

      await expect(resolveCredential(config)).resolves.toBe("second-key");
    });

    it("constructs configurations without reading credential environment variables", () => {
      const transport = stubTransport();

      const reads = countCredentialEnvReads(() => {
        opencodeGo({ defaultModel: "deepseek-v4.1-flash" });
        openai({ defaultModel: "gpt-test" });
        anthropic({ defaultModel: "claude-test" });
        gemini({ defaultModel: "gemini-4-hydrogen" });
        openaiCompatible({ defaultModel: "local-model", baseURL: "http://127.0.0.1:1234/v1" });
        lmstudio({ defaultModel: "local-model" });
        custom({ id: "custom-provider", defaultModel: "custom-model", transport });
      });

      expect(reads).toBe(0);
    });

    it("imports src/providers/* without reading env vars, touching the filesystem, or calling fetch", async () => {
      const realEnv = process.env;
      // Node's ESM loader checks WATCH_REPORT_DEPENDENCIES when evaluating fresh modules.
      const nodeLoaderEnvKeys = new Set<string>(["WATCH_REPORT_DEPENDENCIES"]);
      const envReads: string[] = [];
      const fsCalls: string[] = [];
      const fetchSpy = vi.fn(async () => {
        throw new Error("unexpected network request during module import");
      });

      const envProbe = new Proxy(realEnv, {
        get(target, property, receiver) {
          if (typeof property === "string" && !nodeLoaderEnvKeys.has(property)) {
            envReads.push(property);
          }
          return Reflect.get(target, property, receiver) as string | undefined;
        },
      });

      vi.resetModules();

      vi.doMock("node:fs/promises", () => ({
        readFile: vi.fn((...args: unknown[]) => {
          fsCalls.push(`fs/promises.readFile(${String(args[0])})`);
          throw new Error("unexpected fs/promises.readFile during module import");
        }),
        stat: vi.fn((...args: unknown[]) => {
          fsCalls.push(`fs/promises.stat(${String(args[0])})`);
          throw new Error("unexpected fs/promises.stat during module import");
        }),
        access: vi.fn((...args: unknown[]) => {
          fsCalls.push(`fs/promises.access(${String(args[0])})`);
          throw new Error("unexpected fs/promises.access during module import");
        }),
        open: vi.fn((...args: unknown[]) => {
          fsCalls.push(`fs/promises.open(${String(args[0])})`);
          throw new Error("unexpected fs/promises.open during module import");
        }),
      }));

      vi.doMock("node:fs", () => ({
        readFileSync: vi.fn((...args: unknown[]) => {
          fsCalls.push(`fs.readFileSync(${String(args[0])})`);
          throw new Error("unexpected fs.readFileSync during module import");
        }),
        existsSync: vi.fn((...args: unknown[]) => {
          fsCalls.push(`fs.existsSync(${String(args[0])})`);
          throw new Error("unexpected fs.existsSync during module import");
        }),
        statSync: vi.fn((...args: unknown[]) => {
          fsCalls.push(`fs.statSync(${String(args[0])})`);
          throw new Error("unexpected fs.statSync during module import");
        }),
      }));

      vi.doMock("node:os", () => ({
        homedir: vi.fn(() => {
          fsCalls.push("os.homedir()");
          throw new Error("unexpected os.homedir during module import");
        }),
      }));

      vi.stubGlobal("fetch", fetchSpy);
      Object.defineProperty(process, "env", {
        value: envProbe,
        configurable: true,
        writable: true,
        enumerable: true,
      });

      try {
        const providersModule = await import("../../../src/ai/providers/index.js");
        expect(typeof providersModule.createRuntimeProvider).toBe("function");
        expect(typeof providersModule.resolveCredential).toBe("function");
        expect(typeof providersModule.opencodeGo).toBe("function");
        expect(typeof providersModule.openai).toBe("function");
        expect(typeof providersModule.anthropic).toBe("function");
        expect(typeof providersModule.openaiCompatible).toBe("function");
        expect(typeof providersModule.lmstudio).toBe("function");
        expect(typeof providersModule.custom).toBe("function");
      } finally {
        Object.defineProperty(process, "env", {
          value: realEnv,
          configurable: true,
          writable: true,
          enumerable: true,
        });
        vi.unstubAllGlobals();
        vi.doUnmock("node:fs/promises");
        vi.doUnmock("node:fs");
        vi.doUnmock("node:os");
        vi.resetModules();
      }

      expect(envReads).toEqual([]);
      expect(fsCalls).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});

describe("Env Source and Credential Source order", () => {
  it("prefers apiKey, then the Env Source, then the Credential Source", async () => {
    const source = vi.fn(async () => "from-source");
    await expect(
      resolveCredential(openai({ defaultModel: "m", apiKey: "explicit", credentialSource: source }), { env: { OPENAI_API_KEY: "from-env" } }),
    ).resolves.toBe("explicit");
    await expect(
      resolveCredential(openai({ defaultModel: "m", credentialSource: source }), { env: { OPENAI_API_KEY: "from-env" } }),
    ).resolves.toBe("from-env");
    await expect(resolveCredential(openai({ defaultModel: "m", credentialSource: source }), { env: {} })).resolves.toBe("from-source");
    expect(source).toHaveBeenCalledTimes(1);
    expect(source).toHaveBeenCalledWith({ provider: "openai", kind: "openai", env: {} });
  });

  it("lets a provider env override the router env and never falls back to process.env", async () => {
    process.env.ANTHROPIC_API_KEY = "process-key";
    await expect(
      resolveCredential(anthropic({ defaultModel: "m", env: { ANTHROPIC_API_KEY: "provider-env" } }), { env: { ANTHROPIC_API_KEY: "router-env" } }),
    ).resolves.toBe("provider-env");
    await expect(resolveCredential(anthropic({ defaultModel: "m" }), { env: {} })).resolves.toBeUndefined();
    await expect(resolveCredential(anthropic({ defaultModel: "m" }))).resolves.toBe("process-key");
  });

  it("treats a throwing or blank Credential Source as missing", async () => {
    await expect(
      resolveCredential(openai({ defaultModel: "m", credentialSource: () => { throw new Error("vault down sk-test-leak"); } }), { env: {} }),
    ).resolves.toBeUndefined();
    await expect(resolveCredential(openai({ defaultModel: "m", credentialSource: () => "  " }), { env: {} })).resolves.toBeUndefined();
  });

  it("consults the Credential Source for openai-compatible before the local placeholder", async () => {
    await expect(
      resolveCredential(openaiCompatible({ id: "c", baseURL: "http://127.0.0.1:1/v1", defaultModel: "m", credentialSource: () => "sk-test-compat" })),
    ).resolves.toBe("sk-test-compat");
  });

  it("describes missing credentials by source name only", async () => {
    const runtime = createRuntimeProvider(openai({ defaultModel: "m" }), { env: { OPENAI_API_KEY: " " } });
    const error = await runtime.transportFor({ provider: "openai", model: "m" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PelenError);
    expect((error as PelenError).code).toBe("auth");
    expect((error as PelenError).message).toBe(
      "Provider authentication failed. Checked apiKey, the explicit Env Source (OPENAI_API_KEY) and no credentialSource is configured.",
    );
    expect((error as PelenError).hint).toBe(
      "Checked apiKey, the explicit Env Source (OPENAI_API_KEY) and no credentialSource is configured.",
    );
  });

  it("uses the router env for isConfigured", async () => {
    const runtime = createRuntimeProvider(anthropic({ defaultModel: "m" }), { env: { ANTHROPIC_API_KEY: "sk-test-router" } });
    delete process.env.ANTHROPIC_API_KEY;
    await expect(runtime.isConfigured()).resolves.toBe(true);
  });
});
