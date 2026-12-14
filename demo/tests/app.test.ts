import { readdirSync, readFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PELEN_VERSION } from "@pelen/kit/ai";
import { THEMES } from "@pelen/kit/themes";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../server/app.js";
import { tools } from "../server/tools.js";
import { resolveDemoServerConfig } from "../vite.config.js";

describe("demo app", () => {
  it("reports mock mode when no provider keys are configured", async () => {
    const response = await createApp({}).request("/api/health");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "ok",
      version: PELEN_VERSION,
      features: ["chat", "sessions", "settings", "usage", "system", "eval"],
      mode: "mock",
      providers: [],
    });
  });

  it("reports Anthropic live mode without exposing its key", async () => {
    const response = await createApp({ ANTHROPIC_API_KEY: "sk-ant-test-SECRET" }).request("/api/health");
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(body)).toMatchObject({ mode: "live", providers: ["anthropic"], version: PELEN_VERSION });
    expect(body).not.toContain("SECRET");
  });

  it("reports OpenAI live mode", async () => {
    const response = await createApp({ OPENAI_API_KEY: "sk-openai-test-SECRET" }).request("/api/health");
    expect(await response.json()).toMatchObject({ mode: "live", providers: ["openai"] });
  });

  it("lists providers in ladder order", async () => {
    const response = await createApp({ ANTHROPIC_API_KEY: "sk-ant-1", OPENAI_API_KEY: "sk-oai-1" }).request("/api/health");
    expect(await response.json()).toMatchObject({ mode: "live", providers: ["anthropic", "openai"] });
  });

  it("reports OpenCode Go live mode with canonical OPENCODE_API_KEY without exposing its key", async () => {
    const app = createApp({ OPENCODE_API_KEY: "sk-oc-SECRET" });
    const healthResponse = await app.request("/api/health");
    const healthBody = await healthResponse.text();

    expect(healthResponse.status).toBe(200);
    expect(JSON.parse(healthBody)).toMatchObject({ mode: "live", providers: ["opencode-go"] });
    expect(healthBody).not.toContain("SECRET");

    const settingsResponse = await app.request("/api/ai/settings");
    const settingsBody = await settingsResponse.text();

    expect(settingsResponse.status).toBe(200);
    expect(settingsBody).not.toContain("SECRET");
  });

  it("reports OpenCode Go live mode with OPENCODE_GO_API_KEY alias", async () => {
    const response = await createApp({ OPENCODE_GO_API_KEY: "sk-ocg-SECRET" }).request("/api/health");
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(body)).toMatchObject({ mode: "live", providers: ["opencode-go"] });
    expect(body).not.toContain("SECRET");
  });

  it("lists all three providers in ladder order", async () => {
    const response = await createApp({
      ANTHROPIC_API_KEY: "sk-ant-1",
      OPENAI_API_KEY: "sk-oai-1",
      OPENCODE_API_KEY: "sk-oc-1",
    }).request("/api/health");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ mode: "live", providers: ["anthropic", "openai", "opencode-go"] });
  });

  it("streams rich mock chat responses in mock mode", async () => {
    const response = await createApp({}).request("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json", "x-pelen-chat": "1" },
      body: JSON.stringify({ message: { content: "hi" } }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const body = await response.text();
    expect(body).toContain('"type":"session"');
    expect(body).toContain('"type":"done"');
  });

  it("supports default, override, reset, and invalid AI settings", async () => {
    const app = createApp({});
    const initialResponse = await app.request("/api/ai/settings");
    expect(initialResponse.status).toBe(200);
    const initial = await initialResponse.json();
    expect(initial.source).toBe("defaults");
    expect(initial.quickPicks).toHaveLength(3);
    expect(initial.catalog.length).toBeGreaterThan(0);

    const selected = initial.catalog[0];
    const putResponse = await app.request("/api/ai/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: selected.provider, model: selected.model }),
    });
    expect(putResponse.status).toBe(200);
    expect(await putResponse.json()).toMatchObject({
      source: "override",
      override: { provider: selected.provider, model: selected.model },
    });

    const deleteResponse = await app.request("/api/ai/settings", { method: "DELETE" });
    expect(deleteResponse.status).toBe(200);
    expect(await deleteResponse.json()).toMatchObject({ source: "defaults", override: null });

    const invalidResponse = await app.request("/api/ai/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "unknown", model: "nope" }),
    });
    expect(invalidResponse.status).toBe(400);
  });

  it("rejects oversized PUT bodies to mock /api/ai/settings with 413", async () => {
    const app = createApp({});
    const oversized = JSON.stringify({ provider: "anthropic", model: "x".repeat(17_000) });
    const response = await app.request("/api/ai/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: oversized,
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({
      error: { code: "bad_request", message: "Request body is too large.", retryable: false },
    });

    let cancelled = false;
    let chunksSent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksSent += 1;
        if (chunksSent <= 3) {
          controller.enqueue(new Uint8Array(9_000).fill(0x61));
        } else {
          controller.close();
        }
      },
      cancel() {
        cancelled = true;
      },
    });
    const streamedRequest = new Request("http://localhost/api/ai/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    const streamedResponse = await app.request(streamedRequest);
    expect(streamedResponse.status).toBe(413);
    expect(await streamedResponse.json()).toEqual({
      error: { code: "bad_request", message: "Request body is too large.", retryable: false },
    });
    await Promise.resolve();
    expect(cancelled).toBe(true);
  });

  it("does not expose provider keys through live AI settings", async () => {
    const response = await createApp({ ANTHROPIC_API_KEY: "sk-ant-test-SECRET" }).request("/api/ai/settings");
    expect(response.status).toBe(200);
    const snapshot = await response.json();
    expect(snapshot).toBeTruthy();
    expect(JSON.stringify(snapshot)).not.toContain("SECRET");
  });
});

