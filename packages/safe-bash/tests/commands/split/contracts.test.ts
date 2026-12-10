import { linkFusePath, mkdirFusePath, readFuseFile, readlinkFusePath, removeFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";

import { test } from "node:test";

import { FsError } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";

import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";

import { createSplitCommands } from "../../../src/commands/split/index.js";

import { chunks, files, run, wrapped } from "./helpers.js";

import { Shell } from "../../../src/shell/shell.js";

import { cloudflareWorkerLimits } from "../../../src/shell/worker-limits.js";

import { splitCommands } from "../../../src/commands/split/index.js";

test("Worker split rejects oversized suffixes on empty stdin before reading input", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, deviceView: "provided", limits: cloudflareWorkerLimits })
    .use(splitCommands());
  try {
    for (const option of ["-a 2000000", "--suffix-length=2000000"]) {
      let read = false;
      const stdin = (async function* () { read = true; yield* []; })();
      const result = await shell.exec(`split ${option}`, { stdin });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "split: split suffix length limit exceeded\n");
      assert.equal(read, false);
      assert.deepEqual(await files(fs), {});
    }
  } finally { await shell.dispose(); }
});

test("split invocation suffix ceilings preserve boundaries and tighter registration limits", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, deviceView: "provided", limits: cloudflareWorkerLimits })
    .use(splitCommands({ limits: { maxSuffixLength: 3 } }));
  try {
    const capped = await shell.exec("split -a4", { stdin: "x" });
    assert.equal(capped.exitCode, 1);
    assert.equal(capped.stderr, "split: split suffix length limit exceeded\n");
    const tighter = await shell.exec("split -a3", { stdin: "x", limits: { commandLimits: { split: { maxSuffixLength: 2 } } } });
    assert.equal(tighter.exitCode, 1);
    const boundary = await shell.exec("split -a3", { stdin: "x" });
    assert.equal(boundary.exitCode, 0, boundary.stderr);
    assert.deepEqual(await files(fs), { xaaa: "78" });
  } finally { await shell.dispose(); }
  const workerFs = createMemoryFuseFileSystem();
  const worker = new Shell({ fs: workerFs, deviceView: "provided", limits: cloudflareWorkerLimits }).use(splitCommands());
  try {
    const accepted = await worker.exec('split -a255 - ""', { stdin: "x" });
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    assert.deepEqual(await files(workerFs), { ["a".repeat(255)]: "78" });
    const rejected = await worker.exec("split -a256");
    assert.equal(rejected.exitCode, 1);
  } finally { await worker.dispose(); }
});

test("hex suffix starts are hexadecimal and counters roll over in base sixteen", async () => {
  const result = await run(["--hex-suffixes=f", "-a2", "-b1"], "abc");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await files(result.fs), { x0f: "61", x10: "62", x11: "63" });
});

test("custom record separators preserve binary bytes across reused chunks", async () => {
  for (const args of [["-t:", "-l1"], ["--separator=:", "-C3"]]) {
    const result = await run(args, chunks(Buffer.from("a:b:c:"), 1, true));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await files(result.fs), { xaa: "613a", xab: "623a", xac: "633a" });
  }
  const nul = await run(["-t", "\\0", "-l1"], Buffer.from([255, 0, 254, 0]));
  assert.equal(nul.exitCode, 0, nul.stderr);
  assert.deepEqual(await files(nul.fs), { xaa: "ff00", xab: "fe00" });
});

test("number mode distributes remainder bytes to the first chunks", async () => {
  const result = await run(["--number=3"], chunks(Buffer.from("abcdefghij"), 2, true));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await files(result.fs), { xaa: "61626364", xab: "656667", xac: "68696a" });
  for (const elide of [false, true]) {
    const empty = await run(["-n3", ...(elide ? ["-e"] : [])]);
    assert.equal(empty.exitCode, 0, empty.stderr);
    assert.deepEqual(await files(empty.fs), elide ? {} : { xaa: "", xab: "", xac: "" });
  }
});

