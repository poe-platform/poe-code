import type { HttpTransportFetch } from "tiny-mcp-client";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
const bytes = (value: string) => new TextEncoder().encode(value);
export function fixture() {
  const calls: Array<{ host: string; method: string; params: Record<string, unknown> }> = [];
  const skill = "---\nname: demo\ndescription: Demo\n---\n# Demo\n";
  let content = "first";
  const fetch: HttpTransportFetch = async (url, init) => {
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init.body));
    const host = new URL(String(url)).hostname;
    calls.push({ host, method: request.method, params: request.params });
    let result: object;
    switch (request.method) {
      case "server/discover": result = { supportedVersions: ["2026-07-28"], capabilities: { tools: {}, resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } } }; break;
      case "tools/list": result = { tools: [{ name: "echo", description: "Echo text", inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } }] }; break;
      case "resources/list": result = { resources: [{ name: "memo", uri: "memo://one" }, { name: "nested", uri: "memo://one/child" }] }; break;
      case "resources/templates/list": result = { resourceTemplates: [] }; break;
      case "skills/list": result = { skills: [{ uri: "skill://demo/SKILL.md", frontmatter: { name: "demo", description: "Demo" }, resources: [{ uri: "skill://demo/SKILL.md", size: bytes(skill).length, digest: `sha256:${bytesToHex(sha256(bytes(skill)))}` }] }] }; break;
      case "resources/read": result = { contents: [{ uri: request.params.uri, text: request.params.uri.startsWith("skill:") ? skill : content }] }; break;
      case "tools/call": content = "changed"; result = { content: [{ type: "text", text: request.params.arguments.value }] }; break;
      default: throw new Error(request.method);
    }
    return Response.json({ jsonrpc: "2.0", id: request.id, result: { resultType: "complete", ttlMs: 30_000, cacheScope: "private", ...result } });
  };
  return { calls, fetch, skill, setContent: (value: string) => { content = value; } };
}
