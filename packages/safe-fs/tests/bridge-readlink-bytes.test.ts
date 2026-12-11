import { Buffer } from "node:buffer";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { readlinkFusePath } from "../src/fs/fuse-runtime.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

describe("Node bridge readlink target bytes", () => {
  for (const kind of ["memory", "scoped", "mounted", "quota"]) {
    it.each([
      ["non-UTF-8", Buffer.from([0x66, 0x80, 0x81])],
      ["ASCII", Buffer.from("missing")],
      ["Unicode with BOM", Buffer.from("\ufeffcafé🌍")],
    ])(`returns %s targets with the requested encoding through ${kind}`, async (_name, target) => {
      const raw = createMemoryFuseFileSystem();
      await symlinkFusePath(raw, "missing", "/link");
      // Model a byte-capable inode provider; the memory provider stores UTF-8 targets.
      vi.spyOn(raw, "readlink").mockResolvedValue(target);
      let fs = raw;
      if (kind === "scoped") fs = scopeFuseFileSystem(raw, () => {}, new AbortController().signal);
      if (kind === "mounted") fs = createMountFuseFileSystem([{ path: "/", core: raw, readOnly: false }]);
      if (kind === "quota") fs = createQuotaFuseFileSystem(raw, { maxBytes: 1024 });
      onTestFinished(async () => {
        if (fs !== raw) await fs.destroy();
        await raw.destroy();
      });
      const bridge = createNodeFsBridge(fs);
      const result = await bridge.readlink("/link", { encoding: "buffer" });
      expect(Buffer.isBuffer(result)).toBe(true);
      expect(result).toEqual(target);
      result.fill(0);
      expect(await bridge.readlink("/link", "buffer")).toEqual(target);
      for (const encoding of ["hex", "latin1", "utf8", "base64", "utf16le"] as const) {
        expect(await bridge.readlink("/link", { encoding })).toBe(target.toString(encoding));
        expect(await bridge.readlink("/link", encoding)).toBe(target.toString(encoding));
      }
      expect(await bridge.readlink("/link")).toBe(target.toString("utf8"));
      expect(await bridge.readlink("/link", null)).toBe(target.toString("utf8"));
    });
  }

  it("keeps the string-only path helper lossless", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await symlinkFusePath(fs, "missing", "/link");
    vi.spyOn(fs, "readlink").mockResolvedValue(new Uint8Array([0x66, 0x80, 0x81]));
    await expect(readlinkFusePath(fs, "/link")).rejects.toMatchObject({ code: "ENOTSUP" });
  });
});
