import { expect, it, vi } from "vitest";
import { Shell, createMemoryFuseFileSystem } from "@poe-platform/safe-bash";
import { CommandRegistry } from "@poe-platform/safe-bash/contracts";
import type { DefaultOAuthClientProviderOptions, StoredOAuthSession } from "mcp-oauth";
import { createRemoteMcpCommands } from "safe-bash-command-mcp";

it.each(["signal", "timeoutMs", "redirectUri", "waitForCallback"] as const)(
  "Shell retains hidden browser %s through the published MCP command", async field => {
    const controller = new AbortController(), canceled = new Error("original browser signal canceled");
    const redirectUri = "https://callback.example/callback?app=original";
    const callback = vi.fn(async function(this: unknown, request: { authorizationUrl: string; redirectUri: string }) {
      expect(this).toBe(browser);
      expect(request.redirectUri).toBe(redirectUri);
      const response = new URL(request.redirectUri);
      response.searchParams.set("state", new URL(request.authorizationUrl).searchParams.get("state")!);
      response.searchParams.set("code", "005930");
      return response.href;
    });
    const browser: DefaultOAuthClientProviderOptions["browser"] = { redirectUri, waitForCallback: callback };
    const original = field === "signal" ? controller.signal : field === "timeoutMs" ? 0 : field === "redirectUri" ? redirectUri : callback;
    Object.defineProperty(browser, field, { value: original, configurable: true, enumerable: false });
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
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: rpc.method === "initialize" ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "synthetic", version: "1" } }
        : rpc.method === "tools/list" ? { tools: [tool] } : { content: [{ type: "text", text: "005930" }] } });
    });
    const commands = await createRemoteMcpCommands([{ name: "catalog", url: resource, protocolVersion: "2025-03-26", oauth, tools: [tool] }], { fetch });
    expect(fetch).not.toHaveBeenCalled();
    Object.defineProperty(browser, field, { value: undefined });
    if (field === "signal") controller.abort(canceled);
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(commands) });
    try {
      const result = await shell.exec("catalog echo");
      if (field === "signal" || field === "timeoutMs") {
        expect(result.exitCode).toBe(1);
        expect(save).not.toHaveBeenCalled();
        expect(callback).not.toHaveBeenCalled();
      } else {
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toContain("005930");
        expect(callback).toHaveBeenCalledOnce();
        expect(save).toHaveBeenCalled();
      }
    } finally { await shell.dispose(); }
  }
);
