import { expect, it } from "vitest";
import { openFuseFile, readFuseDirectory, readFuseFile, resolveFusePath } from "@poe-code/safe-fs/core";
import type { HttpTransportFetch } from "tiny-mcp-client";
import { createMcpFileSystem } from "./filesystem.js";
import { fixture } from "./fixture.js";

const server = { name: "a", url: "https://a/mcp" };
const decode = (bytes: Uint8Array | undefined) => bytes && new TextDecoder().decode(bytes);

it("searches each requested namespace once even when control input repeats it", async () => {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [{ ...server, tools: [{ name: "echo", inputSchema: { type: "object" } }] }],
    fetch: f.fetch, limits: { maxOutputBytes: 11 } });
  const search = await openFuseFile(fs, "/search", { flag: "r" });
  try {
    const input = new TextEncoder().encode(JSON.stringify({ query: "echo", kinds: Array(1000).fill("tools") }));
    expect(decode(await fs.ioctl!(search.ino, search.fh, "mcpfs/search", input))).toBe("tools/echo\n");
    expect(f.calls).toEqual([]);
  } finally { await search.release(); await fs.destroy(); }
});

it("stops search when its output limit is exceeded before discovering another namespace", async () => {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [{ ...server, tools: ["echo", "second"].map(name => ({ name, inputSchema: { type: "object" } })) }],
    fetch: f.fetch, limits: { maxOutputBytes: 11 } });
  const search = await openFuseFile(fs, "/search", { flag: "r" });
  const input = (query: string, kinds: string[]) => new TextEncoder().encode(JSON.stringify({ query, kinds }));
  try {
    await expect(fs.ioctl!(search.ino, search.fh, "mcpfs/search", input("", ["tools", "resources"]))).rejects.toMatchObject({ code: "EFBIG" });
    expect(f.calls).toEqual([]);
    expect(decode(await fs.ioctl!(search.ino, search.fh, "mcpfs/search", input("echo", ["tools"])))).toBe("tools/echo\n");
  } finally { await search.release(); await fs.destroy(); }
});

it("does not charge local supplied tool discovery against remote concurrency", async () => {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [{ ...server, tools: [{ name: "offline", inputSchema: { type: "object" } }] }], fetch: f.fetch,
    limits: { maxConcurrentRequests: 0 } });
  expect((await readFuseDirectory(fs, "/a/tools")).map(entry => decode(entry.name))).toEqual(["offline"]);
  expect(f.calls).toEqual([]);
  await fs.destroy();
});

it("rejects excess remote reads, then admits new work once the active connection closes", async () => {
  const f = fixture();
  let started!: () => void, finish!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  let block = true;
  const fetch: HttpTransportFetch = async (url, init) => {
    const request = init?.body && JSON.parse(String(init.body));
    if (request?.method === "resources/read" && block) {
      started(); await new Promise<void>(resolve => { finish = resolve; });
    }
    return f.fetch(url, init);
  };
  const fs = createMcpFileSystem({ servers: [server], fetch, limits: { maxConcurrentRequests: 1 } });
  await readFuseDirectory(fs, "/a/resources");
  const first = openFuseFile(fs, "/a/resources/memo/one/~value", { flag: "r" });
  await reading;
  await expect(readFuseFile(fs, "/a/resources/memo/one/child")).rejects.toMatchObject({ code: "EAGAIN" });
  block = false; finish();
  const held = await first; await held.release();
  expect(decode(await readFuseFile(fs, "/a/resources/memo/one/child"))).toBe("first");
  await fs.destroy();
});

it("only returns declared extended attributes, including prototype-like attribute names", async () => {
  const f = fixture(), fs = createMcpFileSystem({ servers: [server], fetch: f.fetch });
  const entry = await resolveFusePath(fs, "/a/tools/echo");
  for (const name of ["constructor", "__proto__", "toString", "unknown"])
    expect(await fs.getxattr!(entry.ino, name)).toBeUndefined();
  await entry.forget(); await fs.destroy();
});

it("keeps skill identity metadata when a dynamic directory lists SKILL.md again", async () => {
  const f = fixture();
  const fetch: HttpTransportFetch = async (url, init) => {
    const request = init?.body && JSON.parse(String(init.body));
    if (request?.method === "resources/directory/read") return Response.json({ jsonrpc: "2.0", id: request.id,
      result: { resultType: "complete", ttlMs: 100, cacheScope: "private", resources: [{ uri: "skill://demo/SKILL.md", name: "SKILL.md" }] } });
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const payload = await response.json();
    if (payload.result.capabilities) payload.result.capabilities.extensions["io.modelcontextprotocol/skills"].directoryRead = true;
    if (payload.result.skills) payload.result.skills[0].resources = "dynamic";
    return Response.json(payload);
  };
  const fs = createMcpFileSystem({ servers: [server], fetch });
  const entry = await resolveFusePath(fs, "/a/skills/demo/SKILL.md");
  expect(decode(await fs.getxattr!(entry.ino, "user.mcp.name"))).toBe("demo");
  expect(decode(await fs.getxattr!(entry.ino, "user.mcp.description"))).toBe("Demo");
  await entry.forget(); await fs.destroy();
});

