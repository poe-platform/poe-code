import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import type { PathLimits } from "../src/contracts/virtual-path.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { openFuseFile, readFuseFile, readFuseFileStream, writeFuseFile } from "../src/fs/fuse-runtime.js";

const operations: Record<string, (fs: FuseFileSystem, path: string, pathLimits: PathLimits) => Promise<unknown>> = {
  async open(fs, path, pathLimits) {
    const file = await openFuseFile(fs, path, { flag: "w", pathLimits });
    await file.release();
  },
  read: (fs, path, pathLimits) => readFuseFile(fs, path, { pathLimits }),
  async stream(fs, path, pathLimits) {
    for await (const ignoredChunk of readFuseFileStream(fs, path, { pathLimits })) { /* consume */ }
  },
  write: (fs, path, pathLimits) => writeFuseFile(fs, path, Uint8Array.of(99), { pathLimits }),
};

for (const [name, operation] of Object.entries(operations)) {
  for (const pathLimits of [{ maxPathBytes: 5 }, { maxPathComponents: 1 }]) {
    for (const path of ["/tree/file", "/link"]) {
      test(`${name} enforces ${JSON.stringify(pathLimits)} on ${path} before file IO`, async () => {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/tree");
        await writeFuseFile(fs, "/tree/file", Uint8Array.of(42));
        await symlinkFusePath(fs, "/tree/file", "/link");
        let lookups = 0, retained = 0, opens = 0, creates = 0;
        const observed: FuseFileSystem = {
          ...fs,
          async lookup(...args) { const entry = await fs.lookup(...args); lookups++; retained++; return entry; },
          async forget(...args) { retained -= args[1]; await fs.forget(...args); },
          async open(...args) { opens++; return fs.open(...args); },
          async create(...args) { creates++; return fs.create!(...args); },
        };
        try {
          await assert.rejects(operation(observed, path, pathLimits), { code: "ENAMETOOLONG" });
          assert.equal(lookups, path === "/link" ? 1 : 0);
          assert.equal(retained, 0);
          assert.equal(opens, 0);
          assert.equal(creates, 0);
          assert.deepEqual(await readFuseFile(fs, "/tree/file"), Uint8Array.of(42));
        } finally { await fs.destroy(); }
      });
    }
  }
}
