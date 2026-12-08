import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { ReadOnlyFileSystem } from "../src/fs/readonly/index.js";
import { withFileSystemQuota } from "../src/fs/quota/index.js";
import { MountFileSystem } from "../src/fs/mount/index.js";
import { OverlayFileSystem } from "../src/fs/overlay/index.js";
import { createDeviceFuseFileSystem, scopeFuseFileSystem, getFuseRuntimeIdentity } from "../src/runtime-core.js";
import { getFuseRuntimeIdentity as publicIdentity } from "../src/index.js";

test("native invocation and device views preserve an opaque runtime owner", async () => {
  const core = new MemoryFileSystem().fuse!;
  const device = createDeviceFuseFileSystem(core);
  const scope = scopeFuseFileSystem(device, () => {}, new AbortController().signal);
  try {
    const identity = getFuseRuntimeIdentity(core);
    assert.equal(publicIdentity, getFuseRuntimeIdentity);
    assert.equal(getFuseRuntimeIdentity(core), identity);
    assert.equal(getFuseRuntimeIdentity(device), identity);
    assert.equal(getFuseRuntimeIdentity(scope), identity);
    assert.notEqual(identity, core);
    assert.notEqual(identity, core.root);
    assert.deepEqual(Reflect.ownKeys(identity), []);
  } finally { await scope.destroy(); await device.destroy(); await core.destroy(); }
});

test("native runtime owners do not merge distinct filesystem policy views", async () => {
  const memory = new MemoryFileSystem(), core = memory.fuse!;
  const views = [new MemoryFileSystem().fuse!, new ReadOnlyFileSystem(memory).fuse!,
    withFileSystemQuota(memory, { maxBytes: 100 }).fuse!,
    new MountFileSystem({ root: memory }).fuse!,
    new OverlayFileSystem({ upper: memory, lower: new MemoryFileSystem() }).fuse!];
  try {
    const owners = [core, ...views].map(getFuseRuntimeIdentity);
    assert.equal(new Set(owners).size, owners.length);
  } finally { for (const view of views) await view.destroy(); await core.destroy(); }
});

test("copied tokens and forged attributes cannot claim another native runtime owner", async () => {
  const first = new MemoryFileSystem().fuse!, other = new MemoryFileSystem().fuse!;
  const attrs = await first.getattr(first.root);
  other.getattr = async () => attrs;
  const copied = { ...first };
  const copyScope = scopeFuseFileSystem(copied, () => {}, new AbortController().signal);
  try {
    assert.notEqual(getFuseRuntimeIdentity(first), getFuseRuntimeIdentity(other));
    assert.notEqual(getFuseRuntimeIdentity(first), getFuseRuntimeIdentity(copied));
    assert.equal(getFuseRuntimeIdentity(copied), getFuseRuntimeIdentity(copyScope));
  } finally { await copyScope.destroy(); await first.destroy(); await other.destroy(); }
});
