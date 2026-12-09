import { describe, expect, it } from "vitest";
import { createProtocolServer as createServer, ToolError } from "./core.js";
import { validateServerResult, validateCacheMetadata, validateSkillsRequest, validateSkillsResult } from "./protocol.js";

const metadata = { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } };
const skill = { uri: "skill://demo/SKILL.md", frontmatter: { name: "demo", description: "Demo", "allowed-tools": "all" },
  resources: [{ uri: "skill://demo/SKILL.md", digest: `sha256:${"a".repeat(64)}`, size: 4 }] };

describe("Skills extension", () => {
  it("advertises registered handlers and serves paginated metadata without reading files", async () => {
    const server = createServer({ name: "skills", version: "1" }).skills({
      list: (params) => ({ skills: params.cursor ? [] : [skill], ...(params.cursor ? {} : { nextCursor: "next" }) }),
      get: () => ({ skill }),
      readDirectory: () => ({ resources: [{ uri: skill.uri, name: "SKILL.md" }] })
    });
    expect(await server.handleMessage("server/discover", metadata)).toMatchObject({ result: { capabilities: {
      resources: {}, extensions: { "io.modelcontextprotocol/skills": { directoryRead: true } }
    } } });
    expect(await server.handleMessage("skills/list", metadata)).toMatchObject({ result: { skills: [skill], nextCursor: "next", ttlMs: 0, cacheScope: "private" } });
    expect(await server.handleMessage("skills/list", { ...metadata, cursor: "next" })).toMatchObject({ result: { skills: [] } });
    expect(await server.handleMessage("skills/get", { ...metadata, uri: skill.uri })).toMatchObject({ result: { skill } });
    expect(await server.handleMessage("resources/directory/read", { ...metadata, uri: "skill://demo" })).toMatchObject({ result: { resources: [{ uri: skill.uri }], ttlMs: 0 } });
    expect(await server.handleMessage("skills/get", metadata)).toMatchObject({ error: { code: -32602 } });
  });

  it("does not advertise or dispatch unregistered extension methods", async () => {
    const server = createServer({ name: "empty", version: "1" });
    expect(await server.handleMessage("server/discover", metadata)).not.toHaveProperty("result.capabilities.extensions");
    expect(await server.handleMessage("skills/list", metadata)).toMatchObject({ error: { code: -32601 } });
    server.skills({ list: () => ({ skills: [] }), get: () => ({ skill }) });
    expect(await server.handleMessage("resources/directory/read", { ...metadata, uri: "skill://demo" })).toMatchObject({ error: { code: -32601 } });
  });

  it("rejects malformed manifests, cache metadata, and unrelated directory entries", async () => {
    const server = createServer({ name: "bad", version: "1" }).skills({
      list: () => ({ skills: [{ ...skill, resources: [] }] }), get: () => ({ skill }),
      readDirectory: () => ({ resources: [{ uri: "skill://elsewhere/file", name: "file" }] })
    });
    expect(await server.handleMessage("skills/list", metadata)).toMatchObject({ error: { code: -32603 } });
    expect(await server.handleMessage("resources/directory/read", { ...metadata, uri: "skill://demo" })).toMatchObject({ error: { code: -32603 } });
    expect(validateCacheMetadata("skills/list", {})).toBeDefined();
    for (const resources of [[], [{ ...skill.resources[0], size: -1 }], [{ ...skill.resources[0], digest: "sha256:BAD" }],
      [skill.resources[0], skill.resources[0]], [skill.resources[0], { ...skill.resources[0], uri: "skill://demo/../escape" }]]) {
      expect(validateServerResult("skills/list", { skills: [{ ...skill, resources }] })).toBe(false);
    }
  });

  it("preserves native URI schemes and decoded directory names without admitting traversal", () => {
    for (const uri of ["skill://%64emo/SKILL.md", "file:///skills/demo/SKILL.md", "file:/skills/demo/SKILL.md", "urn:demo/SKILL.md", "github://owner/repo/demo/SKILL.md"]) {
      expect(validateSkillsResult("skills/get", { skill: { ...skill, uri, resources: "dynamic" } }, uri), uri).toBe(true);
    }
    for (const uri of ["skill://SKILL.md", "skill://demo/%2e%2e/SKILL.md", "skill://demo/%2f/SKILL.md", "skill://demo/%00/SKILL.md"]) {
      expect(validateSkillsResult("skills/get", { skill: { ...skill, uri, frontmatter: { name: "", description: "Demo" }, resources: "dynamic" } }), uri).toBe(false);
    }
    expect(validateSkillsRequest("unrelated", { uri: "skill://demo" })).toBe(false);
    expect(validateSkillsResult("unrelated", { resources: [] })).toBe(false);
  });

  it("validates directory entries as MCP resources", () => {
    for (const child of [{ uri: skill.uri }, { uri: skill.uri, name: "demo", annotations: { priority: 2 } },
      { uri: skill.uri, name: "demo", icons: [{ src: 123 }] }]) {
      expect(validateSkillsResult("resources/directory/read", { resources: [child] }, "skill://demo")).toBe(false);
    }
  });

  it("preserves explicit protocol errors from skill handlers", async () => {
    const server = createServer({ name: "missing", version: "1" }).skills({ list: () => ({ skills: [] }),
      get: ({ uri }) => { throw new ToolError(-32602, "Unknown skill", { uri }); } });
    expect(await server.handleMessage("skills/get", { ...metadata, uri: skill.uri })).toMatchObject({
      error: { code: -32602, message: "Unknown skill", data: { uri: skill.uri } }
    });
  });
});
