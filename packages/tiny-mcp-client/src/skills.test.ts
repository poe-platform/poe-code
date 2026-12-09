import { expect, it, onTestFinished, vi } from "vitest";
import { createInMemoryTransportPair, JsonRpcMessageLayer, McpClient } from "./internal.js";

const skill = { uri: "skill://demo/SKILL.md", frontmatter: { name: "demo", description: "Demo" }, resources: "dynamic" };
async function fixture(settings: Record<string, unknown> | null = {}) {
  const pair = createInMemoryTransportPair();
  const server = new JsonRpcMessageLayer(pair.serverTransport.readable, pair.serverTransport.writable);
  const client = new McpClient({ clientInfo: { name: "test", version: "1" } });
  onTestFinished(async () => { await client.close(); server.dispose(); pair.clientTransport.dispose(); });
  server.onRequest("server/discover", () => ({ resultType: "complete", supportedVersions: ["2026-07-28"],
    capabilities: { resources: {}, ...(settings === null ? {} : { extensions: { "io.modelcontextprotocol/skills": settings } }) }, ttlMs: 0, cacheScope: "private" }));
  await client.connect(pair.clientTransport);
  return { client, server };
}
const result = (value: object) => ({ resultType: "complete", ttlMs: 0, cacheScope: "private", ...value });

it("lists, gets and enumerates skill resources through negotiated MCP", async () => {
  const { client, server } = await fixture({ directoryRead: true });
  server.onRequest("skills/list", params => { expect(params).toMatchObject({ cursor: "page", _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } }); return result({ skills: [skill], nextCursor: "next" }); });
  server.onRequest("skills/get", () => result({ skill }));
  server.onRequest("resources/directory/read", () => result({ resources: [{ uri: skill.uri, name: "SKILL.md" }] }));
  expect(await client.listSkills({ cursor: "page" })).toMatchObject({ skills: [skill], nextCursor: "next" });
  expect(await client.getSkill({ uri: skill.uri })).toMatchObject({ skill });
  expect(await client.readResourceDirectory({ uri: "skill://demo" })).toMatchObject({ resources: [{ uri: skill.uri }] });
});

it("gates directory reads and validates skill results before returning them", async () => {
  const { client, server } = await fixture();
  const handler = vi.fn(() => result({ resources: [] }));
  server.onRequest("resources/directory/read", handler);
  await expect(client.readResourceDirectory({ uri: "skill://demo" })).rejects.toThrow("directory");
  expect(handler).not.toHaveBeenCalled();
  server.onRequest("skills/list", () => result({ skills: [{ ...skill, resources: [] }] }));
  await expect(client.listSkills()).rejects.toThrow("skills/list");
  server.onRequest("skills/get", () => result({ skill }));
  await expect(client.getSkill({ uri: "skill://other/SKILL.md" })).rejects.toThrow();
});

it("requires the extension declaration", async () => {
  const { client } = await fixture(null);
  await expect(client.listSkills()).rejects.toThrow("skills");
});

it("rejects missing cache metadata and directory results outside the requested directory", async () => {
  const { client, server } = await fixture({ directoryRead: true });
  server.onRequest("skills/list", () => ({ resultType: "complete", skills: [skill] }));
  await expect(client.listSkills()).rejects.toThrow("ttlMs");
  server.onRequest("resources/directory/read", () => result({ resources: [{ uri: "skill://demo/nested/file" }] }));
  await expect(client.readResourceDirectory({ uri: "skill://demo" })).rejects.toThrow("resources/directory/read");
  server.onRequest("resources/directory/read", () => result({ resources: [{ uri: "skill://other/file" }] }));
  await expect(client.readResourceDirectory({ uri: "skill://demo" })).rejects.toThrow("resources/directory/read");
});

it("rejects traversal and malformed requests before sending them", async () => {
  const { client, server } = await fixture({ directoryRead: true });
  const handler = vi.fn(() => result({ skill }));
  server.onRequest("skills/get", handler);
  for (const uri of ["skill://SKILL.md", "skill://demo/%2e%2e/SKILL.md", "skill://demo/SKILL.md?version=2", "relative/SKILL.md"]) {
    await expect(client.getSkill({ uri })).rejects.toThrow("params");
  }
  expect(handler).not.toHaveBeenCalled();
});
