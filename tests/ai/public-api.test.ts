import { describe, expect, it } from "vitest";

import * as ai from "../../src/ai/index.js";
import {
  anthropic,
  createRouter,
  custom,
  gemini,
  pelen,
  PelenError,
  lmstudio,
  memoryCooldownStore,
  ModelNotAllowedError,
  openai,
  openaiCompatible,
  opencodeGo,
  RoutesExhaustedError,
} from "../../src/ai/index.js";
import * as root from "../../src/index.js";
import type { ModelMatcher, ProviderConfig, Router, RouterConfig } from "../../src/ai/index.js";
import { fakeTransport } from "./helpers/fake-transport.js";

const REQUEST = { messages: [{ role: "user" as const, content: "hello" }] };

function providerFor(id: string, transport: ReturnType<typeof fakeTransport>): ProviderConfig {
  return custom({ id, defaultModel: `${id}-default`, transport });
}

async function capture(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }

  throw new Error("expected the promise to reject");
}

describe("public api", () => {
  it("pelen() returns a builder", () => {
    const builder = pelen();

    expect(typeof builder.use).toBe("function");
    expect(typeof builder.fallback).toBe("function");
    expect(typeof builder.policy).toBe("function");
    expect(typeof builder.cooldowns).toBe("function");
    expect(typeof builder.timeout).toBe("function");
    expect(typeof builder.headers).toBe("function");
    expect(typeof builder.hooks).toBe("function");
    expect(typeof builder.build).toBe("function");

    const router = builder
      .use(providerFor("primary", fakeTransport({ completions: [{ text: "ok" }] })))
      .build();

    expect(typeof router.complete).toBe("function");
    expect(typeof router.stream).toBe("function");
    expect(typeof router.completeObject).toBe("function");
    expect(typeof router.listModels).toBe("function");
    expect(typeof router.status).toBe("function");
  });

  it("pelen(config) and createRouter(config) behave identically", async () => {
    const viaPelen = pelen({
      providers: [providerFor("primary", fakeTransport({ completions: [{ text: "same" }] }))],
    });
    const viaCreateRouter = createRouter({
      providers: [providerFor("primary", fakeTransport({ completions: [{ text: "same" }] }))],
    });

    const pelenCompletion = await viaPelen.complete(REQUEST);
    const createCompletion = await viaCreateRouter.complete(REQUEST);

    expect(pelenCompletion.route).toEqual(createCompletion.route);
    expect(pelenCompletion.text).toBe(createCompletion.text);

    const viaBuilder = pelen()
      .use(providerFor("primary", fakeTransport({ completions: [{ text: "same" }] })))
      .build();
    const builderCompletion = await viaBuilder.complete(REQUEST);

    expect(builderCompletion.route).toEqual(createCompletion.route);
    expect(builderCompletion.text).toBe(createCompletion.text);
  });

  it("root-exports every documented factory, store, and error", () => {
    const runtimeExports = {
      pelen,
      createRouter,
      opencodeGo,
      openai,
      anthropic,
      gemini,
      openaiCompatible,
      lmstudio,
      custom,
      memoryCooldownStore,
      PelenError,
      ModelNotAllowedError,
      RoutesExhaustedError,
    };

    for (const [name, value] of Object.entries(runtimeExports)) {
      expect(typeof value, `${name} should be a function export`).toBe("function");
    }

    expect(new PelenError("internal")).toBeInstanceOf(PelenError);
    expect(new ModelNotAllowedError({ provider: "p", model: "m" })).toBeInstanceOf(
      ModelNotAllowedError,
    );
    expect(new RoutesExhaustedError([])).toBeInstanceOf(RoutesExhaustedError);
  });

  it("exposes the Gemini factory and default base URL from the AI and root entry points", () => {
    expect(ai.DEFAULT_GEMINI_BASE_URL).toBe(
      "https://generativelanguage.googleapis.com/v1beta",
    );
    expect(root.gemini).toBe(ai.gemini);
    expect(root.DEFAULT_GEMINI_BASE_URL).toBe(ai.DEFAULT_GEMINI_BASE_URL);
    expect(ai).not.toHaveProperty("GoogleGeminiTransport");
  });

  it("isolates a built router from later builder and provider-list mutations", async () => {
    const primary = fakeTransport({
      completions: [{ error: new PelenError("rate_limited") }],
    });
    const secondary = fakeTransport({ completions: [{ text: "leaked" }] });
    const providers: ProviderConfig[] = [providerFor("primary", primary)];
    const builder = pelen().use(providers[0]!);
    const router: Router = builder.build();

    providers.push(providerFor("secondary", secondary));
    builder.use(providerFor("secondary", secondary));

    const error = await capture(router.complete(REQUEST));

    expect(error).toBeInstanceOf(RoutesExhaustedError);
    expect(secondary.completionRequests).toHaveLength(0);
  });

  it("isolates a built router from later config array mutations", async () => {
    const transport = fakeTransport({ completions: [{ text: "ok" }] });
    const lateTransport = fakeTransport({ completions: [{ text: "late" }] });
    const allow: ModelMatcher[] = ["allowed-*"];
    const providers: ProviderConfig[] = [
      custom({ id: "cfg", defaultModel: "allowed-one", allow, transport }),
    ];
    const config: RouterConfig = { providers };
    const router = pelen(config);

    allow.push("other-*");
    providers.push(providerFor("late", lateTransport));

    const error = await capture(
      router.complete({ ...REQUEST, provider: "cfg", model: "other-model" }),
    );

    expect(error).toBeInstanceOf(ModelNotAllowedError);
    expect(lateTransport.completionRequests).toHaveLength(0);
  });
});
