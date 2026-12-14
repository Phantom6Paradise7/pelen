import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Marked, type Tokens } from "marked";
import { describe, expect, it, vi } from "vitest";
import * as siteDocs from "../../scripts/lib/site-docs.mjs";
import {
  apiRoutes,
  buildLlmsFull,
  buildLlmsTxt,
  copyMarkdownTree,
  renderComponentMarkdown,
  routeHtmlFile,
  siteRoutes,
  writeRouteHtmlFiles,
} from "../../scripts/lib/site-docs.mjs";
import { PELEN_SKILLS } from "../../src/skills/index.js";
import { createEvalCopilotTools, createEvalEngine, memoryEvalStore } from "../../src/eval/server/index.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const components = JSON.parse(
  readFileSync(resolve(repoRoot, "site/content/components.json"), "utf8"),
) as Array<{
  slug: string;
  name: string;
  export: string;
  category: string;
  description: string;
  usage: string;
  propsInterface: string;
}>;
const slugs = [
  "button", "icon-button", "badge", "card", "input", "textarea", "label", "field", "select",
  "switch", "checkbox", "tabs", "dialog", "sheet", "popover", "dropdown-menu", "tooltip",
  "toast", "alert", "empty-state", "skeleton", "spinner", "separator", "table", "kbd",
  "theme-switcher", "app-shell", "sidebar-nav", "mobile-topbar", "page-header", "markdown",
  "tool-call-pill", "attachment-strip", "chat-composer", "chat-message", "chat-thread",
  "chat-session-list", "chat-panel", "chat-launcher", "chat-sidebar", "ai-settings-panel",
  "fallback-ladder-editor", "model-picker", "provider-status-list", "cost-badge", "usage-cost-panel",
  "code-block", "data-table", "sequence-card", "audio-player", "image-viewer", "media-card",
  "asset-grid", "chat-activity-indicator", "system-status-strip", "hardware-card", "cpu-card",
  "gpu-card", "ram-card", "disk-card",
  "metric-card", "progress-bar", "bar-chart", "video-player", "diff-view", "compare-bar",
  "eval-lab",
  "pelen-api-provider",
];

