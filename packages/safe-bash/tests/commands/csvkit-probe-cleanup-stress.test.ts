import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import test from "node:test";
import assert from "node:assert/strict";
import { utf8Codec } from "safe-bash-command-csvkit";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";
import { FsError } from "../../src/contracts/index.js";
import { MockS3Client, createS3FuseFileSystem } from "../../src/fs/s3/index.js";
import { createWebDavFuseFileSystem } from "../../src/fs/webdav/index.js";
import { MockDav } from "../fs/webdav/mock.js";

const bindings = {
  codecs: [utf8Codec],
  locale: { profile: "C", timezone: "UTC", formatNumber: () => { throw new Error("unqualified locale"); } },
  clock: { now: () => 0 },
  terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 }
};
const command = "csvlook -I -y 0 -H --max-rows 0 /input.csv";

for (const backend of ["s3", "webdav"] as const) test(`csvlook zero-row named probe on ${backend} opens and releases a native reader without reading contents`, async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const dav = new MockDav();
  const fs = backend === "s3"
    ? createS3FuseFileSystem({ bucket: "bucket", transport: client })
    : createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: dav.fetch });
  await writeFuseFile(fs, "/changed table.csv", new TextEncoder().encode("ChangedGamma,12\r\nChangedDelta,14\r\n"));
  const core = fs;
  let probes = 0, releases = 0;
  const native = {
    ...core,
    async open(...args: Parameters<typeof core.open>) {
      assert.equal(args[1]?.access, "read");
      probes++;
      return core.open(...args);
    },
    async read() { assert.fail("zero-row probe must not read file contents"); },
    async release(...args: Parameters<typeof core.release>) { releases++; await core.release(...args); }
  };
  const shell = new Shell({ fs: native }).use(csvkitCommands(bindings));
  try {
    const result = await shell.exec('csvlook --snifflimit 0 --no-inference --max-rows 0 --no-header-row "changed table.csv"');
    assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { status: 0, stdout: "||\n|  |\n", stderr: "" });
    assert.equal(probes, 1);
    assert.equal(releases, 1);
    const missing = await shell.exec(command);
    assert.equal(missing.exitCode, 1);
    assert.match(missing.stderr, /FileNotFoundError/);
    const directory = await shell.exec("csvlook -I -y 0 -H --max-rows 0 /");
    assert.equal(directory.exitCode, 1);
    assert.match(directory.stderr, /IsADirectoryError/);
  } finally { await shell.dispose(); }
});

for (const synchronous of [false, true]) test(`csvlook probe ${synchronous ? "synchronous" : "asynchronous"} close failure is reported once without rejecting shell.exec`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.csv", new TextEncoder().encode("a\nx\n"));
  const core = fs;
  let closes = 0;
  const native = {
    ...core,
    release(...args: Parameters<typeof core.release>) {
      closes++;
      const failure = new FsError("EACCES", { path: "/input.csv" });
      if (synchronous) throw failure;
      return core.release(...args).then(() => { throw failure; });
    },
    async read() { assert.fail("zero-row probe must not read file contents"); }
  };
  const shell = new Shell({ fs: native }).use(csvkitCommands(bindings));
  try {
    const result = await shell.exec(command, {
      stdin: { async *[Symbol.asyncIterator]() { assert.fail("named probe must not acquire borrowed stdin"); yield new Uint8Array(); } }
    });
    assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      status: 1, stdout: "", stderr: "PermissionError: [Errno 13] Permission denied: '/input.csv'\n"
    });
    assert.equal(closes, 1);
    assert.equal((await shell.exec("csvcut --version")).exitCode, 0);
  } finally { await shell.dispose(); }
  assert.equal(closes, 1, "disposal must not retry failed close");
});

test("csvlook reports denied native reader admission without content reads or unmatched releases", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.csv", new TextEncoder().encode("a\nx\n"));
  let closes = 0;
  const native = {
    ...fs,
    async open() { throw new FsError("EACCES", { path: "/input.csv" }); },
    async read() { assert.fail("failed admission must not read contents"); },
    async release() { closes++; }
  };
  const shell = new Shell({ fs: native }).use(csvkitCommands(bindings));
  try {
    const result = await shell.exec(command);
    assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      status: 1, stdout: "", stderr: "PermissionError: [Errno 13] Permission denied: '/input.csv'\n"
    });
    assert.equal(closes, 0);
  } finally { await shell.dispose(); }
  assert.equal(closes, 0);
});

