import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { FsError, type ByteSource, type FuseFileSystem } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createStreamInspectionCommands } from "../../../src/commands/stream-inspection/index.js";
import { deferred, fixture, runFixture, type Name } from "./helpers.js";

const names: readonly Name[] = ["tac", "expand", "fold", "strings"];

test("tac: regex separators search right to left and preserve record bytes", async () => {
  for (const args of [["-r", "-s", ":+"], ["--regex", "--separator=:+"]]) {
    const result = await runFixture(fixture("regex", "tac", args, "a:b::c\n"));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "c\n:b:a:");
  }
  const before = await runFixture(fixture("regex-before", "tac", ["-brs", ":+"], "a:b::c\n"));
  assert.equal(before.exitCode, 0, before.stderr);
  assert.equal(before.stdout, ":c\n::ba");
  for (const [pattern, input, expected] of [
    ["[,:]+", "a,b::c", "c:b:a,"],
    ["\\(:\\|;\\)+", "a:b;;c", "c;b;a:"],
    ["\\+", "a+b+c", "cb+a+"],
    ["aba", "ababaX", "Xababa"],
    [":", "abc", "abc"],
  ]) {
    const result = await runFixture(fixture("regex-syntax", "tac", ["-rs", pattern!], input!));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
  const binary = await runFixture(fixture("regex-bytes", "tac", ["-rs", ":+"], Buffer.from([255, 58, 0, 58, 128])));
  assert.equal(binary.exitCode, 0, binary.stderr);
  assert.equal(binary.stdoutHex, "80003aff3a");
  const invalid = await runFixture(fixture("regex-invalid", "tac", ["-rs", "["], "abc"));
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /regular expression|Unmatched/u);
  const bounded = await runFixture(fixture("regex-limit", "tac", ["-rs", ":+"], "a:b::c"), { limits: { maxSteps: 20 } });
  assert.equal(bounded.exitCode, 1);
  assert.match(bounded.stderr, /limit/u);
});
function proxyFs(base: FuseFileSystem, methods: Partial<FuseFileSystem>): FuseFileSystem {
  return { ...base, ...methods };
}

