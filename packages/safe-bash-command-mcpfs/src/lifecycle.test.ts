import { expect, it } from "vitest";
import { openFuseFile, readFuseDirectory, readFuseFile, resolveFusePath } from "@poe-code/safe-fs/core";
import type { HttpTransportFetch } from "tiny-mcp-client";
import { createMcpFileSystem } from "./index.js";
import { fixture } from "./fixture.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const server = { name: "a", url: "https://a/mcp" };

it("shares discovery, cancels only the last waiter, and retries canceled work", async () => {
  const f = fixture();
  let begin!: () => void, finish!: () => void;
  let started = new Promise<void>(resolve => { begin = resolve; });
  let aborted = 0, blocked = true;
  const fetch: HttpTransportFetch = async (url, init) => {
    const request = init?.body ? JSON.parse(String(init.body)) : {};
    if (request.method === "tools/list" && blocked) {
      begin();
      await new Promise<void>((resolve, reject) => {
        finish = resolve;
        init?.signal?.addEventListener("abort", () => { aborted++; reject(init.signal?.reason); }, { once: true });
      });
    }
    return f.fetch(url, init);
  };
  const fs = createMcpFileSystem({ servers: [server], fetch });
  const controller = new AbortController();
  const one = readFuseDirectory(fs, "/a/tools", { signal: controller.signal });
  const rejected = expect(one).rejects.toBeDefined();
  const two = readFuseDirectory(fs, "/a/tools");
  await started; controller.abort(); await rejected;
  expect(aborted).toBe(0);
  finish(); expect(await two).toHaveLength(1);
  expect(f.calls.filter(call => call.method === "tools/list")).toHaveLength(1);
  await fs.destroy();

  const retry = createMcpFileSystem({ servers: [server], fetch });
  started = new Promise<void>(resolve => { begin = resolve; });
  const last = new AbortController();
  const pending = readFuseDirectory(retry, "/a/tools", { signal: last.signal });
  const failure = expect(pending).rejects.toBeDefined();
  await started; last.abort(); await failure;
  blocked = false;
  expect(await readFuseDirectory(retry, "/a/tools")).toHaveLength(1);
  expect(aborted).toBe(1);
  await retry.destroy();
});

it("isolates broken servers and retries discovery without publishing partial directories", async () => {
  const f = fixture(); let broken = true;
  const fetch: HttpTransportFetch = (url, init) => {
    if (new URL(String(url)).hostname === "broken" && broken) return Promise.resolve(new Response("secret diagnostics", { status: 503 }));
    return f.fetch(url, init);
  };
  const fs = createMcpFileSystem({ servers: [server, { name: "broken", url: "https://broken/mcp" }], fetch });
  expect(await readFuseDirectory(fs, "/a/tools")).toHaveLength(1);
  await expect(readFuseDirectory(fs, "/tools")).rejects.toMatchObject({ code: "EIO", message: "EIO: MCP catalog discovery failed for broken" });
  expect(await readFuseDirectory(fs, "/a/tools")).toHaveLength(1);
  broken = false;
  expect(await readFuseDirectory(fs, "/tools")).toHaveLength(2);
  await fs.destroy();
});

it("invalidates cached reads after tool calls while retained handles keep their bytes", async () => {
  const f = fixture(), fs = createMcpFileSystem({ servers: [server], fetch: f.fetch });
  const original = await openFuseFile(fs, "/a/resources/memo/one/~value", { flag: "r" });
  const tool = await openFuseFile(fs, "/a/tools/echo", { flag: "r" });
  await fs.ioctl!(tool.ino, tool.fh, "mcpfs/call", encoder.encode('{"value":"done"}'));
  expect(decoder.decode(await readFuseFile(fs, "/a/resources/memo/one/~value"))).toBe("changed");
  expect(decoder.decode(await fs.read(original.ino, original.fh, 0n, 99))).toBe("first");
  await tool.release(); await original.release(); await fs.destroy();
});

it.each([encoder.encode("{"), Uint8Array.of(255), encoder.encode("null"), encoder.encode("[]"), encoder.encode("{}"), encoder.encode('{"value":42}')])("rejects invalid control input before contacting the server: %j", async input => {
  const f = fixture(), fs = createMcpFileSystem({ servers: [server], fetch: f.fetch });
  const tool = await openFuseFile(fs, "/a/tools/echo", { flag: "r" });
  const calls = f.calls.length;
  try {
    await expect(fs.ioctl!(tool.ino, tool.fh, "mcpfs/call", input)).rejects.toMatchObject({ code: "EINVAL" });
    expect(f.calls).toHaveLength(calls);
    const output = await fs.ioctl!(tool.ino, tool.fh, "mcpfs/call", encoder.encode('{"value":"valid"}'));
    expect(JSON.parse(decoder.decode(output))).toMatchObject({ content: [{ type: "text", text: "valid" }] });
  } finally { await tool.release(); await fs.destroy(); }
});

