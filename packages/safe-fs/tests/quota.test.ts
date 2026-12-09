import { removeFusePath, setattrFusePath, symlinkFusePath, linkFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile, readFuseFile, statFusePath } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { createNodeFsBridge } from "../src/node/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);

test("quota composes with Overlay and native readonly policy", async () => {
  const upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper, lower: createMemoryFuseFileSystem() });
  const quota = createQuotaFuseFileSystem(overlay, { maxBytes: 4 });
  const readonly = createReadOnlyFuseFileSystem(quota);
  await writeFuseFile(quota, "/file", bytes("1234"));
  assert.deepEqual(await readFuseFile(readonly, "/file"), bytes("1234"));
  await assert.rejects(writeFuseFile(readonly, "/file", bytes("x")), { code: "EROFS" });
  await assert.rejects(writeFuseFile(quota, "/file", bytes("5"), { ...{}, flag: 'a' }), /quota/i);
  assert.deepEqual(await readFuseFile(upper, "/file"), bytes("1234"));
  await readonly.destroy(); await quota.destroy();
});

test("quota preserves frozen native operations and guards their writes", async () => {
  const raw = createMemoryFuseFileSystem();
  Object.freeze(raw);
  const quota = Object.freeze(createQuotaFuseFileSystem(raw, { maxBytes: 4 }));
  await writeFuseFile(quota, "/file", bytes("1234"));
  assert.deepEqual(await readFuseFile(quota, "/file"), bytes("1234"));
  await assert.rejects(writeFuseFile(quota, "/file", bytes("5"), { ...{}, flag: 'a' }), /quota/i);
  assert.deepEqual(await readFuseFile(raw, "/file"), bytes("1234"));
  await quota.destroy();
});

test("quota covers cumulative writes, copies, appends, and truncation", async () => {
  const raw = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem((raw), { maxBytes: 8 });
  await writeFuseFile(fs, "/a", bytes("1234"));
  await createNodeFsBridge(fs).copyFile("/a", "/b");
  await assert.rejects(writeFuseFile(fs, "/a", bytes("9"), { ...{}, flag: 'a' }), /quota/i);
  await removeFusePath(fs, "/b");
  await writeFuseFile(fs, "/a", bytes("9"), { ...{}, flag: 'a' });
  await assert.rejects(setattrFusePath(fs, "/a", { size: BigInt(9) }), /quota/i);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a")), "12349");
});

test("quota covers streaming writes without buffering the source", async () => {
  const raw = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem((raw), { maxBytes: 4 });
  const source = (async function* () { yield bytes("12"); yield bytes("345"); })();
  await assert.rejects(writeFuseFile(fs, "/stream", source), /quota/i);
  assert.equal((await statFusePath(fs, "/stream")).size, 2n);
});

test("guest writes through a dangling symlink cannot subtract the link's storage", async () => {
  const raw = createMemoryFuseFileSystem();
  const guest = createNodeFsBridge(createQuotaFuseFileSystem((raw), { maxBytes: 128 }));
  const target = "/" + "t".repeat(99);
  await guest.symlink(target, "/alias");
  await assert.rejects(guest.writeFile("/alias", "x".repeat(128)), /quota/i);
  await assert.rejects(statFusePath(raw, target), { code: "ENOENT" });
  assert.equal((await statFusePath(raw, "/alias", { followFinal: false })).size, 100n);
});

for (const operation of ["write", "append", "append-flag", "copy", "truncate", "stream", "stream-append"] as const) {
  test(`quota accounts for the symlink referent during ${operation}`, async () => {
    const raw = createMemoryFuseFileSystem();
    const fs = createQuotaFuseFileSystem((raw), { maxBytes: 72 });
    const target = "/" + "t".repeat(39);
    await writeFuseFile(fs, target, bytes("12345"));
    await writeFuseFile(fs, "/source", bytes("x".repeat(20)));
    await symlinkFusePath(fs, target, "/alias");
    const mutate = async () => {
      switch (operation) {
        case "write": return writeFuseFile(fs, "/alias", bytes("x".repeat(20)));
        case "append": return writeFuseFile(fs, "/alias", bytes("x".repeat(15)), { ...{}, flag: 'a' });
        case "append-flag": return writeFuseFile(fs, "/alias", bytes("x".repeat(15)), { flag: "a" });
        case "copy": return createNodeFsBridge(fs).copyFile("/source", "/alias");
        case "truncate": return setattrFusePath(fs, "/alias", { size: BigInt(20) });
        case "stream": return writeFuseFile(fs, "/alias", (async function* () { yield bytes("12345"); yield bytes("x".repeat(15)); })());
        case "stream-append": return writeFuseFile(fs, "/alias", (async function* () { yield bytes("x".repeat(15)); })(), { flag: "a" });
      }
    };
    await assert.rejects(mutate(), /quota/i);
    const settledSize = operation === "write" || operation === "copy" ? 0 : 5;
    assert.equal((await statFusePath(raw, target)).size, BigInt(settledSize));
    assert.equal((await statFusePath(raw, "/alias", { followFinal: false })).size, 40n);
    await writeFuseFile(fs, "/alias", bytes("1234567"), { ...{}, flag: 'a' });
    assert.equal((await statFusePath(raw, target)).size, BigInt(settledSize + 7));
  });
}

test("hard-linking a symlink charges the new link entry, not its referent", async () => {
  const raw = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem((raw), { maxBytes: 32 });
  const target = "/" + "t".repeat(19);
  await writeFuseFile(fs, target, bytes("x"));
  await symlinkFusePath(fs, target, "/alias");
  await assert.rejects(linkFusePath(fs, "/alias", "/copy"), /quota/i);
  await assert.rejects(statFusePath(raw, "/copy", { followFinal: false }), { code: "ENOENT" });
});