describe("demo Pelen Server mounting", () => {
  it("mounts the API through @pelen/kit/server", () => {
    const source = readFileSync(new URL("../server/app.ts", import.meta.url), "utf8");
    expect(source).toContain('from "@pelen/kit/server"');
    expect(source).toContain("createPelenServer(");
    expect(source).not.toContain("isAllowedOrigin");
    expect(source).not.toContain("readBoundedBody");
  });

  it("serves demo assets publicly and 404s unknown assets with the uniform body", async () => {
    const app = createApp({});
    const missing = await app.request("/api/demo-assets/nope");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: { code: "not_found", message: "Asset not found.", retryable: false } });
  });
});

describe("demo tools", () => {
  it("exposes the expected tools and behavior", async () => {
    expect(tools.map((tool) => tool.name)).toEqual([
      "search_pelen_docs",
      "get_server_time",
      "run_demo_check",
    ]);

    const signal = new AbortController().signal;
    const options = { ctx: undefined, signal, toolCallId: "test" };
    const time = await tools.find((tool) => tool.name === "get_server_time")!.execute({}, options) as { now: string };
    expect(time.now).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    expect(Number.isNaN(Date.parse(time.now))).toBe(false);

    const search = await tools.find((tool) => tool.name === "search_pelen_docs")!.execute({ query: "sidebar" }, options);
    expect(JSON.stringify(search)).toContain("ChatSidebar");

    const check = await tools.find((tool) => tool.name === "run_demo_check")!.execute({}, options);
    expect(THEMES.length).toBeGreaterThanOrEqual(13);
    expect(check).toEqual({ ok: true, themes: THEMES.length, skills: 7 });
  });

  it("rejects malformed or oversized search_pelen_docs arguments", () => {
    const signal = new AbortController().signal;
    const options = { ctx: undefined, signal, toolCallId: "test" };
    const searchTool = tools.find((tool) => tool.name === "search_pelen_docs")!;

    for (const invalidArgs of [
      null,
      undefined,
      "sidebar",
      [],
      {},
      { query: 123 },
      { query: "   " },
      { query: "a".repeat(201) },
      { query: "a".repeat(500) },
    ]) {
      expect(() => searchTool.execute(invalidArgs, options)).toThrow("Invalid search query");
    }

    expect(() => searchTool.execute({ query: "a".repeat(200) }, options)).not.toThrow();
  });
});

describe("demo secret-leak scan", () => {
  it("keeps provider secrets out of client and server source", () => {
    const root = process.cwd();
    for (const directory of [join(root, "server"), join(root, "client")]) {
      expect(() => readdirSync(directory)).not.toThrow();
      const visit = (path: string): void => {
        for (const entry of readdirSync(path, { withFileTypes: true })) {
          const target = join(path, entry.name);
          if (entry.isDirectory()) visit(target);
          else {
            const source = readFileSync(target, "utf8");
            expect(source).not.toContain("console.log(process.env");
            expect(source).not.toMatch(/import\.meta\.env\.[A-Z0-9_]*KEY/);
          }
        }
      };
      visit(directory);
    }
  });
});