test("invalid new options and bounded number-mode input fail without output", async () => {
  for (const args of [["-t"], ["-t::"], ["-t", "é"], ["--hex-suffixes=fg"], ["--elide-empty-files=yes"], ["-n0"], ["-n3", "-l1"]]) {
    const result = await run(args, "abc");
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.deepEqual(await files(result.fs), {});
  }
  const limited = await run(["-n3"], "abcd", { limits: { maxBufferBytes: 3 } });
  assert.equal(limited.exitCode, 1);
  assert.deepEqual(await files(limited.fs), {});
});

test("bounded settings reject invalid options without registry work", () => {
  for (const value of [0, -1, NaN, -Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createSplitCommands({ limits: { maxFiles: value } }), RangeError);
  }
  assert.deepEqual(createSplitCommands().map(command => command.name), ["split"]);
});

test("GNU size unit grammar distinguishes accepted and rejected spellings", async () => {
  for (const value of ["1g", "1t", "1p", "1e", "1z", "1y", "1r", "1q", "1B", "+K", " K", "0K"]) {
    const result = await run(["-b", value]);
    assert.equal(result.exitCode, 1, value);
    assert.match(result.stderr, /invalid number of bytes/);
  }
  for (const value of ["K", "1mB", "1miB", " +2", "1T", "1P"]) {
    const result = await run(["-b", value], "abc");
    assert.equal(result.exitCode, 0, `${value}: ${result.stderr}`);
    assert.equal(Buffer.concat(Object.values(await files(result.fs)).map(hex => Buffer.from(hex, "hex"))).toString(), "abc");
  }
});

test("binary input survives every chunk boundary and buffer reuse", async () => {
  const input = Uint8Array.from({ length: 513 }, (_, index) => index % 19 === 0 ? 10 : index % 256);
  for (const args of [["-l3"], ["-b17"], ["-C23"]]) {
    const baseline = await run(args, input);
    assert.equal(baseline.exitCode, 0);
    for (const size of [1, 2, 7, 16, 17, 23, 64, 1024]) {
      const actual = await run(args, chunks(input, size, true), { limits: { maxChunkBytes: 11 } });
      assert.equal(actual.exitCode, 0, `${args} chunk ${size}: ${actual.stderr}`);
      assert.deepEqual(await files(actual.fs), await files(baseline.fs), `${args} chunk ${size}`);
    }
  }
});

test("empty input creates no files and does not truncate existing files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xaa", Buffer.from("keep"));
  for (const args of [[], ["-b3"], ["-C3"]]) assert.equal((await run(args, "", {}, { fs })).exitCode, 0);
  assert.equal(Buffer.from(await readFuseFile(fs, "/xaa")).toString(), "keep");
});

test("empty input ignores output directories without weakening input alias guards", async () => {
  for (const named of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/xaa");
    await writeFuseFile(fs, "/input", Buffer.alloc(0));
    const empty = await run(named ? ["input"] : [], "", {}, { fs });
    assert.equal(empty.exitCode, 0, empty.stderr);
    assert.equal((await statFusePath(fs, "/xaa")).type, "directory");
    if (named) await writeFuseFile(fs, "/input", Buffer.from("a"));
    const nonempty = await run(named ? ["input"] : [], "a", {}, { fs });
    assert.equal(nonempty.exitCode, 1);
    assert.match(nonempty.stderr, /illegal operation on a directory/);
  }
});

test("suffix exhaustion retains successful outputs and leaves next name alone", async () => {
  for (const args of [["-a1", "-db1"], ["--numeric-suffixes=98", "-b1"]]) {
    const result = await run(args, "abcdefghijkl");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output file suffixes exhausted/);
    const expectedCount = args[0] === "-a1" ? 10 : 2;
    assert.equal(Object.keys(await files(result.fs)).length, expectedCount);
  }
});

test("suffix width and file limits preserve earlier files", async () => {
  const capped = await run(["-db1"], "x".repeat(91), { limits: { maxSuffixLength: 2 } });
  assert.equal(capped.exitCode, 1);
  assert.match(capped.stderr, /suffix length limit/);
  assert.equal(Object.keys(await files(capped.fs)).length, 90);
  const count = await run(["-b1"], "abcd", { limits: { maxFiles: 2 } });
  assert.equal(count.exitCode, 1);
  assert.match(count.stderr, /file limit/);
  assert.deepEqual(await files(count.fs), { xaa: "61", xab: "62" });
});

