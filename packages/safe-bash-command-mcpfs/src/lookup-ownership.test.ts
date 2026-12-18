import { expect, it } from "vitest";
import { createMcpFileSystem } from "./index.js";
import { fixture } from "./fixture.js";

const encoder = new TextEncoder();
const servers = [{ name: "a", url: "https://a/mcp" }, { name: "b", url: "https://b/mcp" }];

it("owns lookup name bytes before deferred work and retains exactly one reference per lookup", async () => {
  const f = fixture(), fs = createMcpFileSystem({ servers, fetch: f.fetch });
  try {
    const name = encoder.encode("a");
    const pending = fs.lookup(fs.root, name);
    name[0] = 98;
    const entry = await pending;
    expect(new TextDecoder().decode((await fs.getpath!(entry.ino)).bytes())).toBe("/a");
    const again = await fs.lookup(fs.root, encoder.encode("a"));
    expect(again.ino).toBe(entry.ino);
    await fs.forget(entry.ino, 2);
    await expect(fs.getattr(entry.ino)).rejects.toMatchObject({ code: "EBADF" });
    expect(f.calls).toEqual([]);
  } finally { await fs.destroy(); }
});

it.each([
  [encoder.encode("missing"), "ENOENT"],
  [encoder.encode(""), "EINVAL"],
  [encoder.encode("."), "EINVAL"],
  [encoder.encode(".."), "EINVAL"],
  [encoder.encode("/"), "EINVAL"],
  [encoder.encode("\0"), "EINVAL"],
  [Uint8Array.of(255), "ENOENT"]
])("validates the submitted component without acquiring references: %j", async (name, code) => {
  const fs = createMcpFileSystem({ servers });
  try {
    const entry = await fs.lookup(fs.root, encoder.encode("a"));
    const pending = fs.lookup(fs.root, name);
    name.fill(97);
    await expect(pending).rejects.toMatchObject({ code });
    await fs.forget(entry.ino, 1);
    await expect(fs.getattr(entry.ino)).rejects.toMatchObject({ code: "EBADF" });
  } finally { await fs.destroy(); }
});

it("cancels admitted lookups without retaining either the submitted or mutated name", async () => {
  const fs = createMcpFileSystem({ servers });
  try {
    const a = await fs.lookup(fs.root, encoder.encode("a"));
    const b = await fs.lookup(fs.root, encoder.encode("b"));
    const controller = new AbortController(), name = encoder.encode("a");
    const pending = fs.lookup(fs.root, name, { signal: controller.signal });
    name[0] = 98;
    controller.abort(new Error("stopped"));
    await expect(pending).rejects.toBe(controller.signal.reason);
    for (const entry of [a, b]) {
      await fs.forget(entry.ino, 1);
      await expect(fs.getattr(entry.ino)).rejects.toMatchObject({ code: "EBADF" });
    }
  } finally { await fs.destroy(); }
});
