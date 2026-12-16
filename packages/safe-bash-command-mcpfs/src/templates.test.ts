import { expect, it } from "vitest";
import { readFuseDirectory, readFuseFile, resolveFusePath, statFusePath } from "@poe-code/safe-fs/core";
import type { HttpTransportFetch, ResourceTemplate } from "tiny-mcp-client";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMcpfsCommand } from "./command.js";
import { createMcpFileSystem } from "./filesystem.js";
import { fixture } from "./fixture.js";

const text = (value: Uint8Array) => new TextDecoder().decode(value);
const server = { name: "a", url: "https://a/mcp" };
function advertised(templates: ResourceTemplate[], empty = false) {
  const f = fixture();
  const fetch: HttpTransportFetch = async (url, init) => {
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const envelope = await response.json();
    if (envelope.result.resourceTemplates) envelope.result.resourceTemplates = templates;
    if (empty && envelope.result.resources) envelope.result.resources = [];
    if (empty && envelope.result.skills) envelope.result.skills = [];
    return Response.json(envelope);
  };
  return { ...f, fetch };
}

it("reads an unlisted template resource through both aliases and preserves listed resources", async () => {
  const f = advertised([{ name: "Memo", uriTemplate: "memo://{id}", mimeType: "text/plain" }]);
  const fs = createMcpFileSystem({ servers: [server], fetch: f.fetch });
  try {
    await readFuseDirectory(fs, "/resources/a/memo");
    expect(text(await readFuseFile(fs, "/a/resources/memo/two"))).toBe("first");
    expect(text(await readFuseFile(fs, "/resources/a/memo/two"))).toBe("first");
    const named = await statFusePath(fs, "/a/resources/memo/two");
    expect(await statFusePath(fs, "/resources/a/memo/two")).toMatchObject({ ino: named.ino, nlink: 2n });
    expect((await readFuseDirectory(fs, "/resources/a/memo")).map(entry => text(entry.name))).toEqual(["one", "two"]);
    expect(f.calls.filter(call => call.method === "resources/read").map(call => call.params.uri)).toEqual(["memo://two"]);
    expect(text(await readFuseFile(fs, "/a/resources/memo/one/~value"))).toBe("first");
    const entry = await resolveFusePath(fs, "/a/resources/memo/two");
    expect(text((await fs.getxattr!(entry.ino, "user.mcp.mime_type"))!)).toBe("text/plain");
    await entry.forget();
  } finally { await fs.destroy(); }
});

it("materializes nested template paths without fetching content during lookup", async () => {
  const f = advertised([{ name: "Body", uriTemplate: "memo://{id}/body/{part}" }], true);
  const fs = createMcpFileSystem({ servers: [server], fetch: f.fetch });
  try {
    expect((await readFuseDirectory(fs, "/a/resources")).map(entry => text(entry.name))).toEqual(["memo"]);
    expect((await statFusePath(fs, "/resources/a/memo/two/body/a%252Fb")).type).toBe("file");
    expect(f.calls.some(call => call.method === "resources/read")).toBe(false);
    expect(text(await readFuseFile(fs, "/a/resources/memo/two/body/a%252Fb"))).toBe("first");
    expect(f.calls.filter(call => call.method === "resources/read").map(call => call.params.uri)).toEqual(["memo://two/body/a%2Fb"]);
    const directory = await resolveFusePath(fs, "/resources/a/memo/two/body");
    expect(text((await fs.getpath!(directory.ino)).bytes())).toBe("/resources/a/memo/two/body");
    await directory.forget();
  } finally { await fs.destroy(); }
});

it("preserves prefix resources as ~value when templates supply their children", async () => {
  const f = advertised([{ name: "Child", uriTemplate: "memo://one/child/{id}" }]);
  const fs = createMcpFileSystem({ servers: [server], fetch: f.fetch });
  try {
    expect(text(await readFuseFile(fs, "/a/resources/memo/one/child/~value"))).toBe("first");
    expect(text(await readFuseFile(fs, "/resources/a/memo/one/child/two"))).toBe("first");
  } finally { await fs.destroy(); }
});