test("output limit leaves completed files and the actual partial current file", async () => {
  const result = await run(["-b3"], chunks(Buffer.from("abcdefghi"), 1), { limits: { maxOutputBytes: 5 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /output limit/);
  assert.deepEqual(await files(result.fs), { xaa: "616263", xab: "6465" });
});

test("input and work limits preserve partial output without reading indefinitely", async () => {
  const capped = await run(["-b4"], chunks(Buffer.from("abcdefghi"), 1), { limits: { maxInputBytes: 5 } });
  assert.equal(capped.exitCode, 1);
  assert.deepEqual(await files(capped.fs), { xaa: "61626364", xab: "65" });
  let pulled = 0;
  const input = (async function* () { while (true) { pulled++; yield new Uint8Array(); } })();
  const empty = await run([], input, { limits: { maxSteps: 10 } });
  assert.equal(empty.exitCode, 1);
  assert.equal(pulled, 10);
  assert.deepEqual(await files(empty.fs), {});
});

test("argument, line-bytes window and numeric limits fail before effects", async () => {
  for (const [args, options] of [
    [["-C9"], { limits: { maxBufferBytes: 8 } }],
    [["-b2"], { limits: { maxArgumentBytes: 2 } }],
    [["-a129"], { limits: { maxSuffixLength: 128 } }], [["-b9007199254740992.5"], {}], [["--numeric-suffixes=100"], {}],
    [["-l1", "-b2"], {}], [["--additional-suffix=/bad"], {}], [["--filter=anything"], {}],
  ] as const) {
    const result = await run(args, "abc", options);
    assert.equal(result.exitCode, 1, String(args));
    assert.deepEqual(await files(result.fs), {});
  }
});

test("read failure preserves current streaming bytes", async () => {
  const source = (async function* () { yield Buffer.from("ab"); throw new FsError("EIO", { path: "/source" }); })();
  const result = await run(["-b4"], source);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "split: input/output error '/source'\n");
  assert.deepEqual(await files(result.fs), { xaa: "6162" });
});

test("later output alias to input retains earlier completed output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("abcdef"));
  await linkFusePath(fs, "/input", "/xab");
  const result = await run(["-b2", "input"], "", {}, { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /would overwrite input/);
  assert.equal(Buffer.from(await readFuseFile(fs, "/xaa")).toString(), "ab");
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "abcdef");
});

test("output aliases earlier output cannot silently erase successful segment", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xaa", Buffer.from("ORIGINAL"));
  await linkFusePath(fs, "/xaa", "/xab");
  const result = await run(["-b2"], "abcdef", {}, { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /aliases an earlier output/);
  assert.equal(Buffer.from(await readFuseFile(fs, "/xaa")).toString(), "ab");
  assert.equal(Buffer.from(await readFuseFile(fs, "/xab")).toString(), "ab");
});

test("ordinary existing symlink output overwrites its distinct target", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("abcdef"));
  await writeFuseFile(fs, "/target", Buffer.from("ORIGINAL"));
  await symlinkFusePath(fs, "/target", "/xaa");
  const result = await run(["-b3", "input"], "", {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readlinkFusePath(fs, "/xaa"), "/target");
  assert.equal(Buffer.from(await readFuseFile(fs, "/target")).toString(), "abc");
});

test("dangling output symlink preserves link and creates target", async () => {
  const fs = createMemoryFuseFileSystem();
  await symlinkFusePath(fs, "/missing", "/xaa");
  const result = await run(["-b2"], "abc", {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readlinkFusePath(fs, "/xaa"), "/missing");
  assert.equal(Buffer.from(await readFuseFile(fs, "/missing")).toString(), "ab");
  assert.equal(Buffer.from(await readFuseFile(fs, "/xab")).toString(), "c");
});

test("cancellation preserves exact errno-shaped reason and partial output", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new FsError("ENOENT", { message: "abort reason is not a missing file" });
  const source = (async function* () {
    yield Buffer.from("abc");
    controller.abort(reason);
    yield Buffer.from("def");
  })();
  await assert.rejects(run(["-b6"], source, {}, { fs, signal: controller.signal }), error => error === reason);
  assert.deepEqual(await files(fs), { xaa: "616263" });
});

test("aborted invocation never acquires input", async () => {
  const reason = { exact: true };
  const controller = new AbortController();
  controller.abort(reason);
  const input = (async function* () { throw new Error("not allowed"); yield Buffer.alloc(0); })();
  await assert.rejects(run([], input, {}, { signal: controller.signal }), error => error === reason);
});