describe("demo instance isolation", () => {
  it("ignores whitespace keys and includes OpenCode Go in the ladder", async () => {
    const response = await createApp({ ANTHROPIC_API_KEY: " ", OPENAI_API_KEY: "test", OPENCODE_GO_API_KEY: "test" }).request("/api/health");
    expect(await response.json()).toMatchObject({ mode: "live", providers: ["openai", "opencode-go"] });
  });

  it.each([{}, { ANTHROPIC_API_KEY: "test-key" }])("does not share model overrides between app instances (%j)", async credentials => {
    const first = createApp(credentials);
    const second = createApp(credentials);
    const initial = await (await first.request("/api/ai/settings")).json();
    const selected = initial.catalog[1];
    const update = await first.request("/api/ai/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: selected.provider, model: selected.model }),
    });
    expect(update.status).toBe(200);
    expect(await update.json()).toMatchObject({ source: "override" });
    expect(await (await second.request("/api/ai/settings")).json()).toMatchObject({ source: "defaults", override: null });
  });

  it("rejects malformed JSON and non-JSON settings without echoing the request", async () => {
    const app = createApp({});
    for (const [contentType, body] of [["application/json", "{ SECRET"], ["text/plain", '{"provider":"anthropic","model":"SECRET"}']]) {
      const response = await app.request("/api/ai/settings", {
        method: "PUT", headers: { "content-type": contentType! }, body,
      });
      expect(response.status).toBe(contentType === "application/json" ? 400 : 415);
      expect(await response.text()).not.toContain("SECRET");
    }
  });
});

