import { render, waitFor } from "@solidjs/testing-library";
import { createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiSettingsClient, ChatEvent, ChatTransport } from "../../src/chat/index.js";
import { messageText, scriptedReply, scriptedTransport } from "../../src/chat/index.js";
import {
  AiSettingsPanel,
  PelenApiProvider,
  createAiSettings,
  createPelenChat,
  createSystemTelemetry,
  pelenEndpoints,
  usePelenApi,
} from "../../src/ui/index.js";

const fetchSpy = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
  async () => new Response("{}", { status: 500 }),
);

function fetchedUrls(): string[] {
  return fetchSpy.mock.calls.map((call) => String(call[0]));
}

afterEach(() => {
  vi.unstubAllGlobals();
  fetchSpy.mockClear();
});

describe("Pelen API Context", () => {
  it("exports the Pelen API Context API from @pelen/kit/ui", () => {
    expect(typeof PelenApiProvider).toBe("function");
    expect(typeof usePelenApi).toBe("function");
    expect(typeof pelenEndpoints).toBe("function");
  });

  it("exposes pelenEndpoints", () => {
    expect(pelenEndpoints()).toEqual({
      chat: "/api/chat",
      sessions: "/api/chat/sessions",
      aiSettings: "/api/ai/settings",
      usage: "/api/ai/usage",
      snapshot: "/api/system",
      stream: "/api/system/stream",
      eval: "/api/eval",
    });
    expect(pelenEndpoints("/x/").eval).toBe("/x/eval");
  });

  it("supplies apiBase to usePelenApi (default /api)", () => {
    let seen: unknown;
    const Probe = () => {
      seen = usePelenApi();
      return null;
    };
    render(() => (
      <PelenApiProvider>
        <Probe />
      </PelenApiProvider>
    ));
    expect(seen).toEqual({ apiBase: "/api" });
  });

  it("reports undefined outside a provider", () => {
    let seen: unknown = "unset";
    const Probe = () => {
      seen = usePelenApi();
      return null;
    };
    render(() => <Probe />);
    expect(seen).toBeUndefined();
  });

  it("feeds createPelenChat's default transport", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    let send!: (text: string) => Promise<void>;
    const Probe = () => {
      send = createPelenChat().send;
      return null;
    };
    render(() => (
      <PelenApiProvider apiBase="/custom">
        <Probe />
      </PelenApiProvider>
    ));
    await send("hi");
    expect(fetchedUrls()[0]).toBe("/custom/chat");
  });

  it("keeps an explicit createPelenChat transport instead of fetching", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    const explicit = vi.fn(async function* () {
      yield { type: "session" as const, sessionId: "s1", messageId: "m1" };
      yield { type: "delta" as const, text: "ok" };
      yield { type: "done" as const, finishReason: "stop" as const };
    });
    let send!: (text: string) => Promise<void>;
    const Probe = () => {
      send = createPelenChat({ transport: explicit }).send;
      return null;
    };
    render(() => (
      <PelenApiProvider apiBase="/custom">
        <Probe />
      </PelenApiProvider>
    ));
    await send("hi");
    expect(explicit).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not fetch AiSettingsPanel or telemetry without a target or provider (backward compat)", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    render(() => (
      <>
        <AiSettingsPanel />
        {(() => {
          createSystemTelemetry();
          return null;
        })()}
      </>
    ));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("feeds AiSettingsPanel and createSystemTelemetry inside a provider; explicit props win", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    const Telemetry = () => {
      createSystemTelemetry();
      return null;
    };
    render(() => (
      <PelenApiProvider apiBase="/p">
        <AiSettingsPanel />
        <AiSettingsPanel endpoint="/explicit" />
        <Telemetry />
      </PelenApiProvider>
    ));
    await waitFor(() => {
      expect(fetchedUrls()).toEqual(
        expect.arrayContaining(["/p/ai/settings", "/explicit", "/p/system/stream"]),
      );
    });
  });

  it("lets AiSettingsPanel apiBase fetch outside a provider", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    render(() => <AiSettingsPanel apiBase="/a" />);
    await waitFor(() => {
      expect(fetchedUrls()).toContain("/a/ai/settings");
    });
  });

  it("lets createSystemTelemetry apiBase stream outside a provider", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    render(() => {
      createSystemTelemetry({ apiBase: "/a" });
      return null;
    });
    await waitFor(() => {
      expect(fetchedUrls()).toContain("/a/system/stream");
    });
  });

  it("resolves createAiSettings() from the provider without fetching until refresh()", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    let controller!: ReturnType<typeof createAiSettings>;
    const Probe = () => {
      controller = createAiSettings();
      return null;
    };
    render(() => (
      <PelenApiProvider apiBase="/p">
        <Probe />
      </PelenApiProvider>
    ));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchSpy).not.toHaveBeenCalled();
    await controller.refresh();
    expect(fetchedUrls()[0]).toBe("/p/ai/settings");
  });

  it("throws TypeError when the provider apiBase contains a query or fragment", () => {
    expect(typeof PelenApiProvider).toBe("function");
    expect(() =>
      render(() => (
        <PelenApiProvider apiBase="/a?x">
          <div />
        </PelenApiProvider>
      )),
    ).toThrow(TypeError);
    expect(() =>
      render(() => (
        <PelenApiProvider apiBase="/a#x">
          <div />
        </PelenApiProvider>
      )),
    ).toThrow(TypeError);
  });

  it("lets an explicit apiBase beat the provider for every consumer", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    let send!: (text: string) => Promise<void>;
    let settings!: ReturnType<typeof createAiSettings>;
    const Probe = () => {
      send = createPelenChat({ apiBase: "/e1" }).send;
      settings = createAiSettings({ apiBase: "/e2" });
      createSystemTelemetry({ apiBase: "/e4" });
      return null;
    };
    render(() => (
      <PelenApiProvider apiBase="/p">
        <Probe />
        <AiSettingsPanel apiBase="/e3" />
      </PelenApiProvider>
    ));
    await send("hi");
    await settings.refresh();
    await waitFor(() => {
      expect(fetchedUrls()).toEqual(
        expect.arrayContaining(["/e1/chat", "/e2/ai/settings", "/e3/ai/settings", "/e4/system/stream"]),
      );
    });
    expect(fetchedUrls().filter((url) => url.startsWith("/p/"))).toEqual([]);
  });

  it("lets createPelenChat apiBase stream outside a provider", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    let send!: (text: string) => Promise<void>;
    render(() => {
      send = createPelenChat({ apiBase: "/solo" }).send;
      return null;
    });
    await send("hi");
    expect(fetchedUrls()).toEqual(["/solo/chat"]);
  });

  it("throws TypeError at creation for an invalid createPelenChat apiBase", () => {
    expect(() =>
      render(() => {
        createPelenChat({ apiBase: "/a?x" });
        return null;
      }),
    ).toThrow(TypeError);
  });

  it("switches AiSettingsPanel's source when its apiBase prop changes", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    const [base, setBase] = createSignal("/a");
    render(() => <AiSettingsPanel apiBase={base()} />);
    await waitFor(() => {
      expect(fetchedUrls()).toContain("/a/ai/settings");
    });
    setBase("/b");
    await waitFor(() => {
      expect(fetchedUrls()).toContain("/b/ai/settings");
    });
  });
});

