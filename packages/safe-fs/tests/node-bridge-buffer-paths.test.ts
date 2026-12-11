import { Buffer } from "node:buffer";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createNodeFsBridge, type NodeFsImplementation } from "../src/node/filesystem.js";

describe("Node bridge Buffer paths", () => {
  it.each(["memory", "scoped", "mounted", "quota", "overlay-upper", "overlay-lower"])(
    "refuses distinct non-UTF-8 paths without changing the %s namespace", async kind => {
      const raw = createMemoryFuseFileSystem();
      const empty = createMemoryFuseFileSystem();
      let fs = raw;
      if (kind === "scoped") fs = scopeFuseFileSystem(raw, () => {}, new AbortController().signal);
      if (kind === "mounted") fs = createMountFuseFileSystem([{ path: "/", core: raw, readOnly: false }]);
      if (kind === "quota") fs = createQuotaFuseFileSystem(raw, { maxBytes: 1024 });
      if (kind === "overlay-upper") fs = createOverlayFuseFileSystem({ upper: raw, lower: empty });
      if (kind === "overlay-lower") fs = createOverlayFuseFileSystem({ upper: empty, lower: raw });
      onTestFinished(async () => {
        if (fs !== raw) await fs.destroy();
        await empty.destroy();
        await raw.destroy();
      });
      const bridge = createNodeFsBridge(fs);
      for (const byte of [0x80, 0x81]) {
        await expect(bridge.writeFile(Buffer.from([47, 102, byte]), "content"))
          .rejects.toMatchObject({ code: "ENOTSUP" });
        expect(await bridge.readdir("/")).toEqual([]);
      }
      await bridge.writeFile("/f\ufffd", "original");
      await expect(bridge.writeFile(Buffer.from([47, 102, 0x80]), "overwrite"))
        .rejects.toMatchObject({ code: "ENOTSUP" });
      expect(await bridge.readFile("/f\ufffd", "utf8")).toBe("original");
    }
  );

  const operations: [string, (bridge: NodeFsImplementation, path: Buffer) => Promise<unknown>][] = [
    ["readFile", (fs, path) => fs.readFile(path)],
    ["writeFile", (fs, path) => fs.writeFile(path, "overwrite")],
    ["appendFile", (fs, path) => fs.appendFile(path, "append")],
    ["access", (fs, path) => fs.access(path)],
    ["stat", (fs, path) => fs.stat(path)],
    ["lstat", (fs, path) => fs.lstat(path)],
    ["readdir", (fs, path) => fs.readdir(path)],
    ["readlink", (fs, path) => fs.readlink(path)],
    ["realpath", (fs, path) => fs.realpath(path)],
    ["mkdir", (fs, path) => fs.mkdir(path, { recursive: true })],
    ["unlink", (fs, path) => fs.unlink(path)],
    ["rm", (fs, path) => fs.rm(path, { recursive: true, force: true })],
    ["rmdir", (fs, path) => fs.rmdir(path)],
    ["chmod", (fs, path) => fs.chmod(path, 0o600)],
    ["utimes", (fs, path) => fs.utimes(path, 0, 0)],
    ["truncate", (fs, path) => fs.truncate(path)],
    ["rename source", (fs, path) => fs.rename(path, "/target")],
    ["rename destination", (fs, path) => fs.rename("/source", path)],
    ["copyFile source", (fs, path) => fs.copyFile(path, "/target")],
    ["copyFile destination", (fs, path) => fs.copyFile("/source", path)],
    // @ts-expect-error Node types restrict cp to strings/URLs; check the bridge runtime too.
    ["cp source", (fs, path) => fs.cp(path, "/target", { recursive: true })],
    // @ts-expect-error Node types restrict cp to strings/URLs; check the bridge runtime too.
    ["cp destination", (fs, path) => fs.cp("/source", path, { recursive: true })],
    ["link source", (fs, path) => fs.link(path, "/target")],
    ["link destination", (fs, path) => fs.link("/source", path)],
    ["symlink target", (fs, path) => fs.symlink(path, "/target")],
    ["symlink path", (fs, path) => fs.symlink("/source", path)],
  ];

  it.each(operations)("rejects %s before provider traversal", async (_name, operation) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const bridge = createNodeFsBridge(fs);
    await bridge.writeFile("/source", "source");
    await bridge.writeFile("/f\ufffd", "original");
    const lookup = vi.spyOn(fs, "lookup");
    await expect(operation(bridge, Buffer.from([47, 102, 0x80])))
      .rejects.toMatchObject({ code: "ENOTSUP" });
    expect(lookup).not.toHaveBeenCalled();
    expect((await bridge.readdir("/")).sort()).toEqual(["f\ufffd", "source"]);
    expect(await bridge.readFile("/f\ufffd", "utf8")).toBe("original");
    expect(await bridge.readFile("/source", "utf8")).toBe("source");
  });

  it.each(["note", "café", "\ufeffnote", "f\ufffd", "🌍"])(
    "preserves valid UTF-8 Buffer paths including %s", async name => {
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      const bridge = createNodeFsBridge(fs);
      const path = Buffer.from(name);
      const copy = Buffer.from(name + "-copy");
      const renamed = Buffer.from(name + "-renamed");
      await bridge.writeFile(path, "first");
      await bridge.appendFile(path, " second");
      expect(await bridge.readFile(path, "utf8")).toBe("first second");
      expect(await bridge.readdir("/", { encoding: "buffer" })).toEqual([path]);
      await bridge.copyFile(path, copy);
      await bridge.rename(copy, renamed);
      await bridge.symlink(path, Buffer.from("link"));
      expect(await bridge.readFile(Buffer.from("link"), "utf8")).toBe("first second");
      expect(await bridge.readlink(Buffer.from("link"))).toBe(name);
      expect(await bridge.readFile(renamed, "utf8")).toBe("first second");
    }
  );
});
