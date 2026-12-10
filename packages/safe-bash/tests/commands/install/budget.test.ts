import { mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, type FuseFileSystem, type FuseInode, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, createQuotaFuseFileSystem } from "@poe-code/safe-fs";
import type { InvocationCleanup } from "../../../src/contracts/index.js";

import { commandRuntimeIdentity } from "../../../src/contracts/command.js";
import { installCommands } from "../../../src/commands/install/index.js";
import { Shell, ShellLimitError } from "../../../src/shell/index.js";
import { run, wrapped } from "./helpers.js";

const content = Uint8Array.of(0, 255, 128, 65);
const profileOptions = { identity: { uid: 0, gid: 0 }, securityContext: { enabled: false } };

async function fixture() {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/source", content, { mode: 0o640 });
  await setattrFusePath(backing, "/source", {atimeNs:BigInt(1000)*1000000n,mtimeNs:BigInt(2000)*1000000n});
  const native = backing;
  const requests: { flag: string | undefined; mode: number | undefined }[] = [];
  const state = { sourceClosed: 0, activeWriters: 0, writes: 0 };
  const sources = new Set<FuseInode>();
  const filesystem = wrapped(native, {
    async open(ino, options) {
      const handle = await native.open(ino, options);
      if (options?.access === "read") sources.add(ino);
      return handle;
    },
    async release(ino, handle) {
      if (sources.delete(ino)) state.sourceClosed++;
      await native.release(ino, handle);
    },
    async create(parent, name, options) {
      requests.push({ flag: options.flag, mode: options?.mode });
      return native.create!(parent, name, options);
    },
    async write(...args) {
      state.activeWriters++; state.writes++;
      try { return await native.write!(...args); }
      finally { state.activeWriters--; }
    },
  });
  return { backing, filesystem, requests, state };
}

async function optionalBytes(filesystem: FuseFileSystem, path: string): Promise<Uint8Array> {
  try { return await readFuseFile(filesystem, path); }
  catch (error) { if (error instanceof FsError && error.code === "ENOENT") return new Uint8Array(); throw error; }
}

