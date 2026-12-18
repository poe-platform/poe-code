import { afterEach, expect, it, vi } from "vitest";
import { readFuseDirectory } from "@poe-code/safe-fs/core";
import { createMcpFileSystem } from "./index.js";
import { encoder } from "./paths.js";

afterEach(() => vi.restoreAllMocks());

it("rejects supplied instructions without publishing metadata or leaking reservations across retries", async () => {
  const instructions = "i".repeat(1100);
  const fetch = vi.fn(() => { throw new Error("Unexpected network access"); });
  const fs = createMcpFileSystem({
    servers: [
      { name: "a", url: "https://mock.invalid/mcp", tools: [], instructions },
      { name: "b", url: "https://mock.invalid/mcp", tools: [{ name: "echo", inputSchema: { type: "object" } }], instructions },
      { name: "c", url: "https://mock.invalid/mcp", tools: [], instructions: "i".repeat(400) }
    ], fetch, limits: { maxCatalogBytes: 1024 }
  });
  const encode = vi.spyOn(encoder, "encode");
  const stringify = vi.spyOn(JSON, "stringify");
  try {
    for (const name of ["a", "b"]) {
      const entry = await fs.lookup(fs.root, encoder.encode(name));
      expect(new TextDecoder().decode(await fs.getxattr!(entry.ino, "user.mcp.discovery"))).toBe("{}");
      for (let attempt = 0; attempt < 3; attempt++) {
        await expect(readFuseDirectory(fs, `/${name}/tools`)).rejects.toMatchObject({ code: "ENOSPC" });
        expect(new TextDecoder().decode(await fs.getxattr!(entry.ino, "user.mcp.discovery"))).toBe("{}");
      }
      await fs.forget(entry.ino, 1);
    }
    expect(encode.mock.calls.some(([value]) => value?.includes(instructions))).toBe(false);
    expect(stringify.mock.calls.some(([value]) => value && typeof value === "object" && value.instructions === instructions)).toBe(false);
    expect(await readFuseDirectory(fs, "/c/tools")).toEqual([]);
    const entry = await fs.lookup(fs.root, encoder.encode("c"));
    expect(JSON.parse(new TextDecoder().decode(await fs.getxattr!(entry.ino, "user.mcp.discovery"))).instructions).toBe("i".repeat(400));
    await fs.forget(entry.ino, 1);
    expect(fetch).not.toHaveBeenCalled();
  } finally { await fs.destroy(); }
});

it.each(["supplied", "remote"])("charges %s instructions against the aggregate catalog budget", async source => {
  const instructions = "i".repeat(400);
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body));
    if (request.method !== "server/discover") throw new Error(`Unexpected method: ${request.method}`);
    return Response.json({ jsonrpc: "2.0", id: request.id, result: {
      resultType: "complete", ttlMs: 0, cacheScope: "private", supportedVersions: ["2026-07-28"], capabilities: {}, instructions
    } });
  });
  const fs = createMcpFileSystem({
    servers: ["a", "b"].map(name => ({ name, url: `https://${name}.invalid/mcp`,
      ...(source === "supplied" ? { tools: [], instructions } : {}) })),
    fetch, limits: { maxCatalogBytes: 1024 }
  });
  try {
    expect(await readFuseDirectory(fs, "/a/tools")).toEqual([]);
    await expect(readFuseDirectory(fs, "/b/tools")).rejects.toMatchObject({ code: "ENOSPC" });
    await expect(readFuseDirectory(fs, "/b/tools")).rejects.toMatchObject({ code: "ENOSPC" });
    expect(await readFuseDirectory(fs, "/a/tools")).toEqual([]);
    const entry = await fs.lookup(fs.root, encoder.encode("a"));
    expect(JSON.parse(new TextDecoder().decode(await fs.getxattr!(entry.ino, "user.mcp.discovery"))).instructions).toBe(instructions);
    await fs.forget(entry.ino, 1);
    if (source === "supplied") expect(fetch).not.toHaveBeenCalled();
  } finally { await fs.destroy(); }
});

it.each([undefined, Infinity])("preserves the catalog limit %s for supplied instructions", async maxCatalogBytes => {
  const instructions = "i".repeat(1100);
  const fetch = vi.fn(() => { throw new Error("Unexpected network access"); });
  const fs = createMcpFileSystem({
    servers: [{ name: "a", url: "https://mock.invalid/mcp", tools: [], instructions }],
    fetch, limits: { maxCatalogBytes }
  });
  try {
    expect(await readFuseDirectory(fs, "/a/tools")).toEqual([]);
    const entry = await fs.lookup(fs.root, encoder.encode("a"));
    expect(JSON.parse(new TextDecoder().decode(await fs.getxattr!(entry.ino, "user.mcp.discovery"))).instructions).toBe(instructions);
    await fs.forget(entry.ino, 1);
    expect(fetch).not.toHaveBeenCalled();
  } finally { await fs.destroy(); }
});
