import { readFuseFile, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import { wrapped } from "../archive/helpers.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { agentCommands } from "../../../src/index.js";
import { FsError, type ByteSource } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { networkCommands, type NetworkCommandsOptions } from "../../../src/commands/network/index.js";
import { Shell } from "../../../src/shell/index.js";

function shellFor(fs: FuseFileSystem, body: ByteSource, options: Partial<NetworkCommandsOptions> = {}): Shell {
  return new Shell({ fs: fs }).use(agentCommands()).use(networkCommands({
    authorize: () => true,
    transport: async () => ({ status: 200, statusText: "OK", headers: [], body, async dispose() {} }),
    ...options
  }));
}

test("curl routes native writes to both mounted backends", async () => {
  const fast = createMemoryFuseFileSystem();
  const slow = createMemoryFuseFileSystem();
  let writes = 0;
  const destination = wrapped(fast, { async write(...args) { writes++; return fast.write!(...args); } });
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/fast",core:destination,readOnly:false},{path:"/slow",core:slow,readOnly:false}]);
  for (const target of ["/slow/out", "/fast/out"]) {
    const shell = shellFor(fs, (async function* () { yield new Uint8Array([1, 255]); })());
    try {
      const result = await shell.exec(`curl https://example.invalid/file -o ${target}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await readFuseFile(fs, target), new Uint8Array([1, 255]));
    } finally { await shell.dispose(); }
  }
  assert.equal(writes, 1);
});

for (const stage of ["open", "truncate", "write"] as const) {
  test(`curl refuses native ENOTSUP without replay at ${stage}`, async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/out", new Uint8Array([9]));
    const core = backing;
    let produced = 0, writes = 0;
    const fs = wrapped(backing, {
      async open(...args) { if (stage === "open") throw new FsError("ENOTSUP"); return core.open(...args); },
      async setattr(...args) { if (stage === "truncate") throw new FsError("ENOTSUP"); return core.setattr!(...args); },
      async write(...args) { writes++; await core.write!(...args); throw new FsError("ENOTSUP"); }
    });
    const shell = shellFor(fs, (async function* () {
      produced++; yield new Uint8Array([1]);
      produced++; yield new Uint8Array([2]);
    })());
    try {
      const result = await shell.exec("curl https://example.invalid/file -o /out");
      assert.equal(result.exitCode, 23, result.stderr);
      assert.equal(writes, stage === "write" ? 1 : 0);
      assert.equal(produced, stage === "write" ? 1 : 0);
      assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array(stage === "write" ? [1] : [9]));
    } finally { await shell.dispose(); }
  });
}

for (const failure of [new FsError("EACCES"), new FsError("EROFS"), new FsError("EIO"), new FsError("EACCES", { path: "/out", message: "This loaded file is read-only. Write to a new path instead.", cause: new Error("private backend detail") }), { code: "ENOTSUP" }, Object.assign(new Error("private backend detail"), { code: "EACCES" })]) {
  test(`curl preserves stream failure without replay: ${failure.code}`, async () => {
    const backing = createMemoryFuseFileSystem();
    let writes = 0;
    let produced = 0;
    const fs = wrapped(backing, {
      async create() { throw failure; },
      async write(...args) { writes++; return backing.write!(...args); }
    });
    const shell = shellFor(fs, (async function* () { produced++; yield new Uint8Array([1]); })());
    try {
      const result = await shell.exec("curl https://example.invalid/file -o /out");
      assert.equal(result.exitCode, 23);
      assert.equal(result.stderr, failure instanceof FsError
        ? `curl: (23) Failed writing virtual output file: ${failure.message}${failure.path === undefined ? " '/out'" : ""}\n`
        : "curl: (23) Failed writing virtual output file\n");
      assert.doesNotMatch(result.stderr, /private backend detail/u);
      assert.equal(writes, 0);
      assert.equal(produced, 0);
      await assert.rejects(readFuseFile(backing, "/out"), { code: "ENOENT" });
    } finally { await shell.dispose(); }
  });
}

for (const mounted of [false, true]) {
  test(`curl preserves read-only ${mounted ? "mounted" : "direct"} native contents`, async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/out", new Uint8Array([9]));
    const destination = createReadOnlyFuseFileSystem(backing);
    const fs = mounted ? createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/scratch",core:destination,readOnly:false}]) : destination;
    let produced = 0;
    const shell = shellFor(fs, (async function* () { produced++; yield new Uint8Array([1]); })());
    try {
      const result = await shell.exec(`curl https://example.invalid/file -o ${mounted ? "/scratch/out" : "/out"}`);
      assert.equal(result.exitCode, 23);
      assert.equal(produced, 0);
      assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array([9]));
    } finally { await shell.dispose(); }
  });

  test(`curl cancellation stops ${mounted ? "mounted" : "direct"} native writes`, async () => {
    const backing = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error("stop output");
    let produced = 0;
    let appended = 0;
    let disposed = 0;
    const destination = wrapped(backing, { async write(...args) {
      const count = await backing.write!(...args);
      appended++; controller.abort(reason); return count;
    } });
    const fs = mounted ? createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/scratch",core:destination,readOnly:false}]) : destination;
    const body = (async function* () {
      produced++; yield new Uint8Array([1]);
      produced++; yield new Uint8Array([2]);
    })();
    const shell = shellFor(fs, body, { transport: async () => ({
      status: 200, statusText: "OK", headers: [], body, async dispose() { disposed++; }
    }) });
    try {
      await assert.rejects(shell.exec(`curl https://example.invalid/file -o ${mounted ? "/scratch/out" : "/out"}`, { signal: controller.signal }), error => error === reason);
      assert.equal(produced, 1);
      assert.equal(appended, 1);
      assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array([1]));
      await shell.dispose();
      assert.equal(disposed, 1);
    } finally { await shell.dispose(); }
  });
}

