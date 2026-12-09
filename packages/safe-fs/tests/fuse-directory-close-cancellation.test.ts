import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { iterateFuseDirectory, readFuseDirectory, writeFuseFile } from "../src/fs/fuse-runtime.js";

for (const cleanup of ["releasedir", "forget"] as const)
for (const reason of [false, null, 0, "", NaN])
for (const route of ["eof", "early-return"] as const) test(`directory ${route} preserves ${cleanup} cancellation ${String(reason)}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await mkdirFusePath(fs, "/directory");
  if (route === "early-return") await writeFuseFile(fs, "/directory/file", Uint8Array.of(1));
  let closed = 0, forgotten = 0;
  const releasedir = fs.releasedir, forget = fs.forget;
  fs.releasedir = async (...args) => { await releasedir(...args); closed++; if (cleanup === "releasedir") controller.abort(reason); };
  fs.forget = async (...args) => { await forget(...args); forgotten++; if (cleanup === "forget") controller.abort(reason); };
  try {
    if (route === "eof") await expect(readFuseDirectory(fs, "/directory", { signal: controller.signal })).rejects.toBe(reason);
    else {
      const iterator = iterateFuseDirectory(fs, "/directory", { signal: controller.signal });
      expect((await iterator.next()).done).toBe(false);
      await expect(iterator.return(undefined)).rejects.toBe(reason);
    }
    expect(closed).toBe(1); expect(forgotten).toBeGreaterThan(0);
  } finally { await fs.destroy(); }
});

test("directory read failure stays primary when cleanup also cancels", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("read failed");
  fs.readdir = async () => { throw failure; };
  const release = fs.releasedir;
  fs.releasedir = async (...args) => { await release(...args); controller.abort(false); };
  try { await expect(readFuseDirectory(fs, "/", { signal: controller.signal })).rejects.toBe(failure); }
  finally { await fs.destroy(); }
});
