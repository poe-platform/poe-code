import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (text: string) => new TextEncoder().encode(text);

test.each(["lower mode", "lower access", "upper mode", "abort"])("copy-up checks remaining authority after a backend callback changes %s", async failure => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/a/b", { recursive: true });
  await writeFuseFile(lower, "/a/b/file", bytes("original"));
  const ancestor = await resolveFusePath(lower, "/a"), parent = await resolveFusePath(lower, "/a/b");
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  const file = await resolveFusePath(overlay, "/a/b/file");
  const controller = new AbortController(), reason = new Error("cancelled during ancestor observation");
  const mkdir = vi.spyOn(upper, "mkdir"), publish = vi.spyOn(upper, "publish"), open = vi.spyOn(lower, "open");
  const getattr = lower.getattr, access = lower.access;
  let observations = 0, changed = false;
  try {
    // An earlier successful check must not authorize this later copy-up.
    await overlay.access(file.ino, 2);
    lower.getattr = async (...args) => {
      const stat = await getattr(...args);
      // The first observation checks this parent's permissions; the second
      // obtains its copy metadata, after recursion has moved up from the leaf.
      if (args[0] === parent.ino && ++observations === 2) {
        changed = true;
        if (failure === "lower mode") await lower.setattr!(ancestor.ino, { mode: 0o555 });
        if (failure === "upper mode") await upper.setattr!(upper.root, { mode: 0o555 });
        if (failure === "abort") controller.abort(reason);
      }
      return stat;
    };
    lower.access = async (...args) => {
      if (changed && failure === "lower access" && args[0] === ancestor.ino) throw new FsError("EACCES");
      return access(...args);
    };
    // setattr reaches copy-up without open's initial full authority traversal.
    await assert.rejects(overlay.setattr!(file.ino, { mode: 0o600 }, undefined, { signal: controller.signal }),
      failure === "abort" ? error => error === reason : { code: "EACCES" });
    assert.equal(changed, true);
    assert.equal(mkdir.mock.calls.length, 0);
    assert.equal(publish.mock.calls.length, 0);
    assert.equal(open.mock.calls.length, 0);
    await assert.rejects(upper.lookup(upper.root, bytes("a")), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(lower, "/a/b/file"), bytes("original"));
  } finally {
    lower.getattr = getattr; lower.access = access;
    await file.forget(); await parent.forget(); await ancestor.forget();
    await overlay.destroy(); await lower.destroy(); await upper.destroy();
  }
});
