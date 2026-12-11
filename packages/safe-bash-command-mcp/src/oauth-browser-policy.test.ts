import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import type { DefaultOAuthClientProviderOptions, StoredOAuthSession } from "mcp-oauth";
import type { HttpTransportOptions } from "tiny-mcp-client";
import { accessRemoteMcpResources, createRemoteMcpCommands, fetchRemoteMcpSchema } from "./index.js";

const selected = vi.hoisted(() => ({ options: undefined as Record<string, unknown> | undefined }));
vi.mock("tiny-mcp-client", async importOriginal => {
  const actual = await importOriginal<typeof import("tiny-mcp-client")>();
  return { ...actual, HttpTransport: class extends actual.HttpTransport {
    constructor(options: HttpTransportOptions) {
      const oauth = options.oauth as DefaultOAuthClientProviderOptions;
      selected.options = oauth.browser as Record<string, unknown>;
      super({ ...options, oauth: { ...oauth, browser: { ...oauth.browser,
        redirectUri: "https://callback.example/callback",
        waitForCallback: async ({ authorizationUrl, redirectUri }) => {
          const callback = new URL(redirectUri);
          callback.searchParams.set("state", new URL(authorizationUrl).searchParams.get("state")!);
          callback.searchParams.set("code", "005930");
          return callback.href;
        }
      } } });
    }
  } };
});

const fields = ["signal", "timeoutMs", "redirectUri", "createServer", "openBrowser", "readLine"] as const;
it.each((["schema", "command", "resource"] as const).flatMap(route => fields.map(field => ({ route, field }))))(
  "preserves nonenumerable browser $field through $route", async ({ route, field }) => {
    const controller = new AbortController(), canceled = new Error("original browser signal canceled");
    const original = field === "signal" ? controller.signal : field === "timeoutMs" ? 17
      : field === "redirectUri" ? "http://127.0.0.1:39119/original?app=one" : vi.fn(function(this: unknown) { return this; });
    const browser = Object.defineProperty({}, field, { value: original, configurable: true }) as DefaultOAuthClientProviderOptions["browser"];
    const resource = "https://resource.example/mcp", issuer = "https://auth.example";
    const tool = { name: "echo", inputSchema: { type: "object" } };
    let session: StoredOAuthSession | null = null;
    const save = vi.fn(async (_key: string, value: StoredOAuthSession) => { session = value; });
    const oauth: DefaultOAuthClientProviderOptions = { client: { mode: "static", clientId: "original" }, browser,
      sessionStore: { load: async () => session, save, clear: async () => { session = null; } } };
    const fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const target = String(input);
      if (target === `${resource}/metadata`) return Response.json({ resource, authorization_servers: [issuer] });
      if (target === `${issuer}/token`) return Response.json({ access_token: "original", token_type: "Bearer" });
      if (target !== resource) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] });
      if (new Headers(init?.headers).get("Authorization") !== "Bearer original") return new Response(null, { status: 401, headers: { "WWW-Authenticate": `Bearer resource_metadata="${resource}/metadata"` } });
      if (init?.method === "GET") return new Response(null, { status: 405 });
      const rpc = JSON.parse(String(init?.body));
      if (rpc.method === "notifications/initialized") return new Response(null, { status: 202 });
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: rpc.method === "initialize" ? { protocolVersion: "2025-03-26", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "synthetic", version: "1" } }
        : rpc.method === "tools/list" ? { tools: [tool] } : rpc.method === "tools/call" ? { content: [{ type: "text", text: "005930" }] } : { contents: [{ uri: "memo://005930", text: "complete" }] } });
    });
    const server = { name: "catalog", url: resource, protocolVersion: "2025-03-26" as const, oauth };
    selected.options = undefined;
    if (route === "command") {
      const commands = await createRemoteMcpCommands([{ ...server, tools: [tool] }], { fetch });
      expect(fetch).not.toHaveBeenCalled();
      Object.defineProperty(browser, field, { value: undefined });
      if (field === "signal") controller.abort(canceled);
      const fs = createMemoryFuseFileSystem(), args = createCommandArguments([]).withValues(["echo"]);
      const context: CommandContext = { command: "catalog", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
      try { expect((await commands[0]!.execute(context)).exitCode).toBe(field === "signal" ? 1 : 0); }
      finally { await fs.destroy(); }
    } else {
      if (field === "signal") controller.abort(canceled);
      const operation = route === "schema" ? fetchRemoteMcpSchema(server, { fetch }) : accessRemoteMcpResources(server, { operation: "read", uri: "memo://005930" }, { fetch });
      if (field === "signal") await expect(operation).rejects.toBe(canceled); else await operation;
    }
    if (field === "signal") { expect((selected.options?.signal as AbortSignal).reason).toBe(canceled); expect(save).not.toHaveBeenCalled(); }
    else if (typeof original === "function") {
      const callback = selected.options?.[field] as () => unknown;
      expect(callback()).toBe(browser); expect(original).toHaveBeenCalledOnce();
    } else expect(selected.options?.[field]).toBe(original);
  }
);
