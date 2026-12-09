import { expect, it } from "vitest";
import { readFuseFile, readFuseDirectory, openFuseFile } from "@poe-code/safe-fs";
import { createMcpFileSystem } from "./index.js";

import { fixture } from "./fixture.js";
const text = (value: Uint8Array) => new TextDecoder().decode(value);

it("constructs and lists configured servers offline, discovering only the accessed namespace", async () => {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }, { name: "b", url: "https://b/mcp" }], fetch: f.fetch });
  expect(f.calls).toEqual([]);
  expect((await readFuseDirectory(fs, "/")).map(entry => text(entry.name))).toContain("a");
  expect(f.calls).toEqual([]);
  expect((await readFuseDirectory(fs, "/a/tools")).map(entry => text(entry.name))).toEqual(["echo"]);
  expect(f.calls.map(call => call.method)).toEqual(["server/discover", "tools/list"]);
  expect(f.calls.every(call => call.host === "a")).toBe(true);
  await readFuseFile(fs, "/a/tools/echo");
  expect(f.calls).toHaveLength(2);
  await fs.destroy();
});

it("projects and verifies skills lazily, preserves resource-prefix files and open snapshots", async () => {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }], fetch: f.fetch });
  await readFuseDirectory(fs, "/a/skills");
  expect(f.calls.some(call => call.method === "resources/read")).toBe(false);
  expect(text(await readFuseFile(fs, "/a/skills/demo/SKILL.md"))).toBe(f.skill);
  expect(text(await readFuseFile(fs, "/a/resources/skill/demo/SKILL.md"))).toBe(f.skill);
  expect(f.calls.filter(call => call.method === "resources/read")).toHaveLength(1);
  const opened = await openFuseFile(fs, "/a/resources/memo/one/~value", { flag: "r" });
  f.setContent("second");
  expect(text(await fs.read(opened.ino, opened.fh, 0n, 20))).toBe("first");
  await opened.release();
  await expect(fs.open(fs.root, { access: "write" })).rejects.toMatchObject({ code: "EROFS" });
  await fs.destroy();
});

it("qualifies merged tool collisions without making one server a dependency of another", async () => {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }, { name: "tools", url: "https://b/mcp" }], fetch: f.fetch });
  expect((await readFuseDirectory(fs, "/tools")).map(entry => text(entry.name))).toEqual(["a:echo", "tools:echo"]);
  expect(text(await readFuseFile(fs, "/~server-tools/tools/echo"))).toContain("Echo text");
  await fs.destroy();
});

it("keeps server identity in every file alias and discovers only the selected server", async () => {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }, { name: "b", url: "https://b/mcp" }], fetch: f.fetch });
  expect((await readFuseDirectory(fs, "/skills")).map(entry => text(entry.name))).toEqual(["a", "b"]);
  expect(f.calls).toHaveLength(0);
  expect(text(await readFuseFile(fs, "/skills/a/demo/SKILL.md"))).toBe(f.skill);
  expect(text(await readFuseFile(fs, "/resources/a/skill/demo/SKILL.md"))).toBe(f.skill);
  expect(f.calls.every(call => call.host === "a")).toBe(true);
  await fs.destroy();
});