test("CPU scanning yields for scheduled cancellation on a large line", async t => {
  let elapsed = 0;
  t.mock.method(globalThis.performance, "now", () => elapsed += 20);
  const controller = new AbortController();
  const reason = new Error("timer abort");
  const fs = createMemoryFuseFileSystem();
  const operation = run(["-l1"], Buffer.alloc(8 * 1024 * 1024, 65), {}, { fs, signal: controller.signal });
  const timer = setImmediate(() => controller.abort(reason));
  try { await assert.rejects(operation, error => error === reason); } finally { clearImmediate(timer); }
  const entries = await files(fs);
  if (entries.xaa) assert.ok(entries.xaa.length < 16 * 1024 * 1024);
});

for (const alias of ["literal", "symlink", "hardlink"]) test(`same retained input via ${alias} is rejected before acquisition`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = alias === "literal" ? "/xaa" : "/input";
  await writeFuseFile(fs, input, Buffer.from("ORIGINAL"));
  if (alias === "symlink") await symlinkFusePath(fs, input, "/xaa");
  if (alias === "hardlink") await linkFusePath(fs, input, "/xaa");
  let acquired = false;
  const observed = wrapped(fs, { async open() { acquired = true; throw new Error("must not read aliased input"); } });
  const result = await run(["-b2", input], "", {}, { fs: observed });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /would overwrite input/);
  assert.equal(acquired, false);
  assert.equal(Buffer.from(await readFuseFile(fs, input)).toString(), "ORIGINAL");
});

test("typed disk-full failure retains earlier files and partial overwritten file", async () => {
  const fs = createMemoryFuseFileSystem(), core = fs;
  await writeFuseFile(fs, "/xab", Buffer.from("PREEXISTING"));
  const entry = await core.lookup(core.root, Buffer.from("xab"));
  const limited = wrapped(fs, { async write(...args) {
    if (args[0] !== entry.ino) return core.write!(...args);
    await core.write!(args[0], args[1], args[2], args[3].subarray(0, 1), args[4]);
    throw new FsError("ENOSPC", { path: "/xab", syscall: "write" });
  } });
  try {
    const result = await run(["-b3"], "abcdefghi", {}, { fs: limited });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "split: no space left on device, write '/xab'\n");
    assert.deepEqual(await files(fs), { xaa: "616263", xab: "64" });
  } finally { await core.forget(entry.ino, 1); }
});

test("exclusive missing-output race never truncates raced file", async () => {
  const fs = createMemoryFuseFileSystem(), core = fs;
  const racing = wrapped(fs, { async create(...args) {
    assert.equal(args[2].flag, "wx");
    await writeFuseFile(fs, "/xaa", Buffer.from("RACED"));
    return core.create!(...args);
  } });
  assert.equal((await run(["-b2"], "abc", {}, { fs: racing })).exitCode, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/xaa")).toString(), "RACED");
});

test("display metadata cannot conceal input alias or fabricate an output alias", async () => {
  for (const aliases of [false, true]) {
    const fs = createMemoryFuseFileSystem(), core = fs;
    await writeFuseFile(fs, "/input", Buffer.from("abcdef"));
    if (aliases) await linkFusePath(fs, "/input", "/xaa"); else await writeFuseFile(fs, "/xaa", Buffer.from("OLD"));
    const view = wrapped(fs, { async lookup(...args) {
      const entry = await core.lookup(...args);
      return { ...entry, attr: { ...entry.attr, dev: 1n, ino: 1n } };
    } });
    const result = await run(["-b3", "input"], "", {}, { fs: view });
    assert.equal(result.exitCode, aliases ? 1 : 0);
    assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "abcdef");
  }
});

test("readonly, missing parent, directory, invalid path and denial preserve effects", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  for (const [args, backend, message] of [
    [["-b2"], createReadOnlyFuseFileSystem(fs), /read-only file system/],
    [["-b2", "-", "missing/part"], fs, /no such file or directory/],
    [["-b2", "dir"], fs, /illegal operation on a directory/],
    [["-b2", "-", "bad\0"], fs, /without NUL/],
    [["-b2"], wrapped(fs, { async create() { throw new FsError("EACCES"); } }), /permission denied/],
  ] as const) {
    const result = await run(args, "abc", {}, { fs: backend });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, message);
    assert.deepEqual(await files(fs), {});
  }
});

