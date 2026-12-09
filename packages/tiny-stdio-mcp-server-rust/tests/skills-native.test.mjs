import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "../dist/index.js";
import { createServer as referenceCreateServer } from "tiny-stdio-mcp-server";

const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
const skill = { uri: "skill://demo/SKILL.md", frontmatter: { name: "demo", description: "Demo" }, resources: "dynamic" };
test("Skills methods, metadata and admission match the TypeScript server", async () => {
  const servers = [createServer, referenceCreateServer].map(create => create({ name: "test", version: "1" }).skills({
    list: params => ({ skills: params.cursor ? [] : [skill], nextCursor: "page" }),
    get: () => ({ skill }),
    readDirectory: () => ({ resources: [{ uri: skill.uri, name: "SKILL.md" }] })
  }));
  for (const [method, params] of [["server/discover", {}], ["skills/list", {}], ["skills/list", { cursor: "page" }],
    ["skills/list", { cursor: 42 }], ["skills/get", {}], ["skills/get", { uri: skill.uri }],
    ["skills/get", { uri: "skill://other/SKILL.md" }], ["resources/directory/read", { uri: "skill://demo" }],
    ["resources/directory/read", { uri: "skill://other" }]]) {
    assert.deepEqual(await servers[0].handleMessage(method, { ...params, _meta }), await servers[1].handleMessage(method, { ...params, _meta }), method);
  }
  for (const server of servers) {
    server.skills({ list: () => ({ skills: [{ ...skill, resources: [] }] }), get: () => ({ skill }) });
    assert.equal((await server.handleMessage("skills/list", { _meta })).error.code, -32603);
    assert.equal((await server.handleMessage("resources/directory/read", { _meta, uri: "skill://demo" })).error.code, -32601);
  }
});

test("Skills URI validation supports native schemes and escaped names equally", async () => {
  for (const uri of ["skill://%64emo/SKILL.md", "file:///skills/demo/SKILL.md", "file:/skills/demo/SKILL.md", "urn:demo/SKILL.md", "github://owner/repo/demo/SKILL.md"]) {
    const descriptor = { ...skill, uri };
    for (const create of [createServer, referenceCreateServer]) {
      const server = create({ name: "test", version: "1" }).skills({ list: () => ({ skills: [descriptor] }), get: () => ({ skill: descriptor }) });
      const response = await server.handleMessage("skills/get", { uri, _meta });
      assert.deepEqual(response.result?.skill, descriptor, uri);
    }
  }
});

test("Skills frontmatter keeps JSON string values verbatim", async () => {
  const descriptor = { ...skill, frontmatter: { name: "demo", description: "\ud800", metadata: { example: "\udfff" } } };
  for (const create of [createServer, referenceCreateServer]) {
    const server = create({ name: "test", version: "1" }).skills({ list: () => ({ skills: [descriptor] }), get: () => ({ skill: descriptor }) });
    assert.deepEqual((await server.handleMessage("skills/get", { uri: skill.uri, _meta })).result?.skill, descriptor);
  }
});

test("Skill handlers cannot change the request URI used for response validation", async () => {
  for (const create of [createServer, referenceCreateServer]) {
    const server = create({ name: "test", version: "1" }).skills({ list: () => ({ skills: [] }),
      get: params => { params.uri = skill.uri; return { skill }; }
    });
    const response = await server.handleMessage("skills/get", { uri: "skill://other/SKILL.md", _meta });
    assert.equal(response.error?.code, -32603);
  }
});

test("Skills rejects invalid manifests and cache metadata in both servers", async () => {
  const file = { uri: skill.uri, size: 5, digest: `sha256:${"a".repeat(64)}` };
  for (const resources of [[], [file, file], [{ ...file, size: -1 }], [{ ...file, digest: "sha256:bad" }], [file, { ...file, uri: "skill://demo/%2e%2e/escape" }]]) {
    for (const create of [createServer, referenceCreateServer]) {
      const invalid = { ...skill, resources };
      const server = create({ name: "test", version: "1" }).skills({ list: () => ({ skills: [invalid] }), get: () => ({ skill: invalid }) });
      assert.equal((await server.handleMessage("skills/list", { _meta })).error.code, -32603);
    }
  }
  for (const cache of [{ ttlMs: -1 }, { cacheScope: "unknown" }]) {
    for (const create of [createServer, referenceCreateServer]) {
      const server = create({ name: "test", version: "1" }).skills({ list: () => ({ skills: [skill], ...cache }), get: () => ({ skill }) });
      assert.equal((await server.handleMessage("skills/list", { _meta })).error.code, -32603);
    }
  }
  for (const resource of [{ uri: skill.uri }, { uri: skill.uri, name: "demo", annotations: { priority: 2 } },
    { uri: skill.uri, name: "demo", icons: [{ src: 123 }] }]) {
    for (const create of [createServer, referenceCreateServer]) {
      const server = create({ name: "test", version: "1" }).skills({
        list: () => ({ skills: [skill] }), get: () => ({ skill }), readDirectory: () => ({ resources: [resource] })
      });
      assert.equal((await server.handleMessage("resources/directory/read", { _meta, uri: "skill://demo" })).error.code, -32603);
    }
  }
});
