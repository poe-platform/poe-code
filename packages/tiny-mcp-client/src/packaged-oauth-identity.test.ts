import { expect, it } from "vitest";
import { OAuthError } from "mcp-oauth";
import { HttpTransport, McpClient } from "../dist/index.js";
import { HttpTransport as BrowserTransport, McpClient as BrowserClient } from "../dist/index.browser.js";

it.each([
  ["node", McpClient, HttpTransport],
  ["browser", BrowserClient, BrowserTransport]
] as const)("preserves the public OAuthError identity in the %s package", async (_target, Client, Transport) => {
  const client = new Client({ clientInfo: { name: "oauth-identity", version: "1" } });
  const transport = new Transport({
    url: "https://example.invalid/mcp",
    fetch: async () => new Response("", {
      status: 403,
      headers: { "WWW-Authenticate": 'Bearer error="insufficient_scope", error_description="insufficient scope"' }
    }),
    oauth: { provider: { handleUnauthorized: async () => ({ action: "fail" }) } }
  });
  try {
    await expect(client.connect(transport)).rejects.toBeInstanceOf(OAuthError);
  } finally {
    await client.close();
  }
});