describe("site docs", () => {
  it("wraps docs prose by word, keeps inline code breakable, and styles inline doc code", () => {
    const stylesSource = readFileSync(resolve(repoRoot, "site/src/styles.css"), "utf8");
    expect(stylesSource).toMatch(/\.doc-prose\s*\{[^}]*overflow-wrap:\s*break-word/);
    expect(stylesSource).not.toMatch(/\.doc-prose\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(stylesSource).toMatch(/\.doc-prose\s+:not\(pre\)\s*>\s*code\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(stylesSource).toMatch(/\.doc-prose\s+th\s*\{[^}]*white-space:\s*nowrap/);
    expect(stylesSource).toMatch(/\.doc-inline\s+code\s*\{[^}]*font-family:\s*var\(--font-mono\)/);
  });

  it("embeds EvalLab previews at headingLevel 2 and documents headingLevel and smart dataset selection", () => {
    const previews = readFileSync(resolve(repoRoot, "site/src/registry/previews.tsx"), "utf8");
    expect(previews).toMatch(/<EvalLab[^>]*headingLevel=\{2\}/);

    const docPage = readFileSync(resolve(repoRoot, "site/src/docs/doc-page.tsx"), "utf8");
    expect(docPage).toContain("InlineMarkdown");
    expect(docPage).not.toContain("plainInline(");

    for (const path of ["site/content/eval.md", "skills/pelen-eval/SKILL.md"]) {
      const source = readFileSync(resolve(repoRoot, path), "utf8");
      expect(source, path).toContain("headingLevel");
      expect(source, path).toMatch(/first dataset[^.]*has at least one run/i);
    }
  });

  it("describes all public UI components with importable usage examples", () => {
    expect(components.map((component) => component.slug)).toEqual(slugs);
    for (const component of components) {
      expect(component.slug).toBeTruthy();
      expect(component.name).toBeTruthy();
      expect(component.export).toBeTruthy();
      expect(["primitives", "media", "layout", "chat", "ai", "system", "eval"]).toContain(component.category);
      expect(component.description.trim()).not.toBe("");
      expect(component.usage.trim()).not.toBe("");
      expect(component.usage).toMatch(/from\s+["']@pelen\/kit\/ui["']/);
      expect(component.propsInterface).toBeTruthy();
    }
  });

  it("documents the Pelen Server page with the runtime table and Origin Guard", () => {
    const doc = readFileSync(resolve(repoRoot, "site/content/server.md"), "utf8");
    for (const s of [
      "# Server",
      "createPelenServer",
      "chatFeature",
      "aiSettingsFeature",
      "systemFeature",
      "evalFeature",
      "chatRoute",
      "Origin Guard",
      "allowedOrigins",
      "Bun.serve",
      "Deno.serve",
      "@hono/node-server",
      "SolidStart",
      "PelenApiProvider",
      "retryable",
    ]) {
      expect(doc).toContain(s);
    }
  });

  it("generates fixed docs routes followed by every component route", () => {
    expect(siteRoutes(components as never)).toEqual([
      "/", "/getting-started", "/server", "/runtimes", "/themes", "/icons", "/ai", "/agents", "/chat", "/system", "/eval", "/rpc", "/testing",
      "/components", "/skills",
      ...components.map((component) => `/components/${component.slug}`),
    ]);
  });

  it("builds an llms.txt index with docs, component, and skill links", () => {
    const docs = [
      { slug: "getting-started", title: "Getting started", summary: "Install pelen", markdown: "# Start" },
      { slug: "eval", title: "Evaluation", summary: "Dataset-driven evaluation", markdown: "# Eval" },
    ];
    const skills = [
      { name: "pelen-ui", description: "Build with pelen UI", content: "# UI skill" },
      { name: "pelen-eval", description: "Build eval workflows", content: "# Eval skill" },
    ];
    const output = buildLlmsTxt({
      baseUrl: "https://pelen.dev/",
      docs,
      components: components as never,
      skills,
    });

    expect(output).toMatch(/^# pelen\n\n> /);
    expect(output).toContain("@pelen/kit/eval");
    expect(output).toContain("## Docs");
    expect(output).toContain("https://pelen.dev/docs/getting-started.md");
    expect(output).toContain("https://pelen.dev/docs/eval.md");
    expect(output).toContain("/eval");
    expect(output).toContain("## Components");
    expect(output).toContain("https://pelen.dev/docs/components/chat-sidebar.md");
    expect(output).toContain("## Skills");
    expect(output).toContain("https://pelen.dev/skills/pelen-ui.md");
    expect(output).toContain("https://pelen.dev/skills/pelen-eval.md");
    expect(output).toContain("pelen-eval");
    expect(output).toContain("Build with pelen UI");
  });

  it("includes eval in docs page slugs and generated llms.txt from repo content", async () => {
    const extractApiUrl = pathToFileURL(resolve(repoRoot, "scripts/extract-api.mjs")).href;
    const { readDocs } = (await import(extractApiUrl)) as {
      readDocs: () => Array<{ slug: string; title: string; summary: string; markdown: string }>;
    };
    const docs = readDocs();
    expect(docs.map((doc) => doc.slug)).toEqual([
      "index",
      "getting-started",
      "server",
      "runtimes",
      "themes",
      "icons",
      "ai",
      "agents",
      "chat",
      "system",
      "eval",
      "rpc",
      "testing",
      "components",
      "skills",
    ]);

    const output = buildLlmsTxt({
      baseUrl: "https://pelen.dev/",
      docs,
      components: components as never,
      skills: PELEN_SKILLS.map((skill) => ({
        name: skill.name,
        description: skill.description,
        content: skill.content,
      })),
    });

    expect(output).toContain("@pelen/kit/eval");
    expect(output).toContain("@pelen/kit/eval/server");
    expect(output).toContain("https://pelen.dev/docs/eval.md");
    expect(output).toContain("https://pelen.dev/skills/pelen-eval.md");
    expect(output).toContain("pelen-eval");
  });

  it("assembles llms-full from each docs, component, and skill body", () => {
    const docs = [{ slug: "getting-started", title: "Getting started", summary: "Start", markdown: "# DOC BODY" }];
    const entry = components.find((component) => component.slug === "chat-sidebar")!;
    const skills = [{ name: "pelen-ui", description: "UI skill", content: "# SKILL BODY" }];
    const api = {
      ChatSidebarProps: {
        props: [{ name: "defaultWidth", type: "number", required: false, default: "420", description: "Initial width" }],
      },
    };
    const renderedComponent = renderComponentMarkdown(entry as never, api);
    const output = buildLlmsFull({ docs, components: [entry] as never, api, skills });

    expect(output).toContain("# DOC BODY");
    expect(output).toContain(renderedComponent);
    expect(output).toContain("# SKILL BODY");
    expect(output).toContain("\n\n---\n\n");
  });

  it("renders a component page with usage and extracted props", () => {
    const entry = components.find((component) => component.slug === "chat-sidebar")!;
    const output = renderComponentMarkdown(entry as never, {
      ChatSidebarProps: {
        props: [{ name: "defaultWidth", type: "number", required: false, default: "420", description: "Initial width" }],
      },
    });

    expect(output).toContain("# ChatSidebar");
    expect(output).toContain("```tsx");
    expect(output).toContain("| Prop | Type | Default | Description |");
  });

  it("uses verified caller principals in chat docs authorize examples", () => {
    const chatDoc = readFileSync(resolve(repoRoot, "site/content/chat.md"), "utf8");
    expect(chatDoc).not.toContain('userId: "u_123"');
    expect(chatDoc).not.toContain('userId: "admin"');
    expect(chatDoc).toContain("session.userId");
    expect(chatDoc).toContain("admin.userId");
  });

  it("registers the pre-paint Vite plugin in getting-started docs", () => {
    const startDoc = readFileSync(resolve(repoRoot, "site/content/getting-started.md"), "utf8");
    const prepaintSection = startDoc.slice(startDoc.indexOf("## Pre-paint script"));
    expect(prepaintSection).toMatch(/plugins:\s*\[[^\]]*pelenPrepaint\(\)[^\]]*\]/);
  });

  it("provides preview theme context, portal scoping, and single-Toaster toast scoping in ThemeStrip and previews", () => {
    const stripSource = readFileSync(resolve(repoRoot, "site/src/docs/theme-strip.tsx"), "utf8");
    const previewsSource = readFileSync(resolve(repoRoot, "site/src/registry/previews.tsx"), "utf8");
    const appSource = readFileSync(resolve(repoRoot, "site/src/app.tsx"), "utf8");
    expect(stripSource).toContain("export function usePreviewTheme");
    expect(stripSource).toContain("export function scopeNextToastTheme");
    expect(stripSource).toContain("PreviewThemeContext.Provider");
    expect(stripSource).not.toContain("<Toaster");
    expect(previewsSource).toContain("usePreviewTheme");
    expect(previewsSource).toContain("scopeNextToastTheme");
    expect(previewsSource).not.toContain("<Toaster");
    expect(appSource.match(/<Toaster\b/g)).toHaveLength(1);
  });

  it("escapes prop types containing backslashes before pipes without splitting GFM table columns", () => {
    const entry = components.find((component) => component.slug === "button")!;
    const testProps = [
      { name: "singleSlashPipe", type: "a\\|b", required: false, default: '"a\\|b"', description: "Literal a\\|b value" },
      { name: "quotedSlashPipe", type: '"a\\|b"', required: false, description: "Quoted slash pipe" },
      { name: "doubleSlashPipe", type: '"a\\\\|b"', required: false, description: "Even backslashes before pipe" },
      { name: "tripleSlashPipe", type: '"a\\\\\\|b"', required: false, description: "Odd backslashes before pipe" },
      { name: "backtickType", type: "`foo`", required: false, description: "Contains backticks" },
      { name: "unionType", type: "string | number", required: true, description: "A | B union" },
      { name: "urlSlashPipe", type: "https://example.com/a\\|b", required: false, description: "URL with slash pipe" },
    ];

    const markdown = renderComponentMarkdown(entry as never, {
      ButtonProps: { props: testProps },
    });

    const marked = new Marked({ gfm: true, async: false });
    const tokens = marked.lexer(markdown);
    const table = tokens.find((token): token is Tokens.Table => token.type === "table");
    expect(table).toBeDefined();
    expect(table!.header).toHaveLength(4);
    expect(table!.rows).toHaveLength(testProps.length);

    const html = marked.parse(markdown) as string;
    const decodeEntities = (value: string) =>
      value
        .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, "&");

    const rowMatches = Array.from(html.matchAll(/<tbody>([\s\S]*?)<\/tbody>/g))[0]?.[1] ?? "";
    const trList = Array.from(rowMatches.matchAll(/<tr>([\s\S]*?)<\/tr>/g), (m) => m[1] ?? "");
    expect(trList).toHaveLength(testProps.length);

    for (const [index, prop] of testProps.entries()) {
      expect(table!.rows[index]).toHaveLength(4);
      const cells = Array.from(trList[index]!.matchAll(/<td>([\s\S]*?)<\/td>/g), (m) => m[1] ?? "");
      expect(cells).toHaveLength(4);
      const typeCodeMatch = cells[1]!.match(/^<code>([\s\S]*)<\/code>$/);
      expect(typeCodeMatch, `row ${prop.name}: ${cells[1]}`).not.toBeNull();
      expect(decodeEntities(typeCodeMatch![1]!)).toBe(prop.type);
      expect(decodeEntities(cells[3]!)).toBe(prop.description);
    }
  });

  it("accurately describes Fetch-standard handlers and runtime support in chat docs", () => {
    const chatDoc = readFileSync(resolve(repoRoot, "site/content/chat.md"), "utf8");
    expect(chatDoc).toContain("Request");
    expect(chatDoc).toContain("Response");
    expect(chatDoc).toContain("ReadableStream");
    expect(chatDoc).toContain("Node.js 22.13+");
    expect(chatDoc).not.toContain("nodejs_compat");
    expect(chatDoc).toContain("CooldownStore");
    expect(chatDoc).toContain("@pelen/kit/ai/fs");
    expect(chatDoc).toContain("/runtimes");
    expect(chatDoc).toMatch(
      /`createChatHandler` and `createAiSettingsHandler` return Fetch-standard `\((?:req|request): Request\) => Promise<Response>`/,
    );
    expect(chatDoc).toMatch(/`createSSEResponse` returns a Fetch `Response` directly/);
    expect(chatDoc).not.toMatch(
      /`createChatHandler`, `createSSEResponse`, and `createAiSettingsHandler`.*=> Promise<Response>/,
    );
    expect(chatDoc).not.toMatch(/works in Bun, Deno, Cloudflare Workers, Node/);
  });

  it("prefixes DocProse heading IDs per skill preview on the Skills page", () => {
    const skillsRoute = readFileSync(resolve(repoRoot, "site/src/routes/skills.tsx"), "utf8");
    expect(skillsRoute).toContain("idPrefix={skill.name}");
  });

  it("matches real pelen/ai, pelen/ui icon, and pelen/rpc signatures across docs and live previews", () => {
    const rpcDoc = readFileSync(resolve(repoRoot, "site/content/rpc.md"), "utf8");
    expect(rpcDoc).not.toContain("router.structured");
    expect(rpcDoc).toContain("router.completeObject");
    expect(rpcDoc).toContain("trpcEvalClient(trpc.eval)");
    expect(rpcDoc).not.toContain("trpcEvalClient(trpc)");

    const iconsDoc = readFileSync(resolve(repoRoot, "site/content/icons.md"), "utf8");
    expect(iconsDoc).not.toMatch(/<Icon(?!Button\b)\w+[^>]*\blabel=/);
    expect(iconsDoc).not.toContain('role="img"');
    expect(iconsDoc).toContain('<IconButton label="Copy snippet">');
    expect(iconsDoc).toContain('<IconCopy size={18} />');
    expect(iconsDoc).toContain('aria-hidden="true"');

    const themesRoute = readFileSync(resolve(repoRoot, "site/src/routes/themes.tsx"), "utf8");
    expect(themesRoute).toContain('anthropic({ defaultModel: "claude-sonnet-5-5" })');
    expect(themesRoute).toContain("router.complete(");
    expect(themesRoute).not.toContain("router.chat(");
    expect(themesRoute).toContain("res.route.provider");
    expect(themesRoute).not.toContain("res.provider");

    const codeBlockDoc = components.find((component) => component.slug === "code-block")!;
    expect(codeBlockDoc.usage).toContain('anthropic({ defaultModel: "claude-sonnet-5-5" })');
    for (const component of components) {
      expect(component.usage, `${component.slug} must not call anthropic() without defaultModel`).not.toContain("anthropic()");
    }
  });

  it("renders geometric copy/check SVG icons with toggled aria-label in DocProse code copy buttons", () => {
    const docProseSource = readFileSync(resolve(repoRoot, "site/src/docs/doc-prose.tsx"), "utf8");
    const stylesSource = readFileSync(resolve(repoRoot, "site/src/styles.css"), "utf8");

    expect(docProseSource).toContain("http://www.w3.org/2000/svg");
    expect(docProseSource).toContain('copied ? "Copied" : "Copy code"');
    expect(docProseSource).not.toContain('button.textContent = "Copy"');
    expect(docProseSource).not.toContain('copied ? "Copied" : "Copy"');
    expect(stylesSource).toMatch(/\.doc-prose\s+\.doc-code-copy\s*\{[^}]*display:\s*inline-flex/);
  });

  it("matches pelen/eval untrusted tags, copilot tool names, and site build/tsconfig paths", () => {
    const evalDoc = readFileSync(resolve(repoRoot, "site/content/eval.md"), "utf8");
    expect(evalDoc).toContain("<untrusted_input>");
    expect(evalDoc).toContain("<untrusted_output>");
    expect(evalDoc).toContain("<untrusted_expected>");
    expect(evalDoc).not.toContain("<untrusted_artifact>");
    expect(evalDoc).not.toContain("eval_inspect_dataset");
    expect(evalDoc).toContain("trpcEvalClient(trpc.eval)");
    expect(evalDoc).not.toContain("trpcEvalClient(trpc)");

    const evalSkill = readFileSync(resolve(repoRoot, "skills/pelen-eval/SKILL.md"), "utf8");
    expect(evalSkill).toContain("trpcEvalClient(trpc.eval)");
    expect(evalSkill).not.toContain("trpcEvalClient(trpc)");
    expect(evalSkill).toContain("client={client}");

    const copilotTools = createEvalCopilotTools({
      engine: createEvalEngine({ store: memoryEvalStore() }),
    });
    expect(copilotTools).toHaveLength(7);
    for (const tool of copilotTools) {
      expect(evalDoc, `site/content/eval.md missing copilot tool ${tool.name}`).toContain(`\`${tool.name}\``);
    }

    const siteTsconfig = JSON.parse(readFileSync(resolve(repoRoot, "site/tsconfig.json"), "utf8")) as {
      compilerOptions: { paths: Record<string, string[]> };
    };
    expect(siteTsconfig.compilerOptions.paths["@pelen/kit/eval"]).toEqual(["../src/eval/index.ts"]);
    expect(siteTsconfig.compilerOptions.paths["@pelen/kit/eval/server"]).toEqual(["../src/eval/server/index.ts"]);

    const viteConfig = readFileSync(resolve(repoRoot, "site/vite.config.ts"), "utf8");
    expect(viteConfig).toMatch(/find:\s*\/\^@pelen\\\/kit\\\/\([^)]*\beval\b[^)]*\)\$\//);
    expect(viteConfig).toMatch(/find:\s*\/\^@pelen\\\/kit\\\/\([^)]*\beval\b[^)]*\)\\\/server\$\//);
  });

  it("configures https://pelen.dev/ as the default site URL, root base, and canonical metadata", async () => {
    const extractApiUrl = pathToFileURL(resolve(repoRoot, "scripts/extract-api.mjs")).href;
    const extractApi = (await import(extractApiUrl)) as { DEFAULT_SITE_URL?: string };
    expect(extractApi.DEFAULT_SITE_URL).toBe("https://pelen.dev/");

    const viteConfig = readFileSync(resolve(repoRoot, "site/vite.config.ts"), "utf8");
    expect(viteConfig).not.toContain("/pelen/");
    expect(viteConfig).toMatch(/PELEN_BASE\s*\?\?\s*["']\/["']/);
    expect(viteConfig).toContain('.replace(/\\/+$/, "")');

    const skillsDoc = readFileSync(resolve(repoRoot, "site/content/skills.md"), "utf8");
    expect(skillsDoc).toContain("https://pelen.dev/skills/pelen-ui.md");
    expect(skillsDoc).toContain("https://pelen.dev/skills/pelen-skills.md");
    expect(skillsDoc).not.toContain("dennisloska.github.io");

    const indexHtml = readFileSync(resolve(repoRoot, "site/index.html"), "utf8");
    expect(indexHtml).toContain('<link rel="canonical" href="https://pelen.dev/" />');
    expect(indexHtml).toContain('property="og:url" content="https://pelen.dev/"');
    expect(indexHtml).toContain('property="og:type"');
    expect(indexHtml).toContain('name="twitter:card"');

    const siteLibPath = resolve(repoRoot, "site/src/lib/site.ts");
    expect(existsSync(siteLibPath), "expected site/src/lib/site.ts to exist").toBe(true);
    const siteLib = readFileSync(siteLibPath, "utf8");
    expect(siteLib).toContain("SITE_URL");
    expect(siteLib).toContain("canonicalUrl");

    const appSource = readFileSync(resolve(repoRoot, "site/src/app.tsx"), "utf8");
    expect(appSource).toContain("canonicalUrl");
    expect(appSource).toContain("KNOWN_PATHS");
    expect(appSource).toContain("KNOWN_PATHS.has(path)");
    expect(appSource).toContain("/components/${entry.slug}");
    expect(appSource).toContain('meta[name="robots"]');
    expect(appSource).toContain("robotsMeta?.remove()");
    expect(appSource).toContain("canonicalLink?.remove()");
    expect(appSource).toContain("ogUrl?.remove()");
    expect(appSource).toContain('"noindex"');
  });

  it("computes canonicalUrl, stripBase, and assetUrl at root / and with /pelen/ base", async () => {
    vi.doMock("@pelen/kit/ui", () => ({ toast: () => undefined }));
    try {
      vi.resetModules();
      vi.stubEnv("BASE_URL", "/");
      vi.stubGlobal("__PELEN_SITE_URL__", "https://pelen.dev///");
      const rootSite = await import("../../site/src/lib/site.js");
      expect(rootSite.BASE_URL).toBe("/");
      expect(rootSite.ROUTER_BASE).toBe("");
      expect(rootSite.SITE_URL).toBe("https://pelen.dev");
      expect(rootSite.canonicalUrl("/")).toBe("https://pelen.dev/");
      expect(rootSite.canonicalUrl("/themes")).toBe("https://pelen.dev/themes");
      expect(rootSite.canonicalUrl("/themes/")).toBe("https://pelen.dev/themes");
      expect(rootSite.assetUrl("llms.txt")).toBe("/llms.txt");
      expect(rootSite.assetUrl("/docs/eval.md")).toBe("/docs/eval.md");
      expect(rootSite.stripBase("/")).toBe("/");
      expect(rootSite.stripBase("/themes/")).toBe("/themes");
      expect(rootSite.stripBase("/components/chat-sidebar/")).toBe("/components/chat-sidebar");

      vi.resetModules();
      vi.stubEnv("BASE_URL", "/pelen/");
      vi.stubGlobal("__PELEN_SITE_URL__", "https://pelen.dev/");
      const subpathSite = await import("../../site/src/lib/site.js");
      expect(subpathSite.BASE_URL).toBe("/pelen/");
      expect(subpathSite.ROUTER_BASE).toBe("/pelen");
      expect(subpathSite.canonicalUrl("/")).toBe("https://pelen.dev/");
      expect(subpathSite.canonicalUrl("/getting-started/")).toBe("https://pelen.dev/getting-started");
      expect(subpathSite.assetUrl("llms.txt")).toBe("/pelen/llms.txt");
      expect(subpathSite.assetUrl("/docs/eval.md")).toBe("/pelen/docs/eval.md");
      expect(subpathSite.stripBase("/pelen")).toBe("/");
      expect(subpathSite.stripBase("/pelen/")).toBe("/");
      expect(subpathSite.stripBase("/pelen/themes/")).toBe("/themes");
      expect(subpathSite.stripBase("/pelen-other")).toBe("/pelen-other");
    } finally {
      vi.doUnmock("@pelen/kit/ui");
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("builds Cloudflare Pages _headers, robots.txt, sitemap.xml, and route HTML metadata", () => {
    const helpers = siteDocs as typeof siteDocs & {
      buildCloudflareHeaders?: () => string;
      buildRobotsTxt?: (baseUrl: string) => string;
      buildSitemapXml?: (baseUrl: string, routes: string[]) => string;
      routeCanonicalUrl?: (baseUrl: string, route: string) => string;
      rewriteRouteHtml?: (
        html: string,
        options: { canonicalUrl?: string; noindex?: boolean },
      ) => string;
    };

    expect(typeof helpers.buildCloudflareHeaders).toBe("function");
    const headers = helpers.buildCloudflareHeaders!();
    const parseBlocks = (content: string) => {
      const blocks = new Map<string, string[]>();
      let current: string | null = null;
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trimEnd();
        if (!line.trim() || line.trimStart().startsWith("#")) continue;
        if (!/^\s/.test(line)) {
          current = line.trim();
          if (!blocks.has(current)) blocks.set(current, []);
        } else if (current) {
          blocks.get(current)!.push(line.trim());
        }
      }
      return blocks;
    };
    const blocks = parseBlocks(headers);

    const rootHeaders = blocks.get("/*") ?? [];
    expect(rootHeaders).toContain("X-Content-Type-Options: nosniff");
    expect(rootHeaders).toContain("X-Frame-Options: DENY");
    expect(rootHeaders).toContain("Referrer-Policy: strict-origin-when-cross-origin");
    expect(rootHeaders.some((h) => h.startsWith("Permissions-Policy:"))).toBe(true);
    expect(rootHeaders).toContain("Cache-Control: public, max-age=0, must-revalidate");

    expect(blocks.has("/*.html")).toBe(false);
    expect(blocks.has("/skills/*")).toBe(false);

    const expectDetachedCacheControl = (path: string, expectedCacheControl: string) => {
      const block = blocks.get(path) ?? [];
      const detachIdx = block.indexOf("! Cache-Control");
      const cacheIdx = block.indexOf(`Cache-Control: ${expectedCacheControl}`);
      expect(detachIdx, `${path} must detach Cache-Control`).toBeGreaterThanOrEqual(0);
      expect(
        cacheIdx,
        `${path} must set Cache-Control: ${expectedCacheControl} after ! Cache-Control`,
      ).toBeGreaterThan(detachIdx);
    };

    expectDetachedCacheControl("/assets/*", "public, max-age=31536000, immutable");
    expectDetachedCacheControl("/llms.txt", "public, max-age=3600");
    expectDetachedCacheControl("/llms-full.txt", "public, max-age=3600");
    expectDetachedCacheControl("/*.md", "public, max-age=3600");
    expectDetachedCacheControl("/robots.txt", "public, max-age=3600");
    expectDetachedCacheControl("/sitemap.xml", "public, max-age=3600");

    expect(blocks.get("/llms.txt")).toContain("Content-Type: text/plain; charset=utf-8");
    expect(blocks.get("/llms-full.txt")).toContain("Content-Type: text/plain; charset=utf-8");
    expect(blocks.get("/robots.txt")).toContain("Content-Type: text/plain; charset=utf-8");
    expect(blocks.get("/*.md")).toContain("Content-Type: text/markdown; charset=utf-8");
    expect(blocks.get("/sitemap.xml")).toContain("Content-Type: application/xml; charset=utf-8");

    expect(typeof helpers.routeCanonicalUrl).toBe("function");
    expect(helpers.routeCanonicalUrl!("https://pelen.dev///", "/")).toBe("https://pelen.dev/");
    expect(helpers.routeCanonicalUrl!("https://pelen.dev///", "/themes/")).toBe(
      "https://pelen.dev/themes",
    );

    const multiSlashLlms = buildLlmsTxt({
      baseUrl: "https://pelen.dev///",
      docs: [{ slug: "getting-started", title: "Start", summary: "Install", markdown: "# Start" }],
      components: [components[0]! as never],
      skills: [{ name: "pelen-ui", description: "UI", content: "# UI" }],
    });
    expect(multiSlashLlms).toContain("https://pelen.dev/llms-full.txt");
    expect(multiSlashLlms).toContain("https://pelen.dev/docs/getting-started.md");
    expect(multiSlashLlms).toContain("https://pelen.dev/skills/pelen-ui.md");
    expect(multiSlashLlms).not.toContain("https://pelen.dev//");

    expect(typeof helpers.buildRobotsTxt).toBe("function");
    const robots = helpers.buildRobotsTxt!("https://pelen.dev/");
    expect(robots).toContain("User-agent: *");
    expect(robots).toContain("Allow: /");
    expect(robots).toContain("Sitemap: https://pelen.dev/sitemap.xml");
    expect(helpers.buildRobotsTxt!("https://pelen.dev///")).toBe(robots);

    expect(typeof helpers.buildSitemapXml).toBe("function");
    const sitemap = helpers.buildSitemapXml!("https://pelen.dev/", [
      "/",
      "/getting-started",
      "/components/chat-sidebar",
    ]);
    expect(sitemap).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    expect(sitemap).toContain("<urlset");
    expect(sitemap).toContain("<loc>https://pelen.dev/</loc>");
    expect(sitemap).toContain("<loc>https://pelen.dev/getting-started</loc>");
    expect(sitemap).toContain("<loc>https://pelen.dev/components/chat-sidebar</loc>");
    expect(sitemap).toContain("</urlset>");
    expect(
      helpers.buildSitemapXml!("https://pelen.dev///", [
        "/",
        "/getting-started",
        "/components/chat-sidebar",
      ]),
    ).toBe(sitemap);

    expect(typeof helpers.rewriteRouteHtml).toBe("function");
    const sampleHtml = [
      "<!doctype html>",
      "<html><head>",
      '<link rel="canonical" href="https://pelen.dev/" />',
      '<meta property="og:url" content="https://pelen.dev/" />',
      "</head><body></body></html>",
    ].join("\n");

    const rewritten = helpers.rewriteRouteHtml!(sampleHtml, {
      canonicalUrl: "https://pelen.dev/themes",
    });
    expect(rewritten).toContain('<link rel="canonical" href="https://pelen.dev/themes" />');
    expect(rewritten).toContain('<meta property="og:url" content="https://pelen.dev/themes" />');
    expect(rewritten).not.toContain('href="https://pelen.dev/"');

    const noindexHtml = helpers.rewriteRouteHtml!(sampleHtml, { noindex: true });
    expect(noindexHtml).not.toContain('rel="canonical"');
    expect(noindexHtml).not.toContain('property="og:url"');
    expect(noindexHtml).toContain('<meta name="robots" content="noindex" />');

    const reversedRobotsHtml = [
      "<!doctype html>",
      "<html><head>",
      '<meta content="noindex, nofollow" name="robots" />',
      "</head><body></body></html>",
    ].join("\n");
    const reversedNoindex = helpers.rewriteRouteHtml!(reversedRobotsHtml, { noindex: true });
    expect(reversedNoindex.match(/name=["']robots["']/gi)).toHaveLength(1);

    const minimalHtml = "<!doctype html>\n<html>\n  <head>\n    <title>Test</title>\n  </head>\n  <body></body>\n</html>";
    const inserted = helpers.rewriteRouteHtml!(minimalHtml, {
      canonicalUrl: "https://pelen.dev/eval",
    });
    expect(inserted).toContain('<link rel="canonical" href="https://pelen.dev/eval" />');
    expect(inserted).toContain('<meta property="og:url" content="https://pelen.dev/eval" />');
    expect(inserted.indexOf('rel="canonical"')).toBeLessThan(inserted.indexOf("</head>"));
    expect(inserted.indexOf('property="og:url"')).toBeLessThan(inserted.indexOf("</head>"));

    const partialHtml =
      '<!doctype html>\n<html>\n  <head>\n    <link rel="canonical" href="https://pelen.dev/" />\n  </head>\n  <body></body>\n</html>';
    const partialRewritten = helpers.rewriteRouteHtml!(partialHtml, {
      canonicalUrl: "https://pelen.dev/rpc",
    });
    expect(partialRewritten.match(/rel="canonical"/g)).toHaveLength(1);
    expect(partialRewritten).toContain('<link rel="canonical" href="https://pelen.dev/rpc" />');
    expect(partialRewritten).toContain('<meta property="og:url" content="https://pelen.dev/rpc" />');

    const specialUrl = `https://pelen.dev/search?a=1&b="$&'$1"`;
    const escapedSpecialUrl = "https://pelen.dev/search?a=1&amp;b=&quot;$&amp;&#39;$1&quot;";
    const specialRewritten = helpers.rewriteRouteHtml!(sampleHtml, { canonicalUrl: specialUrl });
    expect(specialRewritten).toContain(`<link rel="canonical" href="${escapedSpecialUrl}" />`);
    expect(specialRewritten).toContain(`<meta property="og:url" content="${escapedSpecialUrl}" />`);
    const specialInserted = helpers.rewriteRouteHtml!(minimalHtml, { canonicalUrl: specialUrl });
    expect(specialInserted).toContain(`<link rel="canonical" href="${escapedSpecialUrl}" />`);
    expect(specialInserted).toContain(`<meta property="og:url" content="${escapedSpecialUrl}" />`);
  });

  const routeBaseHtml = [
    "<!doctype html>",
    "<html>",
    "  <head>",
    '    <link rel="canonical" href="https://pelen.dev/" />',
    '    <meta property="og:url" content="https://pelen.dev/" />',
    "  </head>",
    '  <body><div id="root"></div></body>',
    "</html>",
  ].join("\n");

  function withRouteDist(run: (distDir: string, written: string[]) => void, setup?: (distDir: string) => void) {
    const distDir = mkdtempSync(join(tmpdir(), "pelen-site-routes-"));
    try {
      setup?.(distDir);
      const written = writeRouteHtmlFiles({
        distDir,
        baseHtml: routeBaseHtml,
        siteUrl: "https://pelen.dev",
        routes: siteRoutes(components as never),
      });
      run(distDir, written);
    } finally {
      rmSync(distDir, { recursive: true, force: true });
    }
  }

  it("maps routes to flat Cloudflare Pages HTML files", () => {
    expect(routeHtmlFile("/")).toBe("index.html");
    expect(routeHtmlFile("/getting-started")).toBe("getting-started.html");
    expect(routeHtmlFile("/components/chat-sidebar")).toBe("components/chat-sidebar.html");
  });

  it("emits every route as a flat <route>.html file with no <route>/index.html copies", () => {
    withRouteDist((distDir, written) => {
      const routes = siteRoutes(components as never);
      expect(written).toEqual([...routes.map(routeHtmlFile), "404.html"]);

      for (const route of routes) {
        const flatFile = routeHtmlFile(route);
        expect(
          existsSync(resolve(distDir, flatFile)),
          `Cloudflare Pages serves ${route} only from <dist>/${flatFile}`,
        ).toBe(true);

        if (route !== "/") {
          expect(
            existsSync(resolve(distDir, `.${route}`, "index.html")),
            `<dist>${route}/index.html must not exist; Cloudflare Pages only serves <dist>${route}.html`,
          ).toBe(false);
        }
      }

      // Route copies must not survive as directories for any non-root route.
      const leftovers = readdirSync(distDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .filter((name) => existsSync(resolve(distDir, name, "index.html")));
      expect(leftovers, "route directories with index.html copies must not be written").toEqual([]);
    });
  });

  it("keeps per-route canonical metadata in the flat route files and noindex in 404.html", () => {
    withRouteDist((distDir) => {
      const rootHtml = readFileSync(resolve(distDir, "index.html"), "utf8");
      expect(rootHtml).toContain('<link rel="canonical" href="https://pelen.dev/" />');
      expect(rootHtml).toContain('<meta property="og:url" content="https://pelen.dev/" />');

      for (const [file, canonicalUrl] of [
        ["getting-started.html", "https://pelen.dev/getting-started"],
        ["components.html", "https://pelen.dev/components"],
        ["components/chat-sidebar.html", "https://pelen.dev/components/chat-sidebar"],
      ] as const) {
        expect(existsSync(resolve(distDir, file)), `<dist>/${file} is missing`).toBe(true);
        const html = readFileSync(resolve(distDir, file), "utf8");
        expect(html, `${file} canonical`).toContain(`<link rel="canonical" href="${canonicalUrl}" />`);
        expect(html, `${file} og:url`).toContain(`<meta property="og:url" content="${canonicalUrl}" />`);
        expect(html.match(/rel="canonical"/g), `${file} has one canonical`).toHaveLength(1);
      }

      const notFoundHtml = readFileSync(resolve(distDir, "404.html"), "utf8");
      expect(notFoundHtml).toContain("noindex");
      expect(notFoundHtml).not.toContain('rel="canonical"');
      expect(notFoundHtml).not.toContain('property="og:url"');
    });
  });

  it("serves the /skills route from skills.html while keeping skill downloads under <dist>/skills/", () => {
    withRouteDist(
      (distDir) => {
        expect(existsSync(resolve(distDir, "skills.html")), "expected skills.html for the /skills route").toBe(true);
        expect(
          existsSync(resolve(distDir, "skills/index.html")),
          "skills/index.html route copy must not exist; the /skills directory holds skill downloads only",
        ).toBe(false);

        const downloads = readdirSync(resolve(distDir, "skills")).sort();
        expect(downloads).toEqual(["pelen-skills.md", "pelen-ui.md"]);
        expect(readFileSync(resolve(distDir, "skills/pelen-skills.md"), "utf8")).toBe("# bundle\n");
      },
      (distDir) => {
        mkdirSync(resolve(distDir, "skills"), { recursive: true });
        writeFileSync(resolve(distDir, "skills/pelen-skills.md"), "# bundle\n");
        writeFileSync(resolve(distDir, "skills/pelen-ui.md"), "# ui\n");
      },
    );
  });

  it("copies generated docs recursively and emits flat API route html files", () => {
    const from = mkdtempSync(join(tmpdir(), "pelen-gen-"));
    const to = mkdtempSync(join(tmpdir(), "pelen-dist-"));
    try {
      mkdirSync(join(from, "components"), { recursive: true });
      mkdirSync(join(from, "api"), { recursive: true });
      writeFileSync(join(from, "components/button.md"), "# Button\n");
      writeFileSync(join(from, "api/chat.md"), "# chat\n");
      writeFileSync(join(from, "api/index.md"), "# API reference\n");
      writeFileSync(join(from, "api/ignore.json"), "{}");
      expect(copyMarkdownTree(from, to).sort()).toEqual(["api/chat.md", "api/index.md", "components/button.md"]);
      expect(readFileSync(join(to, "api/chat.md"), "utf8")).toBe("# chat\n");
      const written = writeRouteHtmlFiles({
        distDir: to,
        baseHtml: '<html><head><link rel="canonical" href="https://pelen.dev/" /></head></html>',
        siteUrl: "https://pelen.dev",
        routes: apiRoutes([{ slug: "kit", aliasOf: "ai" }, { slug: "chat" }]),
      });
      expect(written).toEqual(["api.html", "api/chat.html", "404.html"]);
      expect(readFileSync(join(to, "api/chat.html"), "utf8")).toContain('href="https://pelen.dev/api/chat"');
    } finally {
      rmSync(from, { recursive: true, force: true });
      rmSync(to, { recursive: true, force: true });
    }
  });

  it("keeps KNOWN_PATHS and static <Route> declarations in site/src/app.tsx in parity with siteRoutes(components)", () => {
    const appSource = readFileSync(resolve(repoRoot, "site/src/app.tsx"), "utf8");

    const knownPathsBlock = appSource.match(/const\s+KNOWN_PATHS\s*=\s*new\s+Set(?:<[^>]+>)?\(\s*\[([\s\S]*?)\]\s*\)/);
    expect(knownPathsBlock, "expected KNOWN_PATHS Set declaration in site/src/app.tsx").not.toBeNull();

    const knownStaticPaths = Array.from(
      knownPathsBlock![1]!.matchAll(/["'](\/[^"']*)["']/g),
      (match) => match[1]!,
    );
    expect(knownPathsBlock![1]).toMatch(/\.\.\.components\.map\(\s*\(\s*\w+\s*\)\s*=>\s*`\/components\/\$\{\w+\.slug\}`\s*\)/);
    expect(knownPathsBlock![1]).toMatch(/\.\.\.API_PATHS/);
    const routeStaticPaths = Array.from(
      appSource.matchAll(/<Route\s+path=["'](\/[^"':*]*)["']/g),
      (match) => match[1]!,
    ).filter((path) => path !== "/api");
    expect(appSource).toMatch(/<Route\s+path=["']\/components\/:slug["']/);
    expect(appSource).toMatch(/<Route\s+path=["']\/api["']/);
    expect(appSource).toMatch(/<Route\s+path=["']\/api\/:slug["']/);

    const componentPaths = components.map((component) => `/components/${component.slug}`);
    const expectedRoutes = siteRoutes(components as never);

    expect([...knownStaticPaths, ...componentPaths]).toEqual(expectedRoutes);
    expect([...routeStaticPaths, ...componentPaths]).toEqual(expectedRoutes);
  });
});