for (const name of names) {
  test(`${name}: owns reused input chunks and retained sink buffers`, async () => {
    const chunk = Buffer.from("abcd");
    const stdin = (async function* () { yield chunk; chunk.fill(120); yield Buffer.from("efgh\n"); })();
    const retained: Uint8Array[] = [];
    const result = await runFixture(fixture("ownership", name, [], ""), {}, { stdin, stdout: { async write(bytes) { retained.push(bytes); } } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.concat(retained).toString(), "abcdefgh\n");
    assert.equal(chunk.toString(), "xxxx");
  });

  test(`${name}: cancellation identity during pending reads and late rejection`, async () => {
    const started = deferred(), controller = new AbortController();
    const reason = new FsError("ENOENT", { message: "cancel pending read" });
    let rejectRead!: (reason: Error) => void, closed = false;
    const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
      next() { started.resolve(); return new Promise((_resolve, reject) => { rejectRead = reject; }); },
      async return() { closed = true; return { done: true, value: undefined }; },
    }; } };
    const running = runFixture(fixture("pending", name, [], ""), {}, { stdin, signal: controller.signal });
    const check = assert.rejects(running, error => error === reason);
    await started.promise; controller.abort(reason); await check;
    rejectRead(new Error("late host read rejection"));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(closed, true);
  });

  test(`${name}: awaits a blocked write and cancels without late rejection leakage`, async () => {
    const blocked = deferred(), controller = new AbortController();
    const reason = new FsError("EACCES", { message: "cancel pending write" });
    let rejectWrite!: (reason: Error) => void, reads = 0;
    const stdin = (async function* () { for (let index = 0; index < 3; index++) { reads++; yield Buffer.from("abcd\n"); } })();
    const running = runFixture(fixture("write", name, [], ""), {}, { stdin, signal: controller.signal, stdout: { write() {
      blocked.resolve(); return new Promise((_resolve, reject) => { rejectWrite = reject; });
    } } });
    const check = assert.rejects(running, error => error === reason);
    await blocked.promise;
    assert.equal(reads, name === "tac" ? 3 : 1);
    controller.abort(reason); await check;
    rejectWrite(new Error("late host sink rejection"));
    await new Promise<void>(resolve => setImmediate(resolve));
  });

  test(`${name}: empty producers yield to cancellation and finite step quotas`, async () => {
    const controller = new AbortController(), reason = new Error("stop empty producer");
    const empty = () => (async function* () { while (true) yield new Uint8Array(); })();
    const running = runFixture(fixture("empty", name, [], ""), {}, { stdin: empty(), signal: controller.signal });
    const check = assert.rejects(running, error => error === reason);
    const timer = setTimeout(() => controller.abort(reason), 10);
    try { await check; } finally { clearTimeout(timer); }
    const bounded = await runFixture(fixture("empty-quota", name, [], ""), { limits: { maxSteps: 12 } }, { stdin: empty() });
    assert.equal(bounded.exitCode, 1); assert.match(bounded.stderr, /step limit exceeded/u);
  });

  test(`${name}: missing/directory operands fail, later valid file still runs`, async () => {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/work/directory", { recursive: true });
    await writeFuseFile(fs, "/work/valid", Buffer.from("abcd\n"));
    const result = await runFixture(fixture("operands", name, ["missing", "directory", "valid"], ""), {}, { fs });
    assert.equal(result.exitCode, 1); assert.equal(result.stdout, "abcd\n");
    assert.match(result.stderr, /ENOENT.*missing/u); assert.match(result.stderr, /EISDIR.*directory/u);
    assert.equal((await readFuseDirectory(fs, "/work")).length, 2);
  });

  test(`${name}: input/output/chunk quotas aggregate across operands`, async () => {
    const specimen = fixture("aggregate", name, ["first", "second"], "", { first: "616263640a", second: "656667680a" });
    for (const [label, limits] of [["input", { maxInputBytes: 9 }], ["output", { maxOutputBytes: 9 }]] as const) {
      const result = await runFixture(specimen, { limits });
      assert.equal(result.exitCode, 1); assert.match(result.stderr, new RegExp(`${label} limit exceeded`));
      assert.ok(result.stdout.startsWith("abcd\n"));
    }
  });

  test(`${name}: argument and operand limits preflight before any file access`, async () => {
    let touched = false;
    const fs = proxyFs(createMemoryFuseFileSystem(), { async lookup() { touched = true; throw new Error("unexpected read"); } });
    for (const limits of [{ maxFiles: 1 }, { maxArgumentBytes: 1 }]) {
      const result = await runFixture(fixture("preflight", name, ["left", "right"], ""), { limits }, { fs });
      assert.equal(result.exitCode, 1); assert.match(result.stderr, /(?:file|argument) limit exceeded/u);
    }
    assert.equal(touched, false);
  });

  test(`${name}: invalid options and values are diagnosed before reading`, async () => {
    const invalid = name === "tac" ? [["-z"], ["-s"], ["--before=yes"]]
      : name === "expand" ? [["-t0"], ["-t", "4,3"], ["-t", "+4,8"], ["-t", "4\n8"], ["--tabs"]]
      : name === "fold" ? [["-w0"], ["-w", "NaN"], ["--width"], ["-q"]]
      : [["-n0"], ["-tq"], ["--radix"], ["-T"]];
    for (const args of invalid) {
      const result = await runFixture(fixture("invalid", name, args, "abcd\n"));
      assert.equal(result.exitCode, 1); assert.equal(result.stdout, ""); assert.ok(result.stderr.startsWith(`${name}: `));
    }
  });
}

