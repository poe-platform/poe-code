import assert from "node:assert/strict";
import { it } from "vitest";
import { createMemoryFuseFileSystem, FsError, readFuseFile } from "@poe-platform/safe-fs/core";
import { loadFromDisk, persist, removeFromDisk } from "./index.js";

it("shares public filesystem errors and leaves the caller's cache usable", async () => {
  const fs = createMemoryFuseFileSystem();
  const config = { cacheDir: "/cache", cacheName: "models", staleTtl: 60_000 };
  try {
    await persist({ name: "café" }, config, { fs });
    assert.deepEqual((await loadFromDisk(config, { fs }))?.data, { name: "café" });
    await assert.rejects(
      removeFromDisk({ ...config, cacheName: "invalid\0name" }, { fs }),
      error => error instanceof FsError && error.constructor === FsError && error.code === "EINVAL",
      "Cache path errors must use the caller's public SafeFS constructor",
    );
    assert.ok((await readFuseFile(fs, "/cache/models.json")).length > 0);
    await removeFromDisk(config, { fs });
    assert.equal(await loadFromDisk(config, { fs }), null);
    await persist("reusable", config, { fs });
    assert.equal((await loadFromDisk(config, { fs }))?.data, "reusable");
  } finally {
    await fs.destroy();
  }
});