test("curl writes many native chunks with backpressure rather than collecting the response", async () => {
  const backing = createMemoryFuseFileSystem();
  let produced = 0;
  let appended = 0;
  const destination = wrapped(backing, { async write(...args) {
    assert.equal(produced, appended + 1);
    const count = await backing.write!(...args);
    appended++; return count;
  } });
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/scratch",core:destination,readOnly:false}]);
  const shell = shellFor(fs, (async function* () {
    for (let index = 0; index < 300; index++) {
      assert.equal(produced, appended);
      produced++;
      yield new Uint8Array([index % 256]);
    }
  })(), { limits: { maxBufferBytes: 128, maxDownloadBytes: 300 } });
  try {
    const result = await shell.exec("curl https://example.invalid/file -o /scratch/out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(appended, 300);
    assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.from({ length: 300 }, (_value, index) => index % 256));
  } finally { await shell.dispose(); }
});

test("curl download limits stop native output without replay or overconsumption", async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/scratch",core:backing,readOnly:false}]);
  let produced = 0;
  const shell = shellFor(fs, (async function* () {
    produced++; yield new Uint8Array([1, 2]);
    produced++; yield new Uint8Array([3, 4]);
    produced++; yield new Uint8Array([5, 6]);
  })(), { limits: { maxDownloadBytes: 3 } });
  try {
    const result = await shell.exec("curl https://example.invalid/file -o /scratch/out");
    assert.equal(result.exitCode, 63);
    assert.equal(result.stderr, "curl: (63) Response exceeds download byte limit\n");
    assert.equal(produced, 2);
    assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array([1, 2]));
  } finally { await shell.dispose(); }
});

test("curl does not retry failed native writes after a partial mounted write", async () => {
  const backing = createMemoryFuseFileSystem();
  let appended = 0;
  let produced = 0;
  const destination = wrapped(backing, { async write(...args) {
    if (++appended === 2) throw new FsError("EIO");
    return backing.write!(...args);
  } });
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/scratch",core:destination,readOnly:false}]);
  const shell = shellFor(fs, (async function* () {
    for (const byte of [1, 2, 3]) { produced++; yield new Uint8Array([byte]); }
  })());
  try {
    const result = await shell.exec("curl https://example.invalid/file -o /scratch/out");
    assert.equal(result.exitCode, 23);
    assert.equal(result.stderr, "curl: (23) Failed writing virtual output file: EIO: input/output error\n");
    assert.equal(appended, 2);
    assert.equal(produced, 2);
    assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array([1]));
  } finally { await shell.dispose(); }
});

test("curl cancellation during native output admission preserves the destination", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/out", new Uint8Array([9]));
  const controller = new AbortController();
  const reason = new Error("stop before fallback");
  let produced = 0;
  const fs = wrapped(backing, { async open() { controller.abort(reason); throw new FsError("ENOTSUP"); } });
  const shell = shellFor(fs, (async function* () { produced++; yield new Uint8Array([1]); })());
  try {
    await assert.rejects(shell.exec("curl https://example.invalid/file -o /out", { signal: controller.signal }), error => error === reason);
    assert.equal(produced, 0);
    assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array([9]));
  } finally { await shell.dispose(); }
});

for (const mounted of [false, true]) {
  for (const empty of [false, true]) {
    test(`curl writes exact ${empty ? "empty" : "binary"} bytes to ${mounted ? "mounted" : "direct"} native output`, async () => {
      const backing = createMemoryFuseFileSystem();
      const destination = backing;
      const fs = mounted ? createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/scratch",core:destination,readOnly:false}]) : destination;
      const target = mounted ? "/scratch/out" : "/out";
      await writeFuseFile(backing, "/out", new Uint8Array([9, 9, 9, 9]));
      const shell = shellFor(fs, (async function* () {
        if (!empty) {
          yield new Uint8Array([0, 1, 255]);
          yield new Uint8Array([128, 13, 10]);
        }
      })());
      try {
        const result = await shell.exec(`curl https://example.invalid/file -o ${target}`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
        assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array(empty ? [] : [0, 1, 255, 128, 13, 10]));
      } finally { await shell.dispose(); }
    });
  }
}
