import { writeFuseFile, readFuseFile } from '@poe-platform/safe-fs/core';
import assert from "node:assert/strict";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, FsError } from "@poe-platform/safe-fs/core";
import { networkCommands } from "@poe-platform/safe-bash/commands/network";

for (const entry of ["@poe-platform/safe-bash", "@poe-platform/safe-bash/node"]) {
  const { Shell, agentCommands: commands } = await import(entry);
  for (const mounted of [false, true]) {
    for (const empty of [false, true]) {
      const backing = createMemoryFuseFileSystem();
      await writeFuseFile(backing, "/out.bin", new Uint8Array([9, 9, 9, 9]));
      const fs = mounted ? createMountFuseFileSystem([
        { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
        { path: "/scratch", core: backing, readOnly: false }
      ]) : backing;
      let disposed = 0;
      const shell = new Shell({ fs, cwd: mounted ? "/scratch" : "/" }).use(commands()).use(networkCommands({ limits: { maxUrls: 8, maxBufferBytes: 1024 },
        authorize: () => true,
        transport: async () => ({ status: 200, statusText: "OK", headers: [], body: (async function* () {
          if (!empty) { yield new Uint8Array([1, 2, 255]); yield new Uint8Array([0, 128]); }
        })(), async dispose() { disposed++; } })
      }));
      try {
        const result = await shell.exec("curl https://example.invalid/file -o out.bin");
        assert.equal(result.exitCode, 0, `${entry}: ${result.stderr}`);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
        assert.deepEqual(await readFuseFile(backing, "/out.bin"), new Uint8Array(empty ? [] : [1, 2, 255, 0, 128]));
        assert.equal(disposed, 1);
      } finally { await shell.dispose(); }
    }
  }

  const fast = createMemoryFuseFileSystem();
  const slow = createMemoryFuseFileSystem();
  const lockedBacking = createMemoryFuseFileSystem();
  await writeFuseFile(lockedBacking, "/out", new Uint8Array([9]));
  let writes = 0;
  let shortWrites = 0;
  const write = fast.write;
  fast.write = async (...args) => { writes++; return write(...args); };
  const shortWrite = slow.write;
  slow.write = async (ino, fh, offset, bytes, options) => {
    shortWrites++;
    return shortWrite(ino, fh, offset, bytes.subarray(0, 1), options);
  };
  const fs = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/fast", core: fast, readOnly: false },
    { path: "/slow", core: slow, readOnly: false },
    { path: "/locked", core: lockedBacking, readOnly: true }
  ]);
  const shell = new Shell({ fs }).use(commands()).use(networkCommands({
    authorize: () => true,
    transport: async () => ({ status: 200, statusText: "OK", headers: [], body: (async function* () {
      for (let index = 0; index < 300; index += 3) yield Uint8Array.of(index % 256, (index + 1) % 256, (index + 2) % 256);
    })(), async dispose() {} }),
    limits: { maxUrls: 8, maxBufferBytes: 128, maxDownloadBytes: 300 }
  }));
  try {
    for (const [target, backing] of [["/slow/out", slow], ["/fast/out", fast]]) {
      const result = await shell.exec(`curl https://example.invalid/file -o ${target}`);
      assert.equal(result.exitCode, 0, `${entry}: ${result.stderr}`);
      assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.from({ length: 300 }, (_value, index) => index % 256));
    }
    assert.equal(writes, 100);
    assert.equal(shortWrites, 300);
    const locked = await shell.exec("curl https://example.invalid/file -o /locked/out");
    assert.equal(locked.exitCode, 23);
    assert.deepEqual(await readFuseFile(lockedBacking, "/out"), new Uint8Array([9]));
  } finally { await shell.dispose(); }

  for (const stage of ["missing-writer", "open-error", "write-error", "partial"]) {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/out", new Uint8Array([9]));
    const destination = { ...backing };
    let produced = 0;
    let opens = 0;
    let writes = 0;
    let released = 0;
    let disposed = 0;
    destination.open = async (...args) => {
      opens++;
      if (stage === "open-error") throw new FsError("EIO");
      return backing.open(...args);
    };
    destination.release = async (...args) => { released++; return backing.release(...args); };
    if (stage === "missing-writer") delete destination.write;
    else destination.write = async (...args) => {
      writes++;
      if (stage === "partial") await backing.write(...args);
      throw new FsError("ENOTSUP");
    };
    const shell = new Shell({ fs: destination }).use(commands()).use(networkCommands({ limits: { maxUrls: 8, maxBufferBytes: 1024 },
      authorize: () => true,
      transport: async () => ({ status: 200, statusText: "OK", headers: [], body: (async function* () {
        produced++; yield new Uint8Array([1]); produced++; yield new Uint8Array([2]);
      })(), async dispose() { disposed++; } })
    }));
    try {
      const result = await shell.exec("curl https://example.invalid/file -o /out");
      const acquired = stage === "write-error" || stage === "partial";
      assert.equal(result.exitCode, 23);
      assert.equal(opens, stage === "missing-writer" ? 0 : 1);
      assert.equal(writes, acquired ? 1 : 0);
      assert.equal(produced, acquired ? 1 : 0);
      assert.equal(released, acquired ? 1 : 0);
      assert.equal(disposed, 1);
      assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array(stage === "partial" ? [1] : acquired ? [] : [9]));
    } finally { await shell.dispose(); }
  }

  for (const reason of [new Error("cancel native output"), false, 0, "", null]) {
    const backing = createMemoryFuseFileSystem();
    const controller = new AbortController();
    let produced = 0;
    let disposed = 0;
    const write = backing.write;
    backing.write = async (...args) => {
      const count = await write(...args);
      controller.abort(reason);
      return count;
    };
    const mounted = createMountFuseFileSystem([
      { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
      { path: "/scratch", core: backing, readOnly: false }
    ]);
    const canceled = new Shell({ fs: mounted }).use(commands()).use(networkCommands({ limits: { maxUrls: 8, maxBufferBytes: 1024 },
      authorize: () => true,
      transport: async () => ({ status: 200, statusText: "OK", headers: [], body: (async function* () {
        produced++; yield new Uint8Array([1]); produced++; yield new Uint8Array([2]);
      })(), async dispose() { disposed++; } })
    }));
    try {
      await assert.rejects(canceled.exec("curl https://example.invalid/file -o /scratch/out", { signal: controller.signal }), error => error === reason);
      assert.equal(produced, 1);
      assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array([1]));
      await canceled.dispose();
      assert.equal(disposed, 1);
    } finally { await canceled.dispose(); }
  }
}

console.log("Public curl native output preserves bytes, short writes, cancellation and non-replay failures");