describe("per-request targets (nothing existing changes meaning)", () => {
  const done = async function* (): AsyncIterable<ChatEvent> {
    yield { type: "done", finishReason: "stop" };
  };

  it("reads a getter createPelenChat transport on every send", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    const first = vi.fn<ChatTransport>(done);
    const second = vi.fn<ChatTransport>(done);
    let current: ChatTransport = first;
    const opts = {
      get transport(): ChatTransport {
        return current;
      },
    };
    let send!: (text: string) => Promise<void>;
    render(() => (
      <PelenApiProvider apiBase="/p">
        {(() => {
          send = createPelenChat(opts).send;
          return null;
        })()}
      </PelenApiProvider>
    ));
    await send("one");
    current = second;
    await send("two");
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("falls back to the default transport when a getter transport becomes undefined", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    const explicit = vi.fn<ChatTransport>(done);
    let current: ChatTransport | undefined = explicit;
    const opts = {
      get transport(): ChatTransport | undefined {
        return current;
      },
    };
    let send!: (text: string) => Promise<void>;
    render(() => (
      <PelenApiProvider apiBase="/p">
        {(() => {
          send = createPelenChat(opts).send;
          return null;
        })()}
      </PelenApiProvider>
    ));
    await send("one");
    current = undefined;
    await send("two");
    expect(explicit).toHaveBeenCalledTimes(1);
    expect(fetchedUrls()).toEqual(["/p/chat"]);
  });

  it("accepts another send after a getter transport falls back to an invalid apiBase", async () => {
    const explicit = scriptedTransport({
      speed: 0,
      script: (req) => scriptedReply("Echo: " + req.message.content, { sessionId: "s1", messageId: "m1" }),
    });
    let current: ChatTransport | undefined = explicit;
    let chat!: ReturnType<typeof createPelenChat>;
    render(() => {
      chat = createPelenChat({
        apiBase: "/a?x",
        get transport() {
          return current;
        },
      });
      return null;
    });

    current = undefined;
    await expect(chat.send("one")).rejects.toThrow(TypeError);
    expect(chat.status()).toBe("idle");

    current = explicit;
    await chat.send("two");
    expect(chat.messages().map(messageText).at(-1)).toBe("Echo: two");
    expect(chat.status()).toBe("idle");
  });

  it("reads a getter createAiSettings endpoint on every request (tenant switch)", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    let tenant = "a";
    const controller = createAiSettings({
      get endpoint(): string {
        return `/t/${tenant}/settings`;
      },
    });
    await controller.refresh();
    tenant = "b";
    await controller.save({ provider: "openai", model: "m" });
    expect(fetchSpy.mock.calls.map((call) => [String(call[0]), call[1]?.method])).toEqual([
      ["/t/a/settings", "GET"],
      ["/t/b/settings", "PUT"],
    ]);
  });

  it("reads a getter createAiSettings client on every request", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    const fakeClient = (): AiSettingsClient => ({
      get: vi.fn(async () => Promise.reject(new Error("offline"))),
      save: vi.fn(async () => Promise.reject(new Error("offline"))),
      reset: vi.fn(async () => Promise.reject(new Error("offline"))),
    });
    const first = fakeClient();
    const second = fakeClient();
    let current = first;
    const controller = createAiSettings({
      get client(): AiSettingsClient {
        return current;
      },
    });
    await controller.refresh();
    current = second;
    await controller.reset();
    expect(first.get).toHaveBeenCalledTimes(1);
    expect(first.reset).not.toHaveBeenCalled();
    expect(second.reset).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("type-checks createAiSettings option variants", () => {
    // Compile-time only: never invoked.
    const typeChecks = (client: AiSettingsClient, maybeBase: string | undefined): void => {
      createAiSettings();
      createAiSettings({});
      createAiSettings({ fetch: globalThis.fetch });
      createAiSettings({ apiBase: maybeBase });
      createAiSettings({ apiBase: "/api", fetch: globalThis.fetch });
      createAiSettings({ endpoint: "/x" });
      createAiSettings({ client });
      createAiSettings({ client, endpoint: "/x" });
      // @ts-expect-error -- endpoint and apiBase are mutually exclusive
      createAiSettings({ endpoint: "/x", apiBase: "/api" });
      // @ts-expect-error -- client and apiBase are mutually exclusive
      createAiSettings({ client, apiBase: "/api" });
      // @ts-expect-error -- apiBase must be a string
      createAiSettings({ apiBase: 1 });
    };
    expect(typeof typeChecks).toBe("function");
  });
});

describe("createPelenChat construction", () => {
  it("does not invoke a getter transport during construction", () => {
    createRoot((dispose) => {
      expect(() =>
        createPelenChat({
          get transport(): ChatTransport {
            throw new Error("SSR no window");
          },
        }),
      ).not.toThrow();
      dispose();
    });
  });

  it("defers a getter transport that throws until the first send, then streams", async () => {
    let ready = false;
    const transport = scriptedTransport({
      speed: 0,
      script: (req) => scriptedReply("Echo: " + req.message.content, { sessionId: "s1", messageId: "m1" }),
    });
    let chat!: ReturnType<typeof createPelenChat>;
    createRoot(() => {
      expect(() => {
        chat = createPelenChat({
          get transport(): ChatTransport {
            if (!ready) throw new Error("SSR no window");
            return transport;
          },
        });
      }).not.toThrow();
    });
    expect(chat).toBeDefined();
    ready = true;
    await chat.send("hi");
    expect(chat.messages().map(messageText).at(-1)).toBe("Echo: hi");
    expect(chat.status()).toBe("idle");
  });
});