test("native reads receive the chunk cap and cumulative input ceiling", async () => {
  const fs = createMemoryFuseFileSystem(), core = fs;
  await writeFuseFile(fs, "/input", Buffer.from("abcdef"));
  let maximum = 0;
  const view = wrapped(fs, { async read(...args) { maximum = Math.max(maximum, args[3]); return core.read(...args); } });
  const result = await run(["-b2", "input"], "", { limits: { maxChunkBytes: 3, maxInputBytes: 3 } }, { fs: view });
  assert.equal(maximum, 3);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /split input limit exceeded/);
});

test("native writer applies backpressure and owns yielded buffers", async () => {
  const fs = createMemoryFuseFileSystem(), core = fs;
  let produced = 0, consumed = 0;
  const input = (async function* () {
    const buffer = new Uint8Array(2);
    for (const value of [1, 2, 3, 4]) {
      assert.ok(produced <= consumed + 1);
      buffer.fill(value); produced++; yield buffer;
    }
    buffer.fill(99);
  })();
  const observed: Uint8Array[] = [];
  const slow = wrapped(fs, { async write(...args) {
    await new Promise<void>(resolve => setImmediate(resolve));
    observed.push(args[3]); consumed++;
    return core.write!(...args);
  } });
  assert.equal((await run(["-b4"], input, {}, { fs: slow })).exitCode, 0);
  assert.deepEqual(observed.map(chunk => [...chunk]), [[1, 1], [2, 2], [3, 3], [4, 4]]);
  assert.deepEqual(await files(fs), { xaa: "01010202", xab: "03030404" });
});

test("large incoming chunks stay bounded without whole-file buffering", async () => {
  const fs = createMemoryFuseFileSystem(), core = fs;
  const input = Buffer.alloc(2 * 1024 * 1024 + 7, 255);
  let maximum = 0, count = 0;
  const view = wrapped(fs, { async write(...args) { maximum = Math.max(maximum, args[3].length); count++; return core.write!(...args); } });
  const result = await run(["-b1M"], input, { limits: { maxChunkBytes: 4096, maxBufferBytes: 8 } }, { fs: view });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(maximum, 4096); assert.ok(count > 500);
  assert.deepEqual(Buffer.concat(await Promise.all(["xaa", "xab", "xac"].map(name => readFuseFile(fs, `/${name}`)))), input);
});

test("cancellation drains an admitted native write before releasing its handle", async () => {
  const fs = createMemoryFuseFileSystem(), core = fs;
  const controller = new AbortController(), reason = new FsError("EACCES");
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  let settled = false, released = 0;
  const view = wrapped(fs, {
    async write(...args) { enter(); await held; return core.write!(...args); },
    async release(...args) { released++; await core.release(...args); },
  });
  const result = run(["-b2"], "abc", {}, { fs: view, signal: controller.signal });
  const rejected = assert.rejects(result, error => error === reason);
  void result.then(() => { settled = true; }, () => { settled = true; });
  await entered; controller.abort(reason);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, false); assert.equal(released, 0);
  release(); await rejected; assert.equal(released, 1);
});

test("replacement at output open cannot redirect truncation into the input", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("abcd"));
  await writeFuseFile(fs, "/xaa", Buffer.from("OLD"));
  await linkFusePath(fs, "/xaa", "/retained-output");
  let replaced = false;
  const observed = wrapped(fs, { async open(ino, options) {
    if (options?.access === "write" && !replaced) {
      replaced = true;
      await removeFusePath(fs, "/xaa");
      await linkFusePath(fs, "/input", "/xaa");
    }
    return fs.open(ino, options);
  } });
  const result = await run(["-b2", "input"], "", {}, { fs: observed });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "abcd");
  assert.equal(Buffer.from(await readFuseFile(fs, "/xaa")).toString(), "abcd");
  assert.equal(Buffer.from(await readFuseFile(fs, "/retained-output")).toString(), "ab");
  assert.equal(Buffer.from(await readFuseFile(fs, "/xab")).toString(), "cd");
});