test("record retention is bounded for reversal, folding and printable runs", async () => {
  for (const name of ["tac", "fold", "strings"] as const) {
    const result = await runFixture(fixture("record", name, [], "abcd"), { limits: { maxRecordBytes: 3 } });
    assert.equal(result.exitCode, 1); assert.match(result.stderr, /record limit exceeded/u);
  }
});

test("zero/noninteger/nonfinite limits rejected at construction", () => {
  for (const value of [0, -1, 1.2, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createStreamInspectionCommands({ limits: { maxSteps: value } }), RangeError);
  }
});

test("native reads receive signal and bounded byte counts", async () => {
  const base = createMemoryFuseFileSystem();
  await mkdirFusePath(base, "/work");
  await writeFuseFile(base, "/work/file", Buffer.from("616263640a", "hex"));
  let seenSignal: AbortSignal | undefined, maximum: number | undefined;
  const caller = new AbortController();
  let releases = 0;
  const fs = proxyFs(base, { async read(...args) {
    seenSignal = args[4]?.signal;
    assert.equal(seenSignal?.aborted, false);
    maximum ??= args[3];
    return base.read(...args);
  }, async release(...args) { releases++; await base.release(...args); } });
  const result = await runFixture(fixture("bounded", "tac", ["file"], ""), { limits: { maxChunkBytes: 8 } }, { fs, signal: caller.signal });
  assert.equal(result.stdout, "abcd\n"); assert.equal(maximum, 8); assert.equal(seenSignal?.aborted, true);
  assert.equal(releases, 1);
  assert.equal(caller.signal.aborted, false);
});

test("owned VFS signal aborts on downstream failure without aborting caller", async () => {
  const base = createMemoryFuseFileSystem(), caller = new AbortController();
  await mkdirFusePath(base, "/work");
  await writeFuseFile(base, "/work/file", Buffer.from("616263640a", "hex"));
  let seenSignal: AbortSignal | undefined, closed = false;
  const fs = proxyFs(base, {
    async read(...args) { seenSignal = args[4]?.signal; return base.read(...args); },
    async release(...args) { closed = true; return base.release(...args); },
  });
  const result = await runFixture(fixture("downstream", "fold", ["file"], ""), {}, {
    fs, signal: caller.signal, stdout: { async write() { throw new FsError("EPIPE", { message: "sink closed" }); } },
  });
  assert.equal(result.exitCode, 141); assert.equal(result.stderr, "");
  assert.equal(seenSignal?.aborted, true); assert.equal(caller.signal.aborted, false); assert.equal(closed, true);
});

test("strings flags select raw scan, labels and radix without treating '-' as stdin operand", async () => {
  const specimen = fixture("labels", "strings", ["-af", "-n2", "-tx", "-", "data"], "LEAK", { data: "006162096364006566" });
  const result = await runFixture(specimen);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "data:       1 ab\tcd\ndata:       7 ef\n");
  const stdin = await runFixture(fixture("stdin-label", "strings", ["--print-file-name", "--radix=o", "--bytes=2"], "\0ab"));
  assert.equal(stdin.stdout, "{standard input}:       1 ab\n");
});

test("UTF8 locale does not decode or reject byte-preserving input", async () => {
  const bytes = Buffer.from([195, 169, 255, 128, 0, 10]);
  for (const name of ["tac", "expand", "fold"] as const) {
    const result = await runFixture(fixture("unicode-policy", name, [], bytes), {}, { env: { LC_ALL: "en_US.UTF-8" } }, 1);
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdoutHex, bytes.toString("hex"));
  }
});