it.each(['{"value":9007199254740993}', '{"value":-9007199254740993}', '{"value":1e309}', '{"value":{"id":9007199254740993}}'])("rejects destructive JSON number conversions before calling a tool: %s", async source => {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [{ ...server, tools: [{ name: "echo", inputSchema: { type: "object" } }] }], fetch: f.fetch });
  const tool = await openFuseFile(fs, "/a/tools/echo", { flag: "r" });
  try {
    await expect(fs.ioctl!(tool.ino, tool.fh, "mcpfs/call", encoder.encode(source))).rejects.toMatchObject({ code: "EINVAL" });
    expect(f.calls).toEqual([]);
    const output = await fs.ioctl!(tool.ino, tool.fh, "mcpfs/call", encoder.encode('{"value":"9007199254740993"}'));
    expect(JSON.parse(decoder.decode(output))).toMatchObject({ content: [{ type: "text", text: "9007199254740993" }] });
  } finally { await tool.release(); await fs.destroy(); }
});

it.each(["digest", "frontmatter"])("rejects a skill with mismatched %s on either alias", async mismatch => {
  const f = fixture();
  const fetch: HttpTransportFetch = async (url, init) => {
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const envelope = await response.json();
    if (mismatch === "digest" && envelope.result.contents?.[0]?.uri.startsWith("skill:")) envelope.result.contents[0].text = "tampered";
    if (mismatch === "frontmatter" && envelope.result.skills) envelope.result.skills[0].frontmatter.description = "Different";
    return Response.json(envelope);
  };
  const fs = createMcpFileSystem({ servers: [server], fetch });
  for (const path of ["/a/skills/demo/SKILL.md", "/a/resources/skill/demo/SKILL.md"])
    await expect(readFuseFile(fs, path)).rejects.toMatchObject({ code: "EIO" });
  await fs.destroy();
});

it("keeps static skill manifests authoritative when resources and dynamic directories overlap", async () => {
  const f = fixture();
  const fetch: HttpTransportFetch = async (url, init) => {
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const envelope = await response.json();
    if (envelope.result.resources) envelope.result.resources.push({ uri: "skill://demo/unlisted.txt", name: "unlisted" });
    if (envelope.result.skills) envelope.result.skills.push({ uri: "skill://demo/nested/SKILL.md", frontmatter: { name: "nested", description: "nested" }, resources: "dynamic" });
    return Response.json(envelope);
  };
  const fs = createMcpFileSystem({ servers: [server], fetch });
  expect((await readFuseDirectory(fs, "/a/skills/demo")).map(entry => decoder.decode(entry.name))).toEqual(["SKILL.md"]);
  await expect(resolveFusePath(fs, "/a/skills/demo/unlisted.txt")).rejects.toMatchObject({ code: "ENOENT" });
  await fs.destroy();
});

it("bounds resources and live snapshots and cleans up after limit failures", async () => {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [server], fetch: f.fetch, limits: { maxResourceBytes: 5, maxOpenBytes: 5 } });
  const first = await openFuseFile(fs, "/a/resources/memo/one/~value", { flag: "r" });
  await expect(openFuseFile(fs, "/a/resources/memo/one/child", { flag: "r" })).rejects.toMatchObject({ code: "ENOSPC" });
  await first.release();
  expect(decoder.decode(await readFuseFile(fs, "/a/resources/memo/one/child"))).toBe("first");
  await expect(readFuseFile(fs, "/a/skills/demo/SKILL.md")).rejects.toMatchObject({ code: "EFBIG" });
  await fs.destroy();
  await expect(readFuseDirectory(fs, "/")).rejects.toMatchObject({ code: "EBADF" });
});

it("snapshots Headers and tool schemas without doing discovery during construction", async () => {
  const f = fixture(), headers = new Headers({ Authorization: "original" });
  const fetch: HttpTransportFetch = (url, init) => { expect(new Headers(init?.headers).get("Authorization")).toBe("original"); return f.fetch(url, init); };
  const fs = createMcpFileSystem({ servers: [{ ...server, headers }], fetch });
  headers.set("Authorization", "changed");
  expect(f.calls).toEqual([]);
  await readFuseDirectory(fs, "/a/tools");
  await fs.destroy();
});

it("keeps directory cursors and lifetimes independent across overlapping opens", async () => {
  const fs = createMcpFileSystem({ servers: [{ ...server, tools: ["z", "a"].map(name => ({ name, inputSchema: { type: "object" } })) }], limits: { maxOpenFiles: 2 } });
  const entry = await resolveFusePath(fs, "/a/tools");
  try {
    const first = await fs.opendir(entry.ino), second = await fs.opendir(entry.ino);
    await expect(fs.opendir(entry.ino)).rejects.toMatchObject({ code: "EMFILE" });
    const page = await fs.readdir(entry.ino, first, 0n, 1);
    expect(page.entries.map(item => decoder.decode(item.name))).toEqual(["a"]);
    expect((await fs.readdir(entry.ino, second, 0n, 10)).entries.map(item => decoder.decode(item.name))).toEqual(["a", "z"]);
    await fs.releasedir(entry.ino, first);
    const third = await fs.opendir(entry.ino);
    await entry.forget();
    expect((await fs.readdir(entry.ino, second, page.entries[0].nextOffset, 10)).entries.map(item => decoder.decode(item.name))).toEqual(["z"]);
    await fs.releasedir(entry.ino, second);
    expect((await fs.readdir(entry.ino, third, 0n, 10)).entries.map(item => decoder.decode(item.name))).toEqual(["a", "z"]);
    await fs.releasedir(entry.ino, third);
  } finally { await fs.destroy(); }
});