{
  test(`install enforces actual Shell named-file output limits for native handles`, async () => {
    const { backing, filesystem, state } = await fixture();
    const shell = new Shell({ fs: filesystem, limits: { maxOutputBytes: 2 } }).use(installCommands(profileOptions));
    try {
      await assert.rejects(shell.exec("install /source /target"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
      assert.ok((await optionalBytes(backing, "/target")).length <= 2);
      assert.equal(state.sourceClosed, 1);
      assert.equal(state.activeWriters, 0);
    } finally { await shell.dispose(); }
  });

  test(`install charges exactly once and preserves wx/0600 creation for native handles`, async () => {
    const { backing, filesystem, requests, state } = await fixture();
    const shell = new Shell({ fs: filesystem, limits: { maxOutputBytes: 4 } }).use(installCommands(profileOptions));
    try {
      const result = await shell.exec("install -p /source /target");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const metadata = await statFusePath(backing, "/target");
      assert.equal(metadata.mode! & 0o7777, 0o755);
      assert.equal(metadata.atimeNs, 1000000000n);
      assert.equal(metadata.mtimeNs, 2000000000n);
      assert.deepEqual(await readFuseFile(backing, "/target"), content);
      assert.deepEqual(requests, [{ flag: "wx", mode: 0o600 }]);
      assert.equal(state.sourceClosed, 1);
      assert.equal(state.activeWriters, 0);
    } finally { await shell.dispose(); }
  });

  test(`install shares the Shell stdout ledger rather than a per-file allowance for native handles`, async () => {
    const { backing, filesystem } = await fixture();
    const shell = new Shell({ fs: filesystem, limits: { maxOutputBytes: 4 } }).use(installCommands(profileOptions));
    shell.use({ name: "install-budget-prefix", setup(host) {
      host.commands.register({ name: "prefix", runtimeIdentity: commandRuntimeIdentity, async execute(context) {
        await context.stdout.write(Uint8Array.of(80));
        return { exitCode: 0 };
      } });
    } });
    try {
      await assert.rejects(shell.exec("prefix; install /source /target"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
      assert.ok((await optionalBytes(backing, "/target")).length <= 3);
    } finally { await shell.dispose(); }
  });

  test(`install creates an empty exclusive target without spending output bytes for native handles`, async () => {
    const { backing, filesystem, requests, state } = await fixture();
    await writeFuseFile(backing, "/source", new Uint8Array());
    const shell = new Shell({ fs: filesystem, limits: { maxOutputBytes: 1 } }).use(installCommands(profileOptions));
    try {
      const result = await shell.exec("install /source /target");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await readFuseFile(backing, "/target"), new Uint8Array());
      assert.equal((await statFusePath(backing, "/target")).mode! & 0o7777, 0o755);
      assert.deepEqual(requests, [{ flag: "wx", mode: 0o600 }]);
      assert.equal(state.sourceClosed, 1);
      assert.equal(state.activeWriters, 0);
    } finally { await shell.dispose(); }
  });

  test(`install shares output admission across destination files for native handles`, async () => {
    const { backing, filesystem, state } = await fixture();
    await writeFuseFile(backing, "/other", content);
    await mkdirFusePath(backing, "/directory");
    const shell = new Shell({ fs: filesystem, limits: { maxOutputBytes: 6 } }).use(installCommands(profileOptions));
    try {
      await assert.rejects(shell.exec("install /source /other /directory"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
      assert.deepEqual(await readFuseFile(backing, "/directory/source"), content);
      assert.equal((await statFusePath(backing, "/directory/source")).mode! & 0o7777, 0o755);
      assert.deepEqual(await readFuseFile(backing, "/directory/other"), new Uint8Array());
      assert.equal((await statFusePath(backing, "/directory/other")).mode! & 0o7777, 0o600);
      assert.equal(state.activeWriters, 0);
    } finally { await shell.dispose(); }
  });
}

test("native output budget rejection retains admitted prefix and releases handles", async () => {
  const { backing, filesystem, state } = await fixture();
  const host = wrapped(filesystem, { read: (ino, handle, offset, size, options) => filesystem.read(ino, handle, offset, Math.min(size, 2), options) });
  const shell = new Shell({ fs: host, limits: { maxOutputBytes: 3 } }).use(installCommands(profileOptions));
  try {
    await assert.rejects(shell.exec("install /source /target"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    assert.deepEqual(await readFuseFile(backing, "/target"), content.subarray(0, 2));
    assert.equal((await statFusePath(backing, "/target")).mode! & 0o7777, 0o600);
    assert.equal(state.sourceClosed, 1);
    assert.equal(state.activeWriters, 0);
  } finally { await shell.dispose(); }
});

test("quota-backed native output retains exact committed prefix and preserves exclusive mode", async () => {
  const { backing } = await fixture();
  const quota = createQuotaFuseFileSystem(backing, { maxBytes: 6 });
  let closed = 0;
  const host = wrapped(quota, {
    read: (ino, handle, offset, size, options) => quota.read(ino, handle, offset, Math.min(size, 2), options),
    async release(ino, handle) { closed++; await quota.release(ino, handle); },
  });
  const result = await run(["/source", "/target"], host);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "install: error writing '/target': No space left on device\n");
  assert.deepEqual(await readFuseFile(backing, "/target"), content.subarray(0, 2));
  assert.equal((await statFusePath(backing, "/target")).mode! & 0o7777, 0o600);
  assert.equal(closed, 2);
});

test("actual Shell cancellation drains an admitted native read and writer", async () => {
  const { backing, filesystem, state } = await fixture();
  const controller = new AbortController(), reason = new Error("stop install");
  let entered!: () => void;
  const reading = new Promise<void>(resolve => { entered = resolve; });
  const host = wrapped(filesystem, { async read(ino, handle, offset, size, options) {
    if (offset === 0n) return filesystem.read(ino, handle, offset, Math.min(size, 2), options);
    return new Promise<never>((_resolve, reject) => {
      const signal = options!.signal!;
      signal.addEventListener("abort", () => { reject(signal.reason); }, { once: true });
      entered();
    });
  } });
  const shell = new Shell({ fs: host, limits: { maxOutputBytes: 4 } }).use(installCommands(profileOptions));
  try {
    const execution = shell.exec("install /source /target", { signal: controller.signal });
    const rejected = assert.rejects(execution, error => error === reason);
    await reading;
    controller.abort(reason);
    await rejected;
    assert.deepEqual(await readFuseFile(backing, "/target"), content.subarray(0, 2));
    assert.equal((await statFusePath(backing, "/target")).mode! & 0o7777, 0o600);
    assert.equal(state.sourceClosed, 1);
    assert.equal(state.activeWriters, 0);
  } finally { await shell.dispose(); }
});

test("native write failure after a committed prefix is not replayed", async () => {
  const { backing, filesystem, requests, state } = await fixture();
  let writes = 0;
  const host = wrapped(filesystem, {
    read: (ino, handle, offset, size, options) => filesystem.read(ino, handle, offset, Math.min(size, 2), options),
    async write(...args) {
      if (++writes > 1) throw new FsError("ENOSPC");
      return filesystem.write!(...args);
    },
  });
  const result = await run(["/source", "/target"], host);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "install: error writing '/target': No space left on device\n");
  assert.deepEqual(await readFuseFile(backing, "/target"), content.subarray(0, 2));
  assert.equal((await statFusePath(backing, "/target")).mode! & 0o7777, 0o600);
  assert.deepEqual(requests, [{ flag: "wx", mode: 0o600 }]);
  assert.equal(state.sourceClosed, 1);
  assert.equal(state.activeWriters, 0);
  assert.equal(writes, 2);
});

for (const registered of [false, true]) {
  test(`standalone native cancellation drains the borrowed writer; registered cleanup=${registered}`, async () => {
    const { backing, filesystem, state } = await fixture();
    const sourceIdentity = (await statFusePath(backing, "/source")).ino;
    const controller = new AbortController(), cleanups: InvocationCleanup[] = [];
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    let active = false, settled = false, cleanupSettled = false;
    let borrowed: Uint8Array | undefined;
    const host = wrapped(filesystem, { async write(ino, handle, position, data, writeOptions) {
      active = true;
      borrowed = data;
      entered();
      try {
        await gate;
        assert.deepEqual(data, content);
        return await filesystem.write!(ino, handle, position, data, writeOptions);
      } finally { active = false; }
    } });
    const execution = run(["/source", "/target"], host, {}, {
      signal: controller.signal,
      ...(registered ? { registerCleanup: (cleanup: InvocationCleanup) => { cleanups.push(cleanup); } } : {}),
    });
    void execution.then(() => { settled = true; }, () => { settled = true; });
    const rejected = assert.rejects(execution, error => error === false);
    let draining: Promise<void> | undefined;
    try {
      await started;
      controller.abort(false);
      if (registered) {
        assert.ok(cleanups.length >= 1);
        draining = Promise.allSettled(cleanups.map(cleanup => cleanup())).then(() => { cleanupSettled = true; });
      }
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(active, true);
      assert.equal(settled, false, "direct execute must not settle before its admitted writer");
      assert.deepEqual(borrowed, content);
      if (registered) assert.equal(cleanupSettled, false, "registered cleanup must join the same admitted writer as finally");
    } finally {
      release();
      await rejected;
      await draining;
    }
    assert.equal(active, false);
    assert.equal(state.sourceClosed, 1);
    assert.equal((await statFusePath(backing, "/source")).ino, sourceIdentity);
    assert.deepEqual(await readFuseFile(backing, "/source"), content);
    assert.deepEqual(await readFuseFile(backing, "/target"), new Uint8Array());
    assert.equal((await statFusePath(backing, "/target")).mode! & 0o7777, 0o600);
  });
}