test("pending native lookup and read drain before exact cancellation settles", async () => {
  for (const operation of ["lookup", "read"] as const) {
    const base = createMemoryFuseFileSystem(), started = deferred(), controller = new AbortController();
    await mkdirFusePath(base, "/work");
    await writeFuseFile(base, "/work/file", Buffer.from("616263640a", "hex"));
    const reason = new Error(`cancel ${operation}`);
    let rejectHost!: (error: Error) => void, signal: AbortSignal | undefined;
    const fs = proxyFs(base, operation === "lookup" ? {
      lookup(_ino, _name, options) { signal = options?.signal; started.resolve(); return new Promise((_resolve, reject) => { rejectHost = reject; }); },
    } : {
      read(_ino, _fh, _position, _maximum, options) { signal = options?.signal; started.resolve(); return new Promise((_resolve, reject) => { rejectHost = reject; }); },
    });
    const running = runFixture(fixture("blocked-vfs", "tac", ["file"], ""), {}, { fs, signal: controller.signal });
    let settled = false;
    void running.then(() => { settled = true; }, () => { settled = true; });
    await started.promise; controller.abort(reason);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(signal?.aborted, true);
    assert.equal(settled, false);
    rejectHost(new Error("late VFS rejection"));
    await assert.rejects(running, error => error === reason);
  }
});

test("stream failure retains completed output, diagnostic path and later operand", async () => {
  const base = createMemoryFuseFileSystem();
  await mkdirFusePath(base, "/work");
  await writeFuseFile(base, "/work/broken", Buffer.from("00", "hex"));
  await writeFuseFile(base, "/work/valid", Buffer.from("6c617465720a", "hex"));
  let broken: import("@poe-code/safe-fs/runtime-core").FuseInode | undefined;
  const fs = proxyFs(base, {
    async lookup(...args) {
      const entry = await base.lookup(...args);
      if (Buffer.from(args[1]).toString() === "broken") broken = entry.ino;
      return entry;
    },
    async read(...args) {
      if (args[0] !== broken) return base.read(...args);
      if (args[2] === 0n) return Buffer.from("first\n");
      throw new FsError("EIO", { path: "/work/broken", message: "read failed: /work/broken" });
    },
  });
  const result = await runFixture(fixture("read-error", "fold", ["broken", "valid"], ""), {}, { fs });
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, "first\nlater\n"); assert.match(result.stderr, /read failed: \/work\/broken/u);
});

test("large binary records and transforms are stable across chunk boundaries", async () => {
  const payload = Buffer.concat([Buffer.alloc(17001, 255), Buffer.from("é\0Z")]);
  const examples = [
    { name: "tac", args: ["-s", "::"], input: Buffer.concat([payload, Buffer.from("::last::")]), expected: Buffer.concat([Buffer.from("last::"), payload, Buffer.from("::")]) },
    { name: "expand", args: ["-t4"], input: Buffer.from("a\t".repeat(12000)), expected: Buffer.from("a   ".repeat(12000)) },
    { name: "fold", args: ["-bw127"], input: Buffer.alloc(33021, 255), expected: Buffer.concat([...Array.from({ length: 260 }, () => Buffer.concat([Buffer.alloc(127, 255), Buffer.from("\n")])), Buffer.alloc(1, 255)]) },
    { name: "strings", args: [], input: Buffer.from("A".repeat(33001) + "\0"), expected: Buffer.from("A".repeat(33001) + "\n") },
  ] as const;
  for (const example of examples) {
    const specimen = fixture("large", example.name, example.args, example.input);
    for (const chunkSize of [1, 8191]) {
      const result = await runFixture(specimen, {}, {}, chunkSize);
      assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdoutHex, example.expected.toString("hex"));
    }
  }
});

for (const name of names) {
  test(`${name}: CPU-heavy nonempty scans yield to caller cancellation`, async () => {
    const controller = new AbortController(), reason = new Error("interrupt scan");
    const running = runFixture(fixture("scan", name, [], Buffer.alloc(200000, 65)), {}, { signal: controller.signal }, 200000);
    const check = assert.rejects(running, error => error === reason);
    // Queue cancellation for the next host turn, without a timer deadline race.
    const immediate = setImmediate(() => controller.abort(reason));
    try { await check; } finally { clearImmediate(immediate); }
  });
}