it("does not use templates to bypass skill manifests or admit unmatched and noncanonical paths", async () => {
  const f = advertised([{ name: "Memo", uriTemplate: "memo://{id}" }, { name: "Skill", uriTemplate: "skill://demo/{file}" }]);
  const fs = createMcpFileSystem({ servers: [server], fetch: f.fetch });
  try {
    for (const path of ["/a/resources/other/two", "/a/resources/memo/a%2Fb", "/a/resources/memo/%74wo", "/a/resources/memo/~sha256-unknown", "/a/skills/demo/secret"])
      await expect(readFuseFile(fs, path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(f.calls.some(call => call.method === "resources/read")).toBe(false);
    expect(text(await readFuseFile(fs, "/a/skills/demo/SKILL.md"))).toBe(f.skill);
  } finally { await fs.destroy(); }
});

it("charges generated nodes and keeps directory snapshots stable", async () => {
  const f = advertised([{ name: "Memo", uriTemplate: "memo://{id}" }], true);
  const fs = createMcpFileSystem({ servers: [server], fetch: f.fetch, limits: { maxNodes: 16 } });
  try {
    const directory = await resolveFusePath(fs, "/a/resources/memo");
    const dh = await fs.opendir(directory.ino);
    expect(text(await readFuseFile(fs, "/a/resources/memo/two"))).toBe("first");
    expect((await fs.readdir(directory.ino, dh, 0n, 10)).entries).toEqual([]);
    await fs.releasedir(directory.ino, dh);
    await directory.forget();
    expect((await readFuseDirectory(fs, "/a/resources/memo")).map(entry => text(entry.name))).toEqual(["two"]);
    for (let attempt = 0; attempt < 2; attempt++)
      await expect(readFuseFile(fs, "/a/resources/memo/three")).rejects.toMatchObject({ code: "ENOSPC" });
    expect(text(await readFuseFile(fs, "/a/resources/memo/two"))).toBe("first");
  } finally { await fs.destroy(); }
});

it("applies resource byte limits and read-only permissions to template files", async () => {
  const f = advertised([{ name: "Memo", uriTemplate: "memo://{id}" }]);
  const fs = createMcpFileSystem({ servers: [server], fetch: f.fetch, limits: { maxResourceBytes: 4 } });
  try {
    await expect(readFuseFile(fs, "/a/resources/memo/two")).rejects.toMatchObject({ code: "EFBIG" });
    const entry = await resolveFusePath(fs, "/a/resources/memo/two");
    await expect(fs.open(entry.ino, { access: "write" })).rejects.toMatchObject({ code: "EROFS" });
    await entry.forget();
  } finally { await fs.destroy(); }
});


it("retains template values at directories created by listed descendants", async () => {
  const f = advertised([{ name: "Memo", uriTemplate: "memo://{id}" }]);
  const fetch: HttpTransportFetch = async (url, init) => {
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const envelope = await response.json();
    if (envelope.result.resources) envelope.result.resources = [{ name: "child", uri: "memo://one/child" }];
    return Response.json(envelope);
  };
  const fs = createMcpFileSystem({ servers: [server], fetch });
  try {
    expect(text(await readFuseFile(fs, "/resources/a/memo/one/~value"))).toBe("first");
    expect(text(await readFuseFile(fs, "/a/resources/memo/one/child"))).toBe("first");
  } finally { await fs.destroy(); }
});

it("rolls back template files that exceed catalog bytes", async () => {
  const f = advertised([{ name: "Memo", uriTemplate: "memo://{id}" }], true);
  const fs = createMcpFileSystem({ servers: [server], fetch: f.fetch, limits: { maxCatalogBytes: 1100 } });
  try {
    await readFuseDirectory(fs, "/a/resources/memo");
    for (let attempt = 0; attempt < 2; attempt++)
      await expect(readFuseFile(fs, `/a/resources/memo/${"x".repeat(240)}`)).rejects.toMatchObject({ code: "ENOSPC" });
    expect(text(await readFuseFile(fs, "/a/resources/memo/two"))).toBe("first");
  } finally { await fs.destroy(); }
});

it("keeps unsupported expressions as metadata and allows explicit URI configuration", async () => {
  const templates = ["memo://{+path}", "memo://{id:3}", "memo://prefix-{id}", "memo://{id}{?query}"].map(uriTemplate => ({ name: "Memo", uriTemplate }));
  const f = advertised(templates, true);
  const fs = createMcpFileSystem({ servers: [{ ...server, resources: ["memo://configured"] }], fetch: f.fetch });
  try {
    await expect(readFuseFile(fs, "/a/resources/memo/two")).rejects.toMatchObject({ code: "ENOENT" });
    expect(text(await readFuseFile(fs, "/a/resources/memo/configured"))).toBe("first");
    const entry = await resolveFusePath(fs, "/a");
    expect(JSON.parse(text((await fs.getxattr!(entry.ino, "user.mcp.discovery"))!)).resourceTemplates).toEqual(templates);
    await entry.forget();
  } finally { await fs.destroy(); }
});

it("requires repeated variables to have the same value and keeps servers separate", async () => {
  const f = advertised([{ name: "Pair", uriTemplate: "memo://{id}/{id}" }], true);
  const fs = createMcpFileSystem({ servers: [server, { name: "b", url: "https://b/mcp" }], fetch: f.fetch });
  try {
    await expect(readFuseFile(fs, "/resources/a/memo/two/three")).rejects.toMatchObject({ code: "ENOENT" });
    expect(text(await readFuseFile(fs, "/resources/a/memo/two/two"))).toBe("first");
    expect(f.calls.every(call => call.host === "a")).toBe(true);
  } finally { await fs.destroy(); }
});


it("inspects an unlisted resource from the command without reading or invoking it", async () => {
  const f = advertised([{ name: "Memo", uriTemplate: "memo://{id}" }]);
  const fs = createMcpFileSystem({ servers: [server], fetch: f.fetch });
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const args = createCommandArguments(["inspect", "/a/resources/memo/two"]);
  try {
    const result = await createMcpfsCommand().execute({
      command: "mcpfs", args: args.args, argumentValues: args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write(bytes) { stderr.push(bytes); } }
    });
    expect(result.exitCode).toBe(0);
    expect(stderr).toEqual([]);
    expect(JSON.parse(Buffer.concat(stdout).toString())).toMatchObject({ "user.mcp.uri": "memo://two", "user.mcp.server": "a" });
    expect(f.calls.some(call => ["resources/read", "tools/call"].includes(call.method))).toBe(false);
  } finally { await fs.destroy(); }
});
