import assert from "node:assert/strict";
import { test, vi, onTestFinished } from "vitest";
import { MemoryAllocation, MemoryLedger } from "../src/fs/memory/ledger.js";
import { normalizeMemoryFileSystemLimits } from "../src/fs/memory/limits.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath, removeFusePath, rmdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";

for (const size of [64, 65536]) {
  for (const operation of ["unlink", "replace"] as const) {
    test(`${operation} scrubs released ${size}-byte storage before another tenant reuses it`, async () => {
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/secret", new Uint8Array(size).fill(91));
      const released: Uint8Array[] = [];
      const release = MemoryAllocation.prototype.release;
      const spy = vi.spyOn(MemoryAllocation.prototype, "release").mockImplementation(function(this: MemoryAllocation) {
        if (this.data.includes(91)) released.push(this.data);
        return release.call(this);
      });
      try {
        if (operation === "unlink") await removeFusePath(fs, "/secret");
        else await writeFuseFile(fs, "/secret", new Uint8Array(size + 1).fill(7));
      } finally { spy.mockRestore(); }
      assert.ok(released.length > 0);
      for (const data of released) assert.ok(data.every(byte => byte === 0), "released storage still contains tenant bytes");
      if (operation === "replace") assert.deepEqual(await readFuseFile(fs, "/secret"), new Uint8Array(size + 1).fill(7));
    });
  }
}

test("reusing a directory does not publish a failed tenant write", async () => {
  const fs = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
  onTestFinished(async () => { await fs.destroy(); await other.destroy(); });
  await mkdirFusePath(fs, "/dir", { mode: 0o555 });
  await assert.rejects(writeFuseFile(fs, "/dir/tenant-secret", Uint8Array.of(1)), { code: "EACCES" });
  await rmdirFusePath(fs, "/dir");
  await mkdirFusePath(other, "/dir");
  assert.deepEqual(await readFuseDirectory(other, "/dir"), []);
  await writeFuseFile(other, "/dir/public", Uint8Array.of(2));
  assert.deepEqual((await readFuseDirectory(other, "/dir")).map(entry => new TextDecoder().decode(entry.name)), ["public"]);
});

for (const size of [1, 32, 64]) {
  test(`separate tenants own distinct returned buffers for ${size}-byte files`, async () => {
    const tenantA = createMemoryFuseFileSystem(), tenantB = createMemoryFuseFileSystem();
    onTestFinished(async () => { await tenantA.destroy(); await tenantB.destroy(); });
    await writeFuseFile(tenantA, "/secret", new Uint8Array(size).fill(91));
    const viewA = await readFuseFile(tenantA, "/secret");
    await writeFuseFile(tenantB, "/hello", new Uint8Array(size).fill(7));
    const viewB = await readFuseFile(tenantB, "/hello");
    assert.notEqual(viewA.buffer, viewB.buffer);
    assert.ok(!new Uint8Array(viewB.buffer).includes(91));
    await writeFuseFile(tenantA, "/neighbor", new Uint8Array(64).fill(92));
    await removeFusePath(tenantA, "/neighbor");
    await writeFuseFile(tenantB, "/reused", new Uint8Array(64).fill(8));
    const reused = await readFuseFile(tenantB, "/reused");
    assert.notEqual(viewA.buffer, reused.buffer);
    assert.ok(!new Uint8Array(reused.buffer).includes(91));
    assert.deepEqual(await readFuseFile(tenantA, "/secret"), new Uint8Array(size).fill(91));
  });
}

for (const size of [1, 64, 65, 16384, 65536]) {
  test(`final release scrubs all ${size} bytes and frees the reservation`, () => {
    const ledger = new MemoryLedger(normalizeMemoryFileSystemLimits({ maxRetainedBytes: size }));
    ledger.reserve(size, 0, "writeFile", "/secret");
    const data = new Uint8Array(size).fill(91);
    const allocation = new MemoryAllocation(data, ledger);
    allocation.retain();
    allocation.release();
    assert.ok(data.every(byte => byte === 91));
    assert.equal(ledger.availableBytes, 0);
    allocation.release();
    assert.ok(data.every(byte => byte === 0));
    assert.equal(ledger.availableBytes, size);
    assert.throws(() => allocation.release(), /already released/);
  });
}