it("does not publish MIME metadata from skill bytes that fail verification", async () => {
  const f = fixture();
  const fetch: HttpTransportFetch = async (url, init) => {
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const payload = await response.json();
    if (payload.result.resources) payload.result.resources.push({ uri: "skill://demo/SKILL.md", name: "demo", mimeType: "text/markdown" });
    if (payload.result.contents) { payload.result.contents[0].text = "tampered"; payload.result.contents[0].mimeType = "image/png"; }
    return Response.json(payload);
  };
  const fs = createMcpFileSystem({ servers: [server], fetch });
  await expect(readFuseFile(fs, "/a/skills/demo/SKILL.md")).rejects.toMatchObject({ code: "EIO" });
  const entry = await resolveFusePath(fs, "/a/skills/demo/SKILL.md");
  expect(decode(await fs.getxattr!(entry.ino, "user.mcp.mime_type"))).toBe("text/markdown");
  await entry.forget(); await fs.destroy();
});

it("reports invalid or cyclic YAML frontmatter as a verification failure", async () => {
  const f = fixture();
  const fetch: HttpTransportFetch = async (url, init) => {
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const payload = await response.json();
    if (payload.result.skills) payload.result.skills[0].resources = "dynamic";
    if (payload.result.contents) payload.result.contents[0].text = "---\nname: demo\ndescription: Demo\nmetadata: &cycle\n  self: *cycle\n---\n";
    return Response.json(payload);
  };
  const fs = createMcpFileSystem({ servers: [server], fetch });
  await expect(readFuseFile(fs, "/a/skills/demo/SKILL.md")).rejects.toMatchObject({ code: "EIO" });
  await fs.destroy();
});

it("accepts resources-only servers without an optional resource-template method", async () => {
  const f = fixture();
  const fetch: HttpTransportFetch = (url, init) => {
    const request = init?.body && JSON.parse(String(init.body));
    if (request?.method === "resources/templates/list") return Promise.resolve(Response.json({ jsonrpc: "2.0", id: request.id,
      error: { code: -32601, message: "Method not found" } }));
    return f.fetch(url, init);
  };
  const fs = createMcpFileSystem({ servers: [server], fetch });
  expect(decode(await readFuseFile(fs, "/a/resources/memo/one/~value"))).toBe("first");
  await fs.destroy();
});

it("charges stored directory paths against the catalog budget and rolls back failed trees", async () => {
  const f = fixture();
  const fetch: HttpTransportFetch = async (url, init) => {
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const payload = await response.json();
    if (payload.result.resources) payload.result.resources = [{ uri: "memo://deep/" + "x/".repeat(50) + "leaf", name: "deep" }];
    if (payload.result.skills) payload.result.skills = [];
    return Response.json(payload);
  };
  const fs = createMcpFileSystem({ servers: [server], fetch, limits: { maxCatalogBytes: 3000 } });
  await expect(readFuseDirectory(fs, "/a/resources")).rejects.toMatchObject({ code: "ENOSPC" });
  expect(await readFuseDirectory(fs, "/a/tools")).toHaveLength(1);
  await fs.destroy();
});

it("charges merged directory paths independently without damaging the named view", async () => {
  const f = fixture();
  const fetch: HttpTransportFetch = async (url, init) => {
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const payload = await response.json();
    if (payload.result.resources) payload.result.resources = [{ uri: "memo://deep/" + "x/".repeat(30) + "leaf", name: "deep" }];
    if (payload.result.skills) payload.result.skills = [];
    return Response.json(payload);
  };
  const fs = createMcpFileSystem({ servers: [server], fetch, limits: { maxCatalogBytes: 3000 } });
  expect(await readFuseDirectory(fs, "/a/resources")).toHaveLength(1);
  await expect(readFuseDirectory(fs, "/resources/a")).rejects.toMatchObject({ code: "ENOSPC" });
  await expect(readFuseDirectory(fs, "/resources/a")).rejects.toMatchObject({ code: "ENOSPC" });
  expect(await readFuseDirectory(fs, "/a/resources")).toHaveLength(1);
  await fs.destroy();
});

it("charges queued directory names before accepting another remote page", async () => {
  const f = fixture(), cursors: unknown[] = [];
  const fetch: HttpTransportFetch = async (url, init) => {
    const request = init?.body && JSON.parse(String(init.body));
    if (request?.method === "resources/directory/read") {
      cursors.push(request.params.cursor);
      return Response.json({ jsonrpc: "2.0", id: request.id, result: {
        resultType: "complete", ttlMs: 100, cacheScope: "private",
        resources: request.params.cursor ? [] : [{ uri: `skill://demo/${"x".repeat(4096)}`, name: "directory", mimeType: "inode/directory" }],
        ...(request.params.cursor ? {} : { nextCursor: "next" })
      } });
    }
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const payload = await response.json();
    if (payload.result.capabilities) payload.result.capabilities.extensions["io.modelcontextprotocol/skills"].directoryRead = true;
    if (payload.result.skills) payload.result.skills[0].resources = "dynamic";
    return Response.json(payload);
  };
  const fs = createMcpFileSystem({ servers: [server], fetch, limits: { maxCatalogBytes: 2048 } });
  try {
    await expect(readFuseDirectory(fs, "/a/skills")).rejects.toMatchObject({ code: "ENOSPC" });
    expect(cursors).toEqual([undefined]);
    expect(await readFuseDirectory(fs, "/a/tools")).toHaveLength(1);
  } finally { await fs.destroy(); }
});