for (const [input, width, columns, bytes] of [
  ["Changed界🚀Tail\n", 4, "Chan\nged\n界🚀\nTail\n", "Chan\nged\n界\n🚀\nTail\n"],
  ["🌙🌙🌙🌙\n", 7, "🌙🌙🌙\n🌙\n", "🌙\n🌙\n🌙\n🌙\n"],
  ["語語語語\n", 4, "語語\n語語\n", "語\n語\n語\n語\n"],
  ["語語語語\n", 7, "語語語\n語\n", "語語\n語語\n"],
] as const) {
  test(`default fold preserves UTF-8 scalars at width ${width}: ${input.trim()}`, async () => {
    const { Shell } = await import("../../../src/shell/index.js");
    const { agentCommands } = await import("../../../src/plugins/index.js");
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from(input));
    const shell = new Shell({ fs: fs, env: { LC_ALL: "C.UTF-8", LANG: "C.UTF-8" } }).use(agentCommands());
    try {
      for (const [flag, expected] of [["", columns], ["-b", bytes]] as const) {
        for (const source of [`fold ${flag} -w${width} /input`, `cat /input | fold ${flag} -w${width}`]) {
          const result = await shell.exec(source);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(new TextDecoder("utf-8", { fatal: true }).decode(result.stdoutBytes), expected);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), Buffer.from(input));
        }
      }
    } finally { await shell.dispose(); }
  });
}

test("fold UTF-8 decoding spans chunks and preserves malformed bytes and file boundaries", async () => {
  for (const chunkSize of [1, 2, 3, 4, 7]) {
    for (const [args, input, expected] of [
      [["-w4"], "Changed界🚀Tail\n", "Chan\nged\n界🚀\nTail\n"],
      [["-bw1"], "界🚀", "界\n🚀"],
      [["-w1"], "e\u0301x", "e\u0301\nx"],
      [["-sw5"], "界 a語b", "界 \na語b"],
    ] as const) {
      const result = await runFixture(fixture("utf8-chunks", "fold", args, input), {}, { env: { LC_ALL: "C.UTF-8" } }, chunkSize);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdoutHex, Buffer.from(expected).toString("hex"));
    }
    const malformed = await runFixture(fixture("utf8-malformed", "fold", ["-bw2"], Buffer.from([0xe7, 0x95, 0x41, 0xff, 0xf0, 0x9f])), {}, { env: { LANG: "C.utf8" } }, chunkSize);
    assert.equal(malformed.exitCode, 0, malformed.stderr);
    assert.equal(malformed.stdoutHex, "e7950a41ff0af09f");
  }
  const files = await runFixture(fixture("utf8-file-boundary", "fold", ["-bw4", "first", "second"], "", { first: "e795", second: Buffer.from("界").toString("hex") }), {}, { env: { LC_ALL: "C.UTF-8" } }, 1);
  assert.equal(files.exitCode, 0, files.stderr);
  assert.equal(files.stdoutHex, "e795e7958c");
});

test("fold respects locale precedence and retains C byte wrapping", async () => {
  for (const [env, expected] of [
    [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" }, "e7950a8ce70a958c"],
    [{ LC_ALL: "", LC_CTYPE: "C.UTF-8", LANG: "C" }, "e7958c0ae7958c"],
    [{ LANG: "en_US.utf8@modifier" }, "e7958c0ae7958c"],
    [{ LC_CTYPE: "C", LANG: "C.UTF-8" }, "e7950a8ce70a958c"],
  ] as const) {
    const result = await runFixture(fixture("fold-locale", "fold", ["-w2"], "界界"), {}, { env });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdoutHex, expected);
  }
});

test("fold UTF-8 character mode composes with ordered byte flags", async () => {
  for (const [args, expected] of [
    [["-cw2"], "界🚀\n語"],
    [["--characters", "-w2"], "界🚀\n語"],
    [["-bcw2"], "界🚀\n語"],
    [["-cbw2"], "界\n🚀\n語"],
  ] as const) {
    const result = await runFixture(fixture("utf8-character-options", "fold", args, "界🚀語"), {}, { env: { LC_ALL: "C.UTF-8" } }, 1);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});