describe("demo mutation request validation", () => {
  it.each(["https://example.invalid", "null", "invalid"])("rejects non-local origins (%s) in mock mode", async origin => {
    const app = createApp({});
    const response = await app.request("/api/ai/settings", { method: "DELETE", headers: { origin } });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: { code: "unauthorized", message: "Cross-origin requests are not allowed.", retryable: false } });
  });

  it.each(["http://localhost:5173", "http://127.0.0.1", "http://[::1]:5173"])("accepts exact same-origin local requests (%s)", async origin => {
    const response = await createApp({}).request(`${origin}/api/chat`, {
      method: "POST", headers: { origin, "content-type": "Application/JSON; charset=utf-8", "x-pelen-chat": "1" },
      body: JSON.stringify({ message: { content: "hello" } }),
    });
    expect(response.status).toBe(200);
  });

  it("accepts exact same-origin Tailscale requests to PUT /api/ai/settings", async () => {
    const app = createApp({});
    const initial = await (await app.request("/api/ai/settings")).json();
    const selected = initial.catalog[0];
    const response = await app.request("http://100.64.0.1:5174/api/ai/settings", {
      method: "PUT",
      headers: {
        host: "100.64.0.1:5174",
        origin: "http://100.64.0.1:5174",
        "content-type": "application/json",
      },
      body: JSON.stringify({ provider: selected.provider, model: selected.model }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      source: "override",
      override: { provider: selected.provider, model: selected.model },
    });
  });

  it("accepts exact same-origin HTTPS MagicDNS requests", async () => {
    const response = await createApp({}).request("https://demo.example.ts.net/api/ai/settings", {
      method: "DELETE",
      headers: {
        host: "demo.example.ts.net",
        origin: "https://demo.example.ts.net",
      },
    });
    expect(response.status).toBe(200);
  });

  it("accepts explicit default ports in Host headers when normalized origin matches", async () => {
    const app = createApp({});
    const httpsResponse = await app.request("https://demo.example.ts.net/api/ai/settings", {
      method: "DELETE",
      headers: {
        host: "demo.example.ts.net:443",
        origin: "https://demo.example.ts.net",
      },
    });
    expect(httpsResponse.status).toBe(200);

    const httpResponse = await app.request("http://100.64.0.1/api/ai/settings", {
      method: "DELETE",
      headers: {
        host: "100.64.0.1:80",
        origin: "http://100.64.0.1",
      },
    });
    expect(httpResponse.status).toBe(200);
  });

  it("rejects cross-origin requests to a Tailscale host with 403", async () => {
    const app = createApp({});
    const initial = await (await app.request("/api/ai/settings")).json();
    const selected = initial.catalog[0];
    const response = await app.request("http://100.64.0.1:5174/api/ai/settings", {
      method: "PUT",
      headers: {
        host: "100.64.0.1:5174",
        origin: "https://evil.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ provider: selected.provider, model: selected.model }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: { code: "unauthorized", message: "Cross-origin requests are not allowed.", retryable: false },
    });
  });

  it.each([
    { url: "http://100.64.0.1:5174/api/chat", method: "POST", origin: "http://localhost:5173", host: "100.64.0.1:5174" },
    { url: "http://100.64.0.1:5174/api/chat", method: "POST", origin: "http://127.0.0.1:5173", host: "100.64.0.1:5174" },
    { url: "https://demo.example.ts.net/api/ai/settings", method: "DELETE", origin: "http://localhost:5173", host: "demo.example.ts.net" },
    { url: "https://demo.example.ts.net/api/ai/settings", method: "DELETE", origin: "http://127.0.0.1:5173", host: "demo.example.ts.net" },
  ])("rejects loopback origin ($origin) against remote request ($url) with 403", async ({ url, method, origin, host }) => {
    const headers: Record<string, string> = { host, origin };
    let body: string | undefined;
    if (method === "POST") {
      headers["content-type"] = "application/json";
      headers["x-pelen-chat"] = "1";
      body = JSON.stringify({ message: { content: "hello" } });
    }
    const response = await createApp({}).request(url, { method, headers, body });
    expect(response.status).toBe(403);
  });

  it.each([
    { url: "http://localhost:5173/api/chat", origin: "http://localhost:9999" },
    { url: "http://localhost:5173/api/chat", origin: "http://127.0.0.1:5173" },
  ])("rejects mismatched loopback port or host ($origin -> $url) with 403", async ({ url, origin }) => {
    const response = await createApp({}).request(url, {
      method: "POST",
      headers: {
        host: "localhost:5173",
        origin,
        "content-type": "application/json",
        "x-pelen-chat": "1",
      },
      body: JSON.stringify({ message: { content: "hello" } }),
    });
    expect(response.status).toBe(403);
  });

  it.each([
    { url: "http://demo.example.ts.net/api/ai/settings", origin: "https://demo.example.ts.net" },
    { url: "https://demo.example.ts.net/api/ai/settings", origin: "http://demo.example.ts.net" },
  ])("allows scheme changes for proxies ($origin -> $url) unless marked cross-site", async ({ url, origin }) => {
    const app = createApp({});
    const headers = { host: "demo.example.ts.net", origin };
    const response = await app.request(url, { method: "DELETE", headers });
    expect(response.status).toBe(200);

    const crossSite = await app.request(url, {
      method: "DELETE",
      headers: { ...headers, "sec-fetch-site": "cross-site" },
    });
    expect(crossSite.status).toBe(403);
  });

  it("rejects trailing slashes, malformed origin/host headers, and mismatched hosts with 403", async () => {
    const app = createApp({});
    for (const headers of [
      { host: "100.64.0.1:5174", origin: "http://100.64.0.1:5174/" },
      { host: "100.64.0.1:5174", origin: "http://100.64.0.1:5174/extra" },
      { host: "100.64.0.1:5174", origin: "http://100.64.0.1:9999" },
      { host: "100.64.0.1:5174/path", origin: "http://100.64.0.1:5174" },
      { host: "evil.example", origin: "http://100.64.0.1:5174" },
    ]) {
      const response = await app.request("http://100.64.0.1:5174/api/ai/settings", { method: "DELETE", headers });
      expect(response.status).toBe(403);
    }
  });

  it.each(["POST", "PUT"])("requires JSON content type for %s", async method => {
    const app = createApp({});
    const path = method === "POST" ? "/api/chat" : "/api/ai/settings";
    for (const headers of [new Headers({ "x-pelen-chat": "1" }), new Headers({ "x-pelen-chat": "1", "content-type": "text/plain" })]) {
      expect((await app.request(path, { method, headers })).status).toBe(415);
    }
  });

  it("requires the chat protocol version", async () => {
    const response = await createApp({}).request("/api/chat", {
      method: "POST", headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(400);
  });

  it("rejects cross-site Sec-Fetch-Site on mutations (stricter Origin Guard)", async () => {
    const res = await createApp({}).request("http://localhost:5173/api/ai/settings", { method: "DELETE", headers: { "sec-fetch-site": "cross-site" } });
    expect(res.status).toBe(403);
  });
});

describe("demo Vite server config", () => {
  it("defaults to 127.0.0.1 with cors disabled and no extra allowedHosts", () => {
    expect(resolveDemoServerConfig({})).toEqual({ host: "127.0.0.1", cors: false });
    expect(resolveDemoServerConfig({ DEMO_HOST: "   ", DEMO_ALLOWED_HOSTS: " , , " })).toEqual({ host: "127.0.0.1", cors: false });
  });

  it("reads DEMO_HOST and comma-separated DEMO_ALLOWED_HOSTS with cors disabled", () => {
    expect(resolveDemoServerConfig({ DEMO_HOST: "100.64.0.1" })).toEqual({
      host: "100.64.0.1",
      cors: false,
    });
    expect(
      resolveDemoServerConfig({
        DEMO_HOST: "100.64.0.1",
        DEMO_ALLOWED_HOSTS: " demo.example.ts.net , demo.local ",
      }),
    ).toEqual({
      host: "100.64.0.1",
      cors: false,
      allowedHosts: ["demo.example.ts.net", "demo.local"],
    });
  });

  it("documents explicit trusted hostnames instead of broad .ts.net suffix examples", () => {
    const demoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    for (const file of ["README.md", "env.example"]) {
      const content = readFileSync(join(demoRoot, file), "utf8");
      expect(content, `${file} should not recommend a bare .ts.net suffix`).not.toMatch(/(?:^|[\s`"=,:])\.ts\.net\b/m);
      expect(content, `${file} should use an explicit trusted hostname example`).toContain("demo.example.ts.net");
    }
  });
});

function sendHttpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
}): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: options.port,
        method: options.method,
        path: options.path,
        agent: false,
        headers: {
          connection: "close",
          ...options.headers,
        },
      },
      res => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer | string) => {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        });
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
        res.on("error", rejectPromise);
      },
    );
    req.on("error", rejectPromise);
    req.end();
  });
}

describe("demo Vite + Hono dev server integration", () => {
  const demoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  let server: ViteDevServer | undefined;
  let port = 0;

  beforeAll(async () => {
    const previousDemoHost = process.env.DEMO_HOST;
    const previousDemoAllowedHosts = process.env.DEMO_ALLOWED_HOSTS;
    process.env.DEMO_HOST = "127.0.0.1";
    process.env.DEMO_ALLOWED_HOSTS = "demo.example.ts.net";
    try {
      server = await createServer({
        root: demoRoot,
        configFile: join(demoRoot, "vite.config.ts"),
        logLevel: "silent",
        server: { port: 0, strictPort: false },
      });
      await server.listen();
      const address = server.httpServer?.address();
      if (!address || typeof address === "string") {
        throw new Error("Expected Vite dev server to bind to an ephemeral TCP port");
      }
      port = address.port;
    } catch (error) {
      await server?.close();
      server = undefined;
      throw error;
    } finally {
      if (previousDemoHost === undefined) {
        delete process.env.DEMO_HOST;
      } else {
        process.env.DEMO_HOST = previousDemoHost;
      }
      if (previousDemoAllowedHosts === undefined) {
        delete process.env.DEMO_ALLOWED_HOSTS;
      } else {
        process.env.DEMO_ALLOWED_HOSTS = previousDemoAllowedHosts;
      }
    }
  });

  afterAll(async () => {
    const current = server;
    server = undefined;
    await current?.close();
  });

  it("rejects disallowed Host headers on GET /api/health with 403", async () => {
    const response = await sendHttpRequest({
      port,
      method: "GET",
      path: "/api/health",
      headers: { host: `evil.example:${port}` },
    });
    expect(response.status).toBe(403);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    expect(response.body).toContain("evil.example");
  });

  it("serves GET /api/health for an allowed Host without CORS headers", async () => {
    const response = await sendHttpRequest({
      port,
      method: "GET",
      path: "/api/health",
      headers: {
        host: `demo.example.ts.net:${port}`,
        origin: "http://localhost:9999",
      },
    });
    expect(response.status).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    expect(JSON.parse(response.body)).toMatchObject({ version: PELEN_VERSION });
  });

  it("omits CORS headers on cross-origin OPTIONS /api/ai/settings preflight", async () => {
    const response = await sendHttpRequest({
      port,
      method: "OPTIONS",
      path: "/api/ai/settings",
      headers: {
        host: `127.0.0.1:${port}`,
        origin: "http://localhost:9999",
        "access-control-request-method": "DELETE",
      },
    });
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    expect(response.headers["access-control-allow-methods"]).toBeUndefined();
  });

  it("allows same-origin DELETE /api/ai/settings for an allowed Host without CORS headers", async () => {
    const response = await sendHttpRequest({
      port,
      method: "DELETE",
      path: "/api/ai/settings",
      headers: {
        host: `demo.example.ts.net:${port}`,
        origin: `http://demo.example.ts.net:${port}`,
      },
    });
    expect(response.status).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    expect(JSON.parse(response.body)).toMatchObject({ source: "defaults", override: null });
  });

  it("rejects cross-origin DELETE /api/ai/settings for an allowed Host with 403 and no CORS headers", async () => {
    const response = await sendHttpRequest({
      port,
      method: "DELETE",
      path: "/api/ai/settings",
      headers: {
        host: `demo.example.ts.net:${port}`,
        origin: "http://localhost:9999",
      },
    });
    expect(response.status).toBe(403);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    expect(JSON.parse(response.body)).toEqual({
      error: { code: "unauthorized", message: "Cross-origin requests are not allowed.", retryable: false },
    });
  });
});