test("csvlook cancellation drains a pending native open and releases its handle once", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.csv", new TextEncoder().encode("a\nx\n"));
  let announce!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { announce = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  let closes = 0;
  const core = fs;
  const native = {
    ...core,
    async open(...args: Parameters<typeof core.open>) {
      const handle = await core.open(...args);
      const signal = args[1]?.signal;
      signal?.addEventListener("abort", release, { once: true });
      announce();
      try { await pending; return handle; }
      finally { signal?.removeEventListener("abort", release); }
    },
    async release(...args: Parameters<typeof core.release>) { closes++; await core.release(...args); }
  };
  const shell = new Shell({ fs: native }).use(csvkitCommands(bindings));
  const caller = new AbortController();
  const reason = new Error("cancel bounded probe");
  const execution = assert.rejects(shell.exec(command, { signal: caller.signal }), failure => failure === reason);
  try {
    await started;
    caller.abort(reason);
    await execution;
    assert.equal(closes, 1);
  } finally { release(); await execution; await shell.dispose(); }
  assert.equal(closes, 1);
});

test("csvlook refuses an unsupported native open without falling back to access or reads", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.csv", new Uint8Array());
  let probes = 0;
  const core = fs;
  const native = {
    ...core,
    async open() { probes++; throw new FsError("ENOTSUP"); },
    async access(...args: Parameters<typeof core.access>) {
      assert.equal(args[1], 1, "only directory traversal may use access");
      await core.access(...args);
    },
    async read() { assert.fail("refused probe must not read contents"); }
  };
  const shell = new Shell({ fs: native }).use(csvkitCommands(bindings));
  try {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /not supported/i);
    assert.equal(probes, 1);
  } finally { await shell.dispose(); }
});

test("csvlook cancellation drains an admitted probe and its failed close before public settlement", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.csv", new TextEncoder().encode("a\nx\n"));
  const core = fs;
  let announceOpen!: () => void, releaseOpen!: () => void;
  const opening = new Promise<void>(resolve => { releaseOpen = resolve; });
  const opened = new Promise<void>(resolve => { announceOpen = resolve; });
  let announceClose!: () => void, releaseClose!: () => void;
  const closing = new Promise<void>(resolve => { releaseClose = resolve; });
  const closeStarted = new Promise<void>(resolve => { announceClose = resolve; });
  let closes = 0;
  const closeFailure = new Error("secondary canceled probe close failure");
  const native = {
    ...core,
    async open(...args: Parameters<typeof core.open>) {
      const handle = await core.open(...args);
      announceOpen();
      await opening;
      return handle;
    },
    async release(...args: Parameters<typeof core.release>) {
      closes++;
      announceClose();
      await closing;
      await core.release(...args);
      throw closeFailure;
    }
  };
  const shell = new Shell({ fs: native }).use(csvkitCommands(bindings));
  const caller = new AbortController();
  const reason = new Error("cancel admitted probe");
  let settled = false;
  const execution = shell.exec(command, { signal: caller.signal });
  const rejection = assert.rejects(execution, failure => failure === reason).then(() => { settled = true; });
  try {
    await opened;
    caller.abort(reason);
    await new Promise<void>(resolve => { setImmediate(resolve); });
    assert.equal(settled, false, "pending cooperative open remains enrolled");
    releaseOpen();
    await closeStarted;
    await new Promise<void>(resolve => { setImmediate(resolve); });
    assert.equal(settled, false, "admitted descriptor close remains enrolled");
    releaseClose();
    await rejection;
    assert.equal(closes, 1);
  } finally {
    releaseOpen(); releaseClose(); await rejection;
    // Native destruction reports cleanup failures suppressed by caller cancellation.
    await assert.rejects(shell.dispose(), failure => failure === closeFailure);
  }
  assert.equal(closes, 1, "disposal does not repeat canceled close");
});
