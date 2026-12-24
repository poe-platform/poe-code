import { resolveFusePath, linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { FsError, type ByteSource, type CommandContext, toByteSource } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output";
import { createSortCommand } from "./index.js";
import { SortRecord, SortStorage, defaultSortLimits } from "./records.js";
import { SortWork } from "./work.js";
import { SortRuns } from "./runs.js";
import { mergeRecords } from "./merge.js";

async function context(args: readonly string[] = []): Promise<CommandContext & { output: Uint8Array[]; errors: Uint8Array[]; backing: FuseFileSystem }> {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const output: Uint8Array[] = [], errors: Uint8Array[] = [];
  return {
    command: "sort", args, fs, backing: fs, cwd: "/work", env: { LC_ALL: "C" }, signal: new AbortController().signal,
    stdin: toByteSource(""), output, errors,
    stdout: { async write(bytes) { output.push(new Uint8Array(bytes)); } },
    stderr: { async write(bytes) { errors.push(new Uint8Array(bytes)); } },
    onInternalError(error) { throw error; },
  };
}

const native = JSON.parse(await readFile(new URL("./fixtures/core-sort/native.json", import.meta.url), "utf8")) as { observations: { name: string; args: string[]; stdin: string; stdout: string; stderr: string; exitCode: number }[] };

for (const [check, flag] of [["-c", "c"], ["-C", "C"], ["--check", "c"], ["--check=quiet", "C"]] as const) {
  for (const outputFirst of [false, true]) {
    test(`rejects ${check} with output ${outputFirst ? "first" : "last"} before touching files`, async () => {
      for (const destination of ["/dev/null", "result", "new-result"]) {
        const output = ["-o", destination];
        const ctx = await context(outputFirst ? [...output, check] : [check, ...output]);
        await writeFuseFile(ctx.fs, "/work/result", new TextEncoder().encode("unchanged\n"));
        const entries = await readFuseDirectory(ctx.fs, "/work");
        const result = await createSortCommand().execute(ctx);
        assert.equal(result.exitCode, 2);
        assert.equal(Buffer.concat(ctx.output).toString(), "");
        assert.equal(Buffer.concat(ctx.errors).toString(), `sort: options '-${flag}o' are incompatible\n`);
        assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/work/result")), "unchanged\n");
        assert.deepEqual(await readFuseDirectory(ctx.fs, "/work"), entries);
      }
    });
  }
}

for (const [args, stdin, stdout] of [
  [["+1", "-3"], "y k b\nz k a\n", "z k a\ny k b\n"],
  [["+1", "-2"], "y k b\nz k a\n", "y k b\nz k a\n"],
  [["+0", "-0", "-u"], "y k b\ny k a\nz k a\n", "y k b\nz k a\n"],
  [["+0.1", "-0.2"], "za\nyb\n", "za\nyb\n"],
  [["+1bn", "-2"], "y 10\nz 2\n", "z 2\ny 10\n"],
  [["+1"], "y k b\nz k a\n", "z k a\ny k b\n"],
  [["-k2,3"], "y k b\nz k a\n", "z k a\ny k b\n"],
] as const) test(`legacy POSIX keys: ${args.join(" ")}`, async () => {
  const ctx = await context(args);
  ctx.env._POSIX2_VERSION = "199209";
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(stdin) });
  assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
  assert.equal(Buffer.concat(ctx.output).toString(), stdout);
  assert.equal(Buffer.concat(ctx.errors).toString(), "");
});

for (const [version, args, filename] of [
  ["200112", ["+1"], "+1"],
  ["199209", ["+"], "+"],
  ["199209", ["+1x"], "+1x"],
  ["199209", ["--", "+1"], "+1"],
  ["199209", ["-o", "+1"], undefined],
] as const) test(`preserves plus filenames: ${version} ${args.join(" ")}`, async () => {
  const ctx = await context(args);
  ctx.env._POSIX2_VERSION = version;
  if (filename) await writeFuseFile(ctx.fs, `/work/${filename}`, new TextEncoder().encode("b\na\n"));
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("b\na\n") });
  assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
  assert.equal(Buffer.concat(ctx.errors).toString(), "");
  assert.equal(Buffer.concat(ctx.output).toString(), filename ? "a\nb\n" : "");
  if (!filename) assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/work/+1")), "a\nb\n");
});

for (const row of native.observations) test(`sort GNU9.7 byte equality: ${row.name}`, async () => {
  for (const width of [1, 1024]) {
    const ctx = await context(row.args);
    const bytes = Buffer.from(row.stdin, "base64");
    const stdin = (async function* () {
      for (let offset = 0; offset < bytes.length; offset += width) yield bytes.slice(offset, offset + width);
    })();
    const actual = await createSortCommand().execute({ ...ctx, stdin });
    assert.equal(Buffer.concat(ctx.output).toString("base64"), row.stdout);
    assert.equal(Buffer.concat(ctx.errors).toString("base64"), row.stderr);
    assert.equal(actual.exitCode, row.exitCode);
  }
});

// Recorded GNU sort outputs in LC_ALL=C; NUL ends records, newline is a field blank.
for (const padding of ["", "\n" + "x".repeat(20_000)]) {
  for (const [name, args, first, second, reverse] of [
    ["second field", ["-k2,2"], "1\n2", "2\n1", true],
    ["global blank offsets", ["-b", "-k2.1,2.1"], "1\n 2", "2\n1", true],
    ["key blank offsets", ["-k2.1b,2.1b"], "1\n 2", "2\n1", true],
    ["explicit separator", ["-t:", "-k2,2"], "1\n2", "2\n1", false],
    ["explicit separator blank offsets", ["-t:", "-k2.1b,2.1b"], "1:\n 2", "2:\n1", true],
    ["vertical tab is not a field blank", ["-k2,2"], "1\v2", "2\v1", false],
    ["leading blanks", ["-b"], "\n2", "1", true],
    ["numeric leading blanks", ["-n"], "\n2", "1", true],
    ["month leading blanks", ["-M"], "\nFeb", "Jan", true],
    ["dictionary retains newline", ["-d"], "a\nb", "aa", false],
  ] as const) {
    test(`NUL records: ${name} (${padding ? "paged" : "small"})`, async () => {
      const ctx = await context(["-z", ...args]);
      const records = [first, second].map(record => record + padding + "\0");
      const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(records.join("")) });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(Buffer.concat(ctx.output), Buffer.from((reverse ? records.toReversed() : records).join("")));
      assert.deepEqual(Buffer.concat(ctx.errors), Buffer.alloc(0));
    });
  }
}

for (const [args, stdin, stdout] of [
  [["-n", "-T", "/tmp"], "3\n1\n2\n", "1\n2\n3\n"],
  [["--temporary-directory=/tmp"], "b\na\n", "a\nb\n"],
  [["-T/scratch"], "b\na\n", "a\nb\n"],
  [["--temporary-directory", "/scratch"], "b\na\n", "a\nb\n"],
] as const) {
  test(`accepts GNU scratch options: ${args.join(" ")}`, async () => {
    const ctx = await context(args);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(stdin) });
    assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
    assert.equal(Buffer.concat(ctx.output).toString(), stdout);
    assert.equal(Buffer.concat(ctx.errors).toString(), "");
  });
}

for (const args of [["-t", ""], ["--field-separator", ""], ["--field-separator="]]) {
  test(`rejects an empty field separator: ${JSON.stringify(args)}`, async () => {
    const ctx = await context([...args, "-k2,2", "-o", "result"]);
    await writeFuseFile(ctx.fs, "/work/result", new TextEncoder().encode("unchanged\n"));
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("a:2\nb:1\n") });
    assert.equal(result.exitCode, 2);
    assert.equal(Buffer.concat(ctx.output).toString(), "");
    assert.equal(Buffer.concat(ctx.errors).toString(), "sort: empty tab\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/work/result")), "unchanged\n");
  });
}

for (const separator of [":", "\\0"]) {
  test(`sorts by an explicit field separator: ${separator}`, async () => {
    const byte = separator === "\\0" ? "\0" : separator;
    const ctx = await context(["-t", separator, "-k2,2"]);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(`a${byte}2\nb${byte}1\n`) });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(ctx.output).toString(), `b${byte}1\na${byte}2\n`);
    assert.equal(Buffer.concat(ctx.errors).toString(), "");
  });
}

for (const option of ["-T", "--temporary-directory", "--compress-program"]) {
  test(`requires a value for ${option}`, async () => {
    const ctx = await context([option]);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("b\na\n") });
    assert.equal(result.exitCode, 2);
    assert.equal(Buffer.concat(ctx.output).toString(), "");
    assert.match(Buffer.concat(ctx.errors).toString(), /requires an argument/);
  });
}

for (const args of [["-T", "/scratch"], ["--temporary-directory=scratch"], []]) {
  test(`spill directory honors option or TMPDIR: ${args.join(" ")}`, async t => {
    const ctx = await context(args);
    await mkdirFusePath(ctx.fs, "/scratch");
    await mkdirFusePath(ctx.fs, "/work/scratch");
    ctx.env.TMPDIR = args.length ? "/work" : "/scratch";
    const directory = args[0]?.includes("=scratch") ? "/work/scratch" : "/scratch";
    const parent = await resolveFusePath(ctx.fs, directory);
    t.after(() => parent.forget());
    const create = ctx.fs.createAnonymous!;
    let opened = 0;
    ctx.fs.createAnonymous = t.mock.fn(async (...parameters: Parameters<typeof create>) => {
      assert.equal(await ctx.fs.sameInode!(parameters[0], parent.ino), true);
      opened++;
      return create(...parameters);
    });
    const stdin = "b".repeat(300_000) + "\na\n";
    const result = await createSortCommand({ limits: { memoryBytes: 1024 * 1024 } }).execute({ ...ctx, stdin: toByteSource(stdin) });
    assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
    assert.equal(Buffer.concat(ctx.output).toString(), "a\n" + "b".repeat(300_000) + "\n");
    assert.ok(opened > 0);
    assert.deepEqual(await readFuseDirectory(ctx.fs, directory), []);
    assert.equal(ctx.env.TMPDIR, args.length ? "/work" : "/scratch");
  });
}

test("repeated scratch directories rotate across stores and release handles", async t => {
  const ctx = await context();
  await mkdirFusePath(ctx.fs, "/scratch");
  const parents = await Promise.all(["/scratch", "/work"].map(directory => resolveFusePath(ctx.fs, directory)));
  t.after(async () => { for (const parent of parents) await parent.forget(); });
  const create = ctx.fs.createAnonymous!;
  let opened = 0;
  ctx.fs.createAnonymous = t.mock.fn(async (...parameters: Parameters<typeof create>) => {
    assert.equal(await ctx.fs.sameInode!(parameters[0], parents[opened++ % 2]!.ino), true);
    return create(...parameters);
  });
  const storage = new SortStorage(ctx, defaultSortLimits, undefined, ["/scratch", "/work"]);
  try { for (let i = 0; i < 3; i++) await storage.acquire().prepare(); }
  finally { await storage.close(); }
  assert.equal(opened, 3);
  for (const directory of ["/scratch", "/work"]) assert.deepEqual(await readFuseDirectory(ctx.fs, directory), []);
});

test("invalid scratch directories fail only when storage spills and preserve output", async () => {
  for (const directory of ["/missing", "/work/result"]) {
    const ctx = await context(["-T", directory, "-o", "result", "-S", "1M"]);
    await writeFuseFile(ctx.fs, "/work/result", new TextEncoder().encode("retained"));
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("b".repeat(300_000) + "\na\n") });
    assert.equal(result.exitCode, 2);
    assert.equal(Buffer.concat(ctx.output).toString(), "");
    assert.ok(Buffer.concat(ctx.errors).length > 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/work/result")), "retained");
  }
});

for (const args of [["--compress-program=gzip"], ["--compress-program", "false"]]) {
  test(`rejects unsupported spill compression before side effects: ${args.join(" ")}`, async () => {
    const ctx = await context([...args, "-o", "result"]);
    await writeFuseFile(ctx.fs, "/work/result", new TextEncoder().encode("retained"));
    const stdin = (async function* () { throw new Error("must not read input"); yield new Uint8Array(); })();
    const result = await createSortCommand().execute({ ...ctx, stdin });
    assert.equal(result.exitCode, 2);
    assert.equal(Buffer.concat(ctx.output).toString(), "");
    assert.match(Buffer.concat(ctx.errors).toString(), /--compress-program is not supported/);
    assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/work/result")), "retained");
  });
}

test("spilled runs use caller handles with bounded I/O and a slow sink", async t => {
  const ctx = await context(["-S", "1M"]);
  const fs = ctx.fs;
  t.mock.method(SortRecord.prototype, "materialize", () => { throw new Error("payload materialization forbidden"); });
  const createAnonymous = fs.createAnonymous!, release = fs.release, write = fs.write!, readFile = fs.read;
  let opened = 0, closed = 0, written = 0, read = 0, outstanding = 0, peak = 0;
  fs.createAnonymous = t.mock.fn(async (...args: Parameters<typeof createAnonymous>) => { opened++; return createAnonymous(...args); });
  fs.write = t.mock.fn(async (...args: Parameters<typeof write>) => {
    const bytes = args[3]; assert.ok(bytes.length <= 16 * 1024);
    outstanding += bytes.length; peak = Math.max(peak, outstanding);
    try { written += bytes.length; return await write(...args); }
    finally { outstanding -= bytes.length; }
  });
  t.mock.method(fs, "read", async (...args: Parameters<typeof readFile>) => {
    const maximum = args[3]; assert.ok(maximum <= 16 * 1024);
    outstanding += maximum; peak = Math.max(peak, outstanding);
    try { read += maximum; return await readFile(...args); }
    finally { outstanding -= maximum; }
  });
  t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => { closed++; return release(...args); });
  const row = new Uint8Array(4096).fill(120); row[row.length - 1] = 10;
  const makeRow = (i: number) => { row.set(new TextEncoder().encode(String(i).padStart(4, "0"))); return row; };
  const expected = createHash("sha256");
  for (let i = 0; i < 512; i++) expected.update(makeRow(i));
  const actual = createHash("sha256"); let bytes = 0, pendingWrites = 0;
  const stdin = (async function* () { for (let i = 511; i >= 0; i--) yield makeRow(i); row.fill(255); })();
  const stdout = { async write(chunk: Uint8Array) {
    assert.equal(pendingWrites++, 0);
    const owned = new Uint8Array(chunk);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(chunk, owned);
    actual.update(chunk); bytes += chunk.length; pendingWrites--;
  } };
  const result = await createSortCommand().execute({ ...ctx, stdin, stdout });
  assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
  assert.equal(bytes, 512 * 4096);
  assert.equal(actual.digest("hex"), expected.digest("hex"));
  assert.ok(opened > 0 && written > 1024 * 1024 && read > 0, "external backing must actually be exercised");
  assert.equal(closed, opened);
  assert.equal(outstanding, 0); assert.ok(peak <= 16 * 1024);
  assert.deepEqual(await readFuseDirectory(ctx.backing, "/work"), []);
  // This is an instrumented mock backing store, not a Worker heap measurement.
});

test("individual byte-ordered records may exceed the working-memory budget", async t => {
  const ctx = await context(["-S", "1M"]);
  t.mock.method(SortRecord.prototype, "materialize", () => { throw new Error("oversized record materialization forbidden"); });
  const chunk = new Uint8Array(8192).fill(97);
  const stdin = (async function* () {
    for (const end of [99, 98]) {
      for (let i = 0; i < 160; i++) yield chunk;
      yield Uint8Array.of(end, 10);
    }
    chunk.fill(255);
  })();
  const expected = createHash("sha256");
  for (const end of [98, 99]) { for (let i = 0; i < 160; i++) expected.update(chunk); expected.update(Uint8Array.of(end, 10)); }
  const actual = createHash("sha256");
  const result = await createSortCommand().execute({ ...ctx, stdin, stdout: { async write(bytes) { actual.update(bytes); } } });
  assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
  assert.equal(actual.digest("hex"), expected.digest("hex"));
  assert.deepEqual(await readFuseDirectory(ctx.backing, "/work"), []);
});

test("merge fan-in spills intermediate groups and preserves native stable key order", async () => {
  const ctx = await context(["-m", "-s", "-k1,1n", "--batch-size=2", "a", "b", "c", "d", "e"]);
  for (const name of ["a", "b", "c", "d", "e"]) await writeFuseFile(ctx.backing, `/work/${name}`, new TextEncoder().encode(`1 ${name}\n2 ${name}\n`));
  const result = await createSortCommand().execute(ctx);
  assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
  assert.equal(Buffer.concat(ctx.output).toString(), "1 a\n1 b\n1 c\n1 d\n1 e\n2 a\n2 b\n2 c\n2 d\n2 e\n");
  assert.deepEqual((await readFuseDirectory(ctx.backing, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["a", "b", "c", "d", "e"]);
});

test("sort modes match recorded GNU coreutils 9.4 output", async () => {
  const stdin = "3 x\n1 b\n2 q\n1 a\n-9 z\n";
  for (const [args, expected] of [
    [[], "-9 z\n1 a\n1 b\n2 q\n3 x\n"],
    [["-r"], "3 x\n2 q\n1 b\n1 a\n-9 z\n"],
    [["-n"], "-9 z\n1 a\n1 b\n2 q\n3 x\n"],
    [["-s", "-k1,1n"], "-9 z\n1 b\n1 a\n2 q\n3 x\n"],
    [["-u", "-k1,1n"], "-9 z\n1 b\n2 q\n3 x\n"],
  ] as const) {
    const ctx = await context(args);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(stdin) });
    assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
    assert.equal(Buffer.concat(ctx.output).toString(), expected);
  }
});

for (const length of [0, 20_000]) for (const dots of [".", "..", "..."]) {
  test(`version archive suffixes restart after dots (${dots.length} dots, ${length} padding)`, async () => {
    const prefix = `${"a".repeat(length)}pkg-2${dots}`;
    const sorted = `${prefix}tar.gz\n${prefix}1\n`;
    const reversed = `${prefix}1\n${prefix}tar.gz\n`;
    for (const [args, stdin, exitCode, stdout] of [
      [["-V"], reversed, 0, sorted],
      [["-VC"], reversed, 1, ""],
      [["-VC"], sorted, 0, ""],
    ] as const) {
      const ctx = await context(args);
      const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(stdin) });
      assert.equal(result.exitCode, exitCode, args.join(" "));
      assert.equal(Buffer.concat(ctx.output).toString(), stdout);
      assert.equal(Buffer.concat(ctx.errors).toString(), "");
    }
  });
}

test("check input caps are independent of its memory budget", async () => {
  const ctx = await context(["-c", "--buffer-size=1M", "--max-input-bytes=5"]);
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("a\nb\nc\n") });
  assert.equal(result.exitCode, 2);
  assert.match(Buffer.concat(ctx.errors).toString(), /input byte limit/);
});

test("merge closes all sources when its sink fails", async () => {
  const ctx = await context(["-m"]); let closed = false;
  const stdin: ByteSource = (async function* () { try { yield Uint8Array.of(97, 10); throw new Error("must not read ahead"); } finally { closed = true; } })();
  const failure = new Error("sink failure");
  const result = await createSortCommand().execute({ ...ctx, stdin, stdout: { write() { throw failure; } } });
  assert.equal(result.exitCode, 2);
  assert.equal(closed, true);
});

test("oversized keys and numeric modes compare without contiguous materialization", async t => {
  const pad = "0".repeat(20_000), letters = "a".repeat(20_000);
  t.mock.method(SortRecord.prototype, "materialize", function (this: SortRecord) {
    assert.ok(this.length <= 16 * 1024, "oversized materialization is forbidden");
    return Promise.resolve(this.bytes!);
  });
  for (const [args, first, second] of [
    [["-n"], `${pad}1`, `${pad}2`],
    [["-h"], `${pad}1K`, `${pad}2M`],
    [["-g"], `0.${pad}1e20001`, `0.${pad}2e20001`],
    [["-M"], ` ${" ".repeat(20_000)}Jan`, ` ${" ".repeat(20_000)}Feb`],
    [["-V"], `${letters}9`, `${letters}10`],
    [["-f"], `${letters}B`, `${letters}c`],
    [["-d"], `${letters}!b`, `${letters}c`],
    [["-i"], `${letters}\x01b`, `${letters}c`],
    [["-t", ":", "-k2,2n"], `x:${pad}1`, `x:${pad}2`],
  ] as const) {
    const ctx = await context(args);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(`${second}\n${first}\n`) });
    assert.equal(result.exitCode, 0, args.join(" ") + Buffer.concat(ctx.errors).toString());
    assert.equal(Buffer.concat(ctx.output).toString(), `${first}\n${second}\n`, args.join(" "));
  }
});

for (const separator of [",", " "]) {
  test(`bounded first-field keys avoid scanning unrelated tails (${JSON.stringify(separator)})`, async t => {
    const args = [...(separator === "," ? ["-t,"] : []), "-k1,1"];
    const lines = Array.from({ length: 32 }, (_, i) => `${String(i).padStart(6, "0")}${separator}${"x".repeat(131064)}\n`);
    const input = lines.toReversed().join("");
    const ctx = await context(args);
    const read = SortRecord.prototype.read;
    let readBytes = 0;
    t.mock.method(SortRecord.prototype, "read", async function (this: SortRecord, offset: number, length: number) {
      const bytes = await read.call(this, offset, length);
      readBytes += bytes.length;
      return bytes;
    });
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(input) });
    assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
    assert.equal(Buffer.concat(ctx.output).toString(), lines.join(""));
    t.diagnostic(`record reads: ${readBytes} bytes for ${input.length} input bytes`);
    assert.ok(readBytes < input.length * 3, `read ${readBytes} bytes for ${input.length} input bytes`);
  });
}

test("large-record key endpoints preserve recorded GNU sort field and tie semantics", async () => {
  for (const separator of [",", " "]) {
    const rows = ["  b", " a", "  a", " a"].map((key, i) =>
      `${key}${separator}${3 - i}${separator}${"x".repeat(20_000)}\n`);
    for (const [keys, order] of [
      [["-k1,1"], [2, 0, 3, 1]],
      [["-b", "-k1,1"], [2, 3, 1, 0]],
      [["-k1.2b,1.3b"], [3, 2, 1, 0]],
      [["-k1.2,2.1"], [2, 0, 3, 1]],
      [["-k1,1", "-k2,2nr"], [2, 0, 1, 3]],
      [["-s", "-k1b,1"], [1, 2, 3, 0]],
      [["-u", "-k1b,1"], [1, 0]],
      [["-k4,4"], [2, 0, 3, 1]],
      [["-k2,4"], [3, 2, 1, 0]],
      [["-k2"], [3, 2, 1, 0]],
    ] as const) {
      const args = [...(separator === "," ? ["-t,"] : []), ...keys];
      const expected = order.map(index => rows[index]).join("");
      const ctx = await context(args);
      const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(rows.join("")) });
      assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
      assert.equal(Buffer.concat(ctx.output).toString(), expected, args.join(" "));
    }
  }
});

test("merge retires every owned head when heap comparison fails", async () => {
  const retired: number[] = []; let comparisons = 0;
  const failure = new Error("comparator failed");
  const sources = [1, 2, 3].map(value => (async function* () {
    yield new SortRecord(1, Uint8Array.of(value), undefined, 0, 0, () => { retired.push(value); if (value === 2) throw new Error("secondary cleanup failure"); });
  })());
  await assert.rejects(async () => {
    for await (const record of mergeRecords(sources, (a, b) => {
      if (++comparisons === 3) throw failure;
      return a.bytes![0]! - b.bytes![0]!;
    })) await record.close();
  }, error => error === failure);
  assert.deepEqual(retired.sort(), [1, 2, 3]);
});

test("registered cleanup cancels pending spill I/O and drains its handle", async t => {
  const ctx = await context(["-S", "1M"]);
  const fs = ctx.fs, release = fs.release;
  let closed = 0, writes = 0;
  let started!: () => void;
  const writing = new Promise<void>(resolve => { started = resolve; });
  const cleanups: (() => void | Promise<void>)[] = [];
  fs.write = t.mock.fn<NonNullable<typeof fs.write>>((_ino, _fh, _position, _bytes, options) => {
    writes++; started();
    return new Promise<number>((_resolve, reject) => {
      const signal = options!.signal!;
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => { closed++; return release(...args); });
  const stdin = (async function* () {
    const chunk = new Uint8Array(8192).fill(97);
    for (let bytes = 0; bytes <= 1024 * 1024 / 4; bytes += chunk.length) yield chunk;
  })();
  const pending = createSortCommand().execute({ ...ctx, stdin, registerCleanup(cleanup) { cleanups.push(cleanup); } });
  await writing;
  assert.ok(cleanups.length > 0, "cleanup must register before spill acquisition");
  await Promise.all([...cleanups, ...cleanups].map(cleanup => cleanup()));
  const result = await pending;
  assert.equal(result.exitCode, 2);
  assert.equal(writes, 1); assert.equal(closed, 1);
  assert.deepEqual(await readFuseDirectory(ctx.backing, "/work"), []);
  assert.equal(ctx.output.length, 0);
});

test("general numeric whitespace semantics do not change at the spill threshold", async () => {
  for (const token of ["0x1p\t2", "0x1p\xa02", "\xa02", "\xa0Infinity", "\xa0inf", "\xa00x3", "1e\t2"]) {
    let expectedOrder: number | undefined;
    for (const length of [0, 20_000]) {
      const tail = Buffer.alloc(length, 120);
      const first = Buffer.concat([Buffer.from(token, "latin1"), tail, Buffer.from("\n")]);
      const second = Buffer.concat([Buffer.from("1\n").subarray(0, 1), tail, Buffer.from("\n")]);
      const ctx = await context(["-gs"]);
      const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(Buffer.concat([first, second])) });
      assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
      const actual = Buffer.concat(ctx.output);
      const order = actual.subarray(0, first.length).equals(first) ? 0 : 1;
      expectedOrder ??= order;
      assert.equal(order, expectedOrder, JSON.stringify(token));
    }
  }
});

test("output retains the destination inode when it aliases a merged input", async () => {
  const ctx = await context(["-m", "-o", "alias", "a", "b"]);
  const fs = ctx.backing;
  await writeFuseFile(fs, "/work/a", Buffer.from("1\n3\n"));
  await writeFuseFile(fs, "/work/b", Buffer.from("2\n4\n"));
  await linkFusePath(fs, "/work/a", "/work/alias");
  const initial = await statFusePath(fs, "/work/a");
  const result = await createSortCommand().execute(ctx);
  assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/a")).toString(), "1\n2\n3\n4\n");
  assert.notEqual(initial.ino, undefined);
  assert.equal((await statFusePath(fs, "/work/a")).ino, initial.ino);
  assert.equal((await statFusePath(fs, "/work/alias")).ino, initial.ino);
});

test("registered cleanup retires a cooperative pending input before settling", async () => {
  const ctx = await context(["-m"]);
  let started!: () => void, finish!: (result: IteratorResult<Uint8Array>) => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  let closed = 0;
  const cleanups: (() => void | Promise<void>)[] = [];
  const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
    next() { started(); return new Promise<IteratorResult<Uint8Array>>(resolve => { finish = resolve; }); },
    async return() { closed++; finish({ done: true, value: undefined }); return { done: true, value: undefined }; },
  }; } };
  const pending = createSortCommand().execute({ ...ctx, stdin, registerCleanup(cleanup) { cleanups.push(cleanup); } });
  await reading;
  await cleanups[0]!();
  const result = await pending;
  assert.equal(result.exitCode, 2);
  assert.equal(closed, 1);
  assert.equal(ctx.output.length, 0);
});

for (const args of [[], ["-m"], ["-c"]]) for (const heldReturn of [false, true]) {
  test(`blocked input cancels ${JSON.stringify(args)} and ${heldReturn ? "drains" : "finishes"} retirement before a late rejection`, async () => {
    const ctx = await context(args), controller = new AbortController();
    let started!: () => void, rejectNext!: (reason: unknown) => void, releaseReturn!: () => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    const next = new Promise<IteratorResult<Uint8Array>>((_resolve, reject) => { rejectNext = reject; });
    const returning = new Promise<void>(resolve => { releaseReturn = resolve; });
    const cleanups: (() => void | Promise<void>)[] = [];
    let returned = 0, settled = false;
    const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
      next() { started(); return next; },
      async return() { returned++; if (heldReturn) await returning; return { done: true, value: undefined }; },
    }; } };
    const reason = heldReturn ? false : new Error("cancel blocked input");
    const pending = Promise.resolve(createSortCommand().execute({ ...ctx, stdin, signal: controller.signal,
      registerCleanup(cleanup) { cleanups.push(cleanup); } }));
    const observed = pending.then(result => { settled = true; return { result }; }, error => { settled = true; return { error }; });
    await reading;
    controller.abort(reason);
    await nextTurn();
    const retiredBeforeLateRejection = returned;
    const settledBeforeLateRejection = settled;
    const closing = Promise.all(cleanups.map(cleanup => cleanup()));
    rejectNext(new Error("late producer rejection"));
    releaseReturn();
    const outcome = await observed;
    await closing;
    await nextTurn();
    assert.deepEqual(outcome, { error: reason });
    assert.equal(retiredBeforeLateRejection, 1);
    assert.equal(settledBeforeLateRejection, !heldReturn);
    assert.equal(returned, 1);
    assert.equal(ctx.output.length, 0);
    assert.equal(ctx.errors.length, 0);
  });
}

test("spooled records have no implicit legacy payload cap", async () => {
  const storage = new SortStorage(await context(), defaultSortLimits);
  try { storage.admitRecord(64 * 1024 * 1024); }
  finally { await storage.close(); }
});

test("run storage preserves a falsey write failure over record retirement", async t => {
  const storage = new SortStorage(await context(), defaultSortLimits);
  const backing = storage.acquire();
  t.mock.method(storage, "acquire", () => backing);
  t.mock.method(backing, "write", async () => { throw false; });
  const record = new SortRecord(1, Uint8Array.of(97), undefined, 0, 0, () => { throw new Error("retire"); });
  try {
    await assert.rejects(new SortRuns(storage, async () => 0).save((async function* () { yield record; })()), error => error === false);
  } finally { await storage.close(); }
});

test("comparison failure retires the full batch even after merge passes overwrite its array", async () => {
  const storage = new SortStorage(await context(), defaultSortLimits);
  const closed: number[] = [];
  const records = [4, 3, 2, 1].map(n => new SortRecord(1, Uint8Array.of(n), undefined, 0, 0, () => { closed.push(n); }));
  let comparisons = 0;
  const runs = new SortRuns(storage, async (a, b) => { if (++comparisons === 4) throw false; return a.bytes![0]! - b.bytes![0]!; });
  try {
    await assert.rejects(runs.sort((async function* () { yield* records; })(), new SortWork(storage.context.signal)), error => error === false);
    assert.deepEqual(closed.sort(), [1, 2, 3, 4]);
  } finally { await storage.close(); }
});

test("early output retirement closes every record even when one close fails", async () => {
  const storage = new SortStorage(await context(), defaultSortLimits);
  const failure = new Error("retire");
  const closed: number[] = [];
  const records = [1, 2, 3].map(n => new SortRecord(1, Uint8Array.of(n), undefined, 0, 0, () => {
    closed.push(n); if (n === 1) throw failure;
  }));
  try {
    const sorted = await new SortRuns(storage, async () => 0).sort((async function* () { yield* records; })(), new SortWork(storage.context.signal));
    const iterator = sorted[Symbol.asyncIterator]();
    await iterator.next();
    await assert.rejects(iterator.return!(), error => error === failure);
    assert.deepEqual(closed, [1, 2, 3]);
  } finally { await storage.close(); }
});

for (const flag of ["-R", "--random-sort", "--sort=random"]) {
  test(`random sort preserves records and groups duplicates (${flag})`, async () => {
    const ctx = await context([flag]);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("a\nb\na\nc\nb\n") });
    assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
    const lines = Buffer.concat(ctx.output).toString().trimEnd().split("\n");
    assert.deepEqual([...lines].sort(), ["a", "a", "b", "b", "c"]);
    assert.equal(lines.lastIndexOf("a") - lines.indexOf("a"), 1);
    assert.equal(lines.lastIndexOf("b") - lines.indexOf("b"), 1);
  });
}

test("random sort uses a new seed per invocation and respects reverse order", async t => {
  let seed = 0;
  t.mock.method(Math, "random", () => seed);
  const input = "a\nb\nc\nd\ne\nf\ng\nh\n";
  const outputs: string[] = [];
  for (const [nextSeed, args] of [[0.1, ["-R"]], [0.8, ["-R"]], [0.1, ["-Rr"]]] as const) {
    seed = nextSeed;
    const ctx = await context(args);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(input) });
    assert.equal(result.exitCode, 0);
    outputs.push(Buffer.concat(ctx.output).toString());
  }
  assert.notEqual(outputs[0], outputs[1]);
  assert.equal(outputs[2], outputs[0]!.trimEnd().split("\n").reverse().join("\n") + "\n");
});

test("random keys preserve stable groups and unique keys across spilled runs", async t => {
  t.mock.method(Math, "random", () => 0.25);
  const lines = Array.from({ length: 80 }, (_, index) => `${index % 4}:${"x".repeat(4000)}:${index}`);
  for (const unique of [false, true]) {
    const ctx = await context(["-S1M", "-t:", "-k1,1R", unique ? "-u" : "-s"]);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(lines.join("\n") + "\n") });
    assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
    const output = Buffer.concat(ctx.output).toString().trimEnd().split("\n");
    const groups = [...new Set(output.map(line => line[0]))];
    assert.equal(groups.length, 4);
    assert.deepEqual(output, groups.flatMap(key => {
      const matching = lines.filter(line => line[0] === key);
      return unique ? matching.slice(0, 1) : matching;
    }));
    assert.deepEqual(await readFuseDirectory(ctx.backing, "/work"), []);
  }
});

test("random ordering is identical for resident and oversized records", async t => {
  t.mock.method(Math, "random", () => 0.5);
  const lines = ["a", "b", "c", "a"].map(key => key + "x".repeat(8000));
  const outputs: string[] = [];
  for (const budget of ["1M", "8M"]) {
    const ctx = await context(["-R", "-S", budget]);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(lines.join("\n") + "\n") });
    assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
    outputs.push(Buffer.concat(ctx.output).toString());
  }
  assert.equal(outputs[0], outputs[1]);
});

test("random and numeric ordering are incompatible", async () => {
  const ctx = await context(["-Rn"]);
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("1\n2\n") });
  assert.equal(result.exitCode, 2);
  assert.match(Buffer.concat(ctx.errors).toString(), /incompatible/);
});

const cases: { name: string; args: string[]; input: string; expected: string }[] = [
  { name: "exact integers beyond binary precision", args: ["-k2,2n"], input: "z 9007199254740993\na 9007199254740992\nm -9007199254740993\n", expected: "m -9007199254740993\na 9007199254740992\nz 9007199254740993\n" },
  { name: "decimal precision and negative fractions", args: ["-s", "-k2,2n"], input: "a .0000000000000000002\nb -.0000000000000000002\nc .0000000000000000001\nd -.0000000000000000001\n", expected: "b -.0000000000000000002\nd -.0000000000000000001\nc .0000000000000000001\na .0000000000000000002\n" },
  { name: "grammar excludes plus exponent and hexadecimal", args: ["-s", "-k2,2n"], input: "a 1e9\nb +9\nc 0x10\nd -0.000\ne .5tail\nf 1.00\n", expected: "b +9\nc 0x10\nd -0.000\ne .5tail\na 1e9\nf 1.00\n" },
  { name: "default byte tie fallback", args: ["-k2,2n"], input: "z 01\na 1\nm 1.00\n", expected: "a 1\nm 1.00\nz 01\n" },
  { name: "stable equivalent records", args: ["-s", "-k2,2n"], input: "z 01\na 1\nm 1.00\n", expected: "z 01\na 1\nm 1.00\n" },
  { name: "unique keeps first equivalent record", args: ["-u", "-k2,2n"], input: "z 01\na 1\nm 1.00\nb 2\n", expected: "z 01\nb 2\n" },
  { name: "local numeric replaces global reverse", args: ["-r", "-k2,2n"], input: "a 1\nz 1\nb 2\n", expected: "z 1\na 1\nb 2\n" },
  { name: "local reverse leaves global byte tie forward", args: ["-k2,2nr"], input: "z 1\na 1\nb 2\n", expected: "b 2\na 1\nz 1\n" },
  { name: "inherited numeric reverse", args: ["-nr", "-k2,2"], input: "a 1\nz 1\nb 2\n", expected: "b 2\nz 1\na 1\n" },
  { name: "inclusive character offsets and separator", args: ["-t:", "-k2.2,2.3n"], input: "a:x20z\nb:x03z\nc:x11z\n", expected: "b:x03z\nc:x11z\na:x20z\n" },
  { name: "missing empty reversed and open-ended fields", args: ["-s", "-t:", "-k2n"], input: "a:2:9\nb:\nc\nd:-1:8\ne:1:7\n", expected: "d:-1:8\nb:\nc\ne:1:7\na:2:9\n" },
  { name: "reversed key boundary yields empty numeric keys", args: ["-s", "-t:", "-k2.3,1.1n"], input: "a:99\nb:11\n", expected: "a:99\nb:11\n" },
  { name: "effective blank and fold modes bypass", args: ["-bnf", "-k2.2,2"], input: "a  12\nb  21\n", expected: "b  21\na  12\n" },
  { name: "local flags replace global numeric", args: ["-n", "-k2,2r"], input: "a 2\nb 10\nc 1\n", expected: "a 2\nb 10\nc 1\n" },
  { name: "multiple numeric keys preserve secondary comparison", args: ["-k2,2n", "-k3,3nr"], input: "a 1 2\nb 1 10\nc 0 3\n", expected: "c 0 3\nb 1 10\na 1 2\n" },
];

for (const specimen of cases) test(`single numeric key: ${specimen.name}`, async () => {
  const ctx = await context(specimen.args);
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(specimen.input) });
  assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(ctx.errors).toString(), ""); assert.equal(Buffer.concat(ctx.output).toString(), specimen.expected);
});

test("single numeric key spilled empty records preserve stable and unique results", async () => {
  const stdin = "\n".repeat(2_054) + "x:1\nx:-1\nx:0\n";
  for (const mode of ["-s", "-u"]) {
    const ctx = await context([mode, "-S1M", "-t:", "-k2,2n"]);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(stdin) });
    assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(ctx.errors).toString(), "");
    assert.equal(Buffer.concat(ctx.output).toString(), mode === "-s" ? "x:-1\n" + "\n".repeat(2_054) + "x:0\nx:1\n" : "x:-1\n\nx:1\n");
  }
});

test("single numeric key paged decimals and suffixes preserve exact ordering", async () => {
  const decimals = Array.from({ length: 3 }, (_, index) => `tag:0.${"1".repeat(17_000)}${index + 1}`);
  const ordered = ["tag:0", ...decimals, `tag:${"0".repeat(18_000)}2`, `tag:3${"x".repeat(18_000)}`, `tag:${"9".repeat(18_000)}`];
  const ctx = await context(["-s", "-t:", "-k2,2n"]);
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource([...ordered].reverse().join("\n")) });
  assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(ctx.errors).toString(), ""); assert.equal(Buffer.concat(ctx.output).toString(), ordered.join("\n") + "\n");
});

test("single numeric key does not confuse large record backing with selected numeric field", async () => {
  const prefix = "p".repeat(18_000);
  const ctx = await context(["-t:", "-k2,2n"]);
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(`${prefix}:2\n${prefix}:1\n`) });
  assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(ctx.errors).toString(), ""); assert.equal(Buffer.concat(ctx.output).toString(), `${prefix}:1\n${prefix}:2\n`);
});

test("single numeric key check mode preserves duplicate diagnostic", async () => {
  const ctx = await context(["-cu", "-k2,2n"]);
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("z 01\na 1\n") });
  assert.equal(result.exitCode, 1); assert.equal(Buffer.concat(ctx.output).toString(), ""); assert.equal(Buffer.concat(ctx.errors).toString(), "sort: -:2: disorder: a 1\n");
});

test("single numeric key source errors preserve destination and status", async () => {
  const missingContext = await context(["-k2,2n", "-o", "kept", "missing"]);
  const fs = missingContext.fs;
  await writeFuseFile(fs, "/work/kept", Buffer.from("unchanged"));
  const missing = await createSortCommand().execute(missingContext);
  assert.equal(missing.exitCode, 2); assert.equal(Buffer.concat(missingContext.output).toString(), "");
  assert.equal(Buffer.concat(missingContext.errors).toString(), "sort: cannot read: missing: No such file or directory\n");
  const failedContext = await context(["-k2,2n", "-o", "kept"]);
  const failed = await createSortCommand().execute({ ...failedContext, fs, stdin: (async function* () {
    yield Buffer.from("a 2\nb 1\n"); throw new FsError("EIO", { message: "key source failed" });
  })() });
  assert.equal(failed.exitCode, 2); assert.equal(Buffer.concat(failedContext.output).toString(), ""); assert.equal(Buffer.concat(failedContext.errors).toString(), "sort: read failed: -: Input/output error\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/kept")).toString(), "unchanged");
});

test("single numeric key respects cancellation during backpressured output", async () => {
  const controller = new AbortController();
  let writes = 0;
  let first!: () => void;
  const started = new Promise<void>(resolve => { first = resolve; });
  const ctx = await context(["-k2,2n"]);
  const pending = Promise.resolve(createSortCommand().execute({
    ...ctx, signal: controller.signal,
    stdin: toByteSource("a 2\nb 1\n"), stderr: { async write() {} },
    stdout: { async write() { writes++; first(); await new Promise<void>(() => {}); } },
  }));
  const rejection = assert.rejects(pending, /stop keyed output/);
  await started; controller.abort(new Error("stop keyed output")); await rejection;
  assert.equal(writes, 1);
});

test("unkeyed numeric sort preserves exact decimals, prefix grammar and stable zeros", async () => {
  const ordered = [
    "-9007199254740993", "-9007199254740992", "-0.00000000000000000002", "-0.00000000000000000001",
    "+7", "-0", "000.000", "", "word", ".00000000000000000001", ".00000000000000000002",
    "1e3", "0001.000", "1 suffix", "9007199254740992", "9007199254740993",
  ];
  const stdin = [...ordered.slice(14), ...ordered.slice(9, 11), ...ordered.slice(4, 9), ...ordered.slice(11, 14), ...ordered.slice(0, 4)].join("\n") + "\n";
  for (const width of [1, 1024]) {
    const ctx = await context(["-ns"]);
    const bytes = new TextEncoder().encode(stdin);
    const result = await createSortCommand().execute({ ...ctx, stdin: (async function* () {
      for (let offset = 0; offset < bytes.length; offset += width) yield bytes.slice(offset, offset + width);
    })() });
    assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(ctx.errors).toString(), ""); assert.equal(Buffer.concat(ctx.output).toString(), ordered.join("\n") + "\n");
  }
});

for (const args of [["-nb"], ["-nf"], ["-n", "-k1,1"], ["-n", "-k1,1n"], ["-n", "-k1,1n", "-k2,2r"]]) {
  test(`numeric cache guard preserves ${args.join(" ")}`, async () => {
    const ctx = await context(args);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(" 2 z\n\t1 a\n1 Z\n") });
    assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(ctx.errors).toString(), ""); assert.equal(Buffer.concat(ctx.output).toString(), "\t1 a\n1 Z\n 2 z\n");
  });
}

test("explicit key-local flags still replace global numeric mode", async () => {
  const ctx = await context(["-n", "-k1,1r"]);
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("2\n10\n1\n") });
  assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(ctx.errors).toString(), ""); assert.equal(Buffer.concat(ctx.output).toString(), "2\n10\n1\n");
});

test("numeric check mode keeps exact duplicate diagnostic", async () => {
  const ctx = await context(["-cnu"]);
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("01\n1\n") });
  assert.equal(result.exitCode, 1); assert.equal(Buffer.concat(ctx.output).toString(), ""); assert.equal(Buffer.concat(ctx.errors).toString(), "sort: -:2: disorder: 1\n");
});

test("spilled empty records preserve unique and stable numeric ties", async () => {
  const stdin = "\n".repeat(2_054) + "1\n-1\n0\n";
  for (const args of [["-ns", "-S1M"], ["-nu", "-S1M"]]) {
    const ctx = await context(args);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(stdin) });
    assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(ctx.errors).toString(), "");
    assert.equal(Buffer.concat(ctx.output).toString(), args[0] === "-nu" ? "-1\n\n1\n" : "-1\n" + "\n".repeat(2_054) + "0\n1\n");
  }
});

test("paged numeric records preserve exact ordering", async () => {
  const large = "9".repeat(18_000);
  const zeroPrefix = "0".repeat(18_000) + "2";
  const fractions = Array.from({ length: 3 }, (_, index) => `0.${"1".repeat(17_000)}${index + 1}`);
  const ordered = ["0", ...fractions, zeroPrefix, large, large + "0"];
  const ctx = await context(["-ns"]);
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource([...ordered].reverse().join("\n")) });
  assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(ctx.errors).toString(), ""); assert.equal(Buffer.concat(ctx.output).toString(), ordered.join("\n") + "\n");
});

test("numeric sort input failures preserve destination and exact status", async () => {
  const ctx = await context(["-n", "-o", "kept", "missing"]);
  const fs = ctx.fs;
  await writeFuseFile(fs, "/work/kept", Buffer.from("unchanged"));
  const result = await createSortCommand().execute(ctx);
  assert.equal(result.exitCode, 2); assert.equal(Buffer.concat(ctx.output).toString(), "");
  assert.equal(Buffer.concat(ctx.errors).toString(), "sort: cannot read: missing: No such file or directory\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/kept")).toString(), "unchanged");
  const failedContext = await context(["-n", "-o", "kept"]);
  const failed = await createSortCommand().execute({ ...failedContext, fs, stdin: (async function* () {
    yield Buffer.from("2\n1\n"); throw new FsError("EIO", { message: "source failed" });
  })() });
  assert.equal(failed.exitCode, 2); assert.equal(Buffer.concat(failedContext.output).toString(), ""); assert.equal(Buffer.concat(failedContext.errors).toString(), "sort: read failed: -: Input/output error\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/kept")).toString(), "unchanged");
});

test("numeric sort respects cancellation during backpressured output", async () => {
  const controller = new AbortController();
  let writes = 0;
  let first!: () => void;
  const started = new Promise<void>(resolve => { first = resolve; });
  const ctx = await context(["-n"]);
  const pending = Promise.resolve(createSortCommand().execute({
    ...ctx, signal: controller.signal,
    stdin: toByteSource("2\n1\n"), stderr: { async write() {} },
    stdout: { async write() { writes++; first(); await new Promise<void>(() => {}); } },
  }));
  const rejection = assert.rejects(pending, /stop numeric output/);
  await started; controller.abort(new Error("stop numeric output")); await rejection;
  assert.equal(writes, 1);
});

function borrowedInput(bytes: Uint8Array, width: number, synchronous = false): ByteSource {
  const window = Buffer.alloc(width);
  let offset = 0;
  const next = (): IteratorResult<Uint8Array> => {
    if (offset === bytes.length) {
      window.fill(0);
      return { done: true, value: undefined };
    }
    const length = Math.min(width, bytes.length - offset);
    window.set(bytes.subarray(offset, offset + length));
    offset += length;
    return { done: false, value: window.subarray(0, length) };
  };
  return { [Symbol.asyncIterator]() {
    return { next: async () => next(), ...(synchronous ? { tryNextSync: next } : {}) };
  } };
}

for (const args of [[], ["-r"], ["-k1,1n"]]) {
  for (const width of [2, 8]) {
    for (const synchronous of [false, true]) {
      test(`sort owns stdin before advancing or finalizing it: ${args.join(" ")}, width=${width}, synchronous=${synchronous}`, async () => {
        const ctx = await context(args);
        const result = await createSortCommand().execute({ ...ctx, stdin: borrowedInput(Buffer.from("2 b\n1 a\n"), width, synchronous) });
        assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
        assert.equal(Buffer.concat(ctx.output).toString(), args.includes("-r") ? "2 b\n1 a\n" : "1 a\n2 b\n");
      });
    }
  }
}

test("sort owns a repeated large first chunk before a scratch producer overwrites it", async () => {
  const sort = createSortCommand();
  const first = "z\n".repeat(128);
  const warmupContext = await context();
  const warmup = await sort.execute({ ...warmupContext, stdin: borrowedInput(Buffer.from(first), 256, true) });
  assert.equal(warmup.exitCode, 0, Buffer.concat(warmupContext.errors).toString());
  assert.equal(Buffer.concat(warmupContext.output).toString(), first);
  const ctx = await context();
  const result = await sort.execute({ ...ctx, stdin: borrowedInput(Buffer.from(first + "a\n".repeat(128)), 256, true) });
  assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
  assert.equal(Buffer.concat(ctx.output).toString(), "a\n".repeat(128) + first);
});

test("sort owns borrowed stdin when input exceeds the indexed fast-path size", async () => {
  const longRecord = "2 " + "b".repeat(65536) + "\n";
  const ctx = await context();
  const result = await createSortCommand().execute({ ...ctx, stdin: borrowedInput(Buffer.from(longRecord + "1 a\n"), 16384) });
  assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
  assert.equal(Buffer.compare(Buffer.concat(ctx.output), Buffer.from("1 a\n" + longRecord)), 0);
});

for (const args of [[], ["-f"]]) test(`sort ${args.join(" ")} batches completed output without mutating chunks or exceeding 64KiB`, async () => {
  const records = Array.from({ length: 5000 }, (_, index) => `record-${5000 - index}-${"x".repeat(40)}`);
  const expected = Buffer.from(records.sort().join("\n") + "\n");
  const writes: Uint8Array[] = [];
  const snapshots: Uint8Array[] = [];
  let activeWrites = 0;
  const ctx = await context(args);
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(records.reverse().join("\n") + "\n"), stdout: { async write(bytes) {
    assert.equal(++activeWrites, 1);
    writes.push(bytes);
    snapshots.push(Uint8Array.from(bytes));
    await Promise.resolve();
    activeWrites--;
  } } });
  assert.equal(result.exitCode, 0); assert.deepEqual(Buffer.concat(writes), expected);
  assert.deepEqual(writes, snapshots);
  // Batching must combine records, but downstream buffering may split a batch.
  assert.ok(writes.length > 0 && writes.length < records.length);
  assert.ok(writes.some(bytes => bytes.length > Math.max(...records.map(record => Buffer.byteLength(record) + 1))));
  for (const bytes of writes) assert.ok(bytes.length > 0 && bytes.length <= 65536);
});

test("sort awaits backpressure and aborts a blocked output without later writes", async () => {
  const controller = new AbortController(); let writes = 0;
  let first!: () => void;
  const started = new Promise<void>(resolve => { first = resolve; });
  const ctx = await context();
  const pending = createSortCommand().execute({ ...ctx, stdin: toByteSource("row\n".repeat(40000)), signal: controller.signal,
    stdout: { async write() { writes++; first(); await new Promise<void>(() => {}); } },
  });
  const rejection = assert.rejects(Promise.resolve(pending), /stop sorting/);
  await started; assert.equal(writes, 1); controller.abort(new Error("stop sorting")); await rejection;
  assert.equal(writes, 1);
});

test("sort -o reads before replacement and preserves binary output", async () => {
  const ctx = await context(["-z", "-o", "input", "input"]);
  const fs = ctx.fs;
  await writeFuseFile(fs, "/work/input", Buffer.from([255, 0, 128, 0, 65, 0]));
  const result = await createSortCommand().execute(ctx);
  assert.equal(result.exitCode, 0); assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/input")), Buffer.from([65, 0, 128, 0, 255, 0]));
});

for (const [label, flags, count, width] of [
  ["ordinary", [], 100, 25],
  ["unique", ["-u"], 100, 25],
  ["NUL", ["-z"], 100, 25],
  ["multiple batches", [], 1000, 25],
  ["oversized records", [], 2, 40000],
  ["empty", [], 0, 25],
] as const) test(`sort -o batches ${label} output through its owned file`, async t => {
  const delimiter = flags.some(flag => flag === "-z") ? "\0" : "\n";
  const rows = Array.from({ length: count }, (_, i) => String(i).padStart(6, "0").padEnd(width, "x"));
  const expected = Buffer.from(rows.length ? rows.join(delimiter) + delimiter : "");
  const input = Buffer.from(rows.toReversed().flatMap(row => flags.some(flag => flag === "-u") ? [row, row] : [row]).map(row => row + delimiter).join(""));
  const ctx = await context([...flags, "-o", "output", "input"]);
  await writeFuseFile(ctx.fs, "/work/input", input);
  await writeFuseFile(ctx.fs, "/work/output", Buffer.from("old output"));
  const initial = await statFusePath(ctx.fs, "/work/output");
  const write = ctx.fs.write!, release = ctx.fs.release;
  const writes: Uint8Array[] = [], snapshots: Uint8Array[] = [];
  let active = 0, closed = 0;
  ctx.fs.write = t.mock.fn(async (...args: Parameters<typeof write>) => {
    if ((await ctx.fs.getattr(args[0])).ino !== initial.ino) return write(...args);
    assert.equal(++active, 1);
    writes.push(args[3]); snapshots.push(args[3].slice());
    await nextTurn();
    try { return await write(...args); } finally { active--; }
  });
  t.mock.method(ctx.fs, "release", async (...args: Parameters<typeof release>) => {
    if ((await ctx.fs.getattr(args[0])).ino === initial.ino) closed++;
    return release(...args);
  });
  const result = await createSortCommand().execute(ctx);
  assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
  assert.equal(ctx.output.length, 0);
  assert.equal(ctx.errors.length, 0);
  assert.equal(closed, 1);
  assert.deepEqual(Buffer.from(await readFuseFile(ctx.fs, "/work/output")), expected);
  assert.deepEqual(Buffer.from(await readFuseFile(ctx.fs, "/work/input")), input);
  assert.equal((await statFusePath(ctx.fs, "/work/output")).ino, initial.ino);
  assert.deepEqual(writes, snapshots);
  // Whole fragments may leave space at the end of a batch.
  assert.ok(writes.length <= 2 * Math.ceil(expected.length / 16384));
  if (expected.length <= 16384) assert.equal(writes.length, expected.length ? 1 : 0);
  assert.ok(writes.every(bytes => bytes.length <= 16384));
});

test("sort -m -o retains incremental record and delimiter writes", async t => {
  const ctx = await context(["-m", "-o", "output"]);
  await writeFuseFile(ctx.fs, "/work/output", Buffer.from("old"));
  const { ino } = await statFusePath(ctx.fs, "/work/output");
  const write = ctx.fs.write!;
  const writes: string[] = [];
  ctx.fs.write = t.mock.fn(async (...args: Parameters<typeof write>) => {
    if ((await ctx.fs.getattr(args[0])).ino === ino) writes.push(Buffer.from(args[3]).toString());
    return write(...args);
  });
  assert.equal((await createSortCommand().execute({ ...ctx, stdin: toByteSource("a\nb\n") })).exitCode, 0);
  assert.deepEqual(writes, ["a", "\n", "b", "\n"]);
});

for (const limit of [100, 16384, 20000]) test(`sort -o admits buffered writes within a ${limit}-byte output budget`, async () => {
  const ctx = await context(["-o", "output"]);
  const cleanups: (() => void | Promise<void>)[] = [];
  const owned = { ...ctx, registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); } };
  let admitted = 0;
  bindFileOutputBudget(owned, sink => sink, async (bytes, write) => {
    if (bytes.length > limit - admitted) throw new FsError("EFBIG", { message: "output limit exceeded" });
    const count = await write(); admitted += count; return count;
  });
  const input = "a".repeat(19999) + "\n";
  const result = await createSortCommand().execute({ ...owned, stdin: toByteSource(input) });
  assert.equal(result.exitCode, limit === 20000 ? 0 : 2);
  assert.equal(admitted, limit === 100 ? 0 : limit);
  assert.equal(Buffer.from(await readFuseFile(ctx.fs, "/work/output")).toString(), input.slice(0, admitted));
  await Promise.all(cleanups.map(cleanup => cleanup()));
});

for (const operation of ["write", "flush", "release"] as const) test(`sort -o reports ${operation} failure and retires its output once`, async t => {
  const ctx = await context(["-o", "output"]);
  const release = ctx.fs.release;
  let closed = 0;
  t.mock.method(ctx.fs, "release", async (...args: Parameters<typeof release>) => {
    closed++;
    await release(...args);
    if (operation === "release") throw new FsError("EIO", { message: "release failed" });
  });
  if (operation !== "release") ctx.fs[operation] = t.mock.fn(async () => { throw new FsError("EIO", { message: `${operation} failed` }); });
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("b\na\n") });
  assert.equal(result.exitCode, 2);
  assert.equal(Buffer.concat(ctx.errors).toString(), `sort: ${operation === "write" ? "write" : "close"} failed: output: Input/output error\n`);
  assert.equal(closed, 1);
});

test("sort -o preserves buffered output preceding a record-read failure", async t => {
  const ctx = await context(["-k1", "-o", "output"]);
  const chunks = SortRecord.prototype.chunks;
  let emitted = 0;
  t.mock.method(SortRecord.prototype, "chunks", async function* (this: SortRecord) {
    if (++emitted === 2) throw new FsError("EIO", { message: "record read failed" });
    yield* chunks.call(this);
  });
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("b\na\n") });
  assert.equal(result.exitCode, 2);
  assert.equal(Buffer.concat(ctx.errors).toString(), "sort: EIO: record read failed\n");
  assert.equal(Buffer.from(await readFuseFile(ctx.fs, "/work/output")).toString(), "a\n");
});

test("sort -o retains a short write before failure without replaying the batch", async t => {
  const ctx = await context(["-o", "output"]);
  const write = ctx.fs.write!;
  let calls = 0;
  ctx.fs.write = t.mock.fn(async (...args: Parameters<typeof write>) => {
    if (++calls === 2) throw new FsError("EIO", { message: "write failed" });
    return write(args[0], args[1], args[2], args[3].subarray(0, 3), args[4]);
  });
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("bbbb\naaaa\n") });
  assert.equal(result.exitCode, 2);
  assert.equal(calls, 2);
  assert.equal(Buffer.from(await readFuseFile(ctx.fs, "/work/output")).toString(), "aaa");
});

test("sort -o cancels a backpressured write and drains its output handle", async t => {
  const ctx = await context(["-o", "output"]), controller = new AbortController();
  const release = ctx.fs.release;
  let started!: () => void;
  const writing = new Promise<void>(resolve => { started = resolve; });
  let writes = 0, closed = 0;
  ctx.fs.write = t.mock.fn(async (...args: Parameters<NonNullable<typeof ctx.fs.write>>) => {
    writes++; started();
    const signal = args[4]!.signal!;
    await new Promise<void>((_resolve, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    return 0;
  });
  t.mock.method(ctx.fs, "release", async (...args: Parameters<typeof release>) => { closed++; return release(...args); });
  const pending = createSortCommand().execute({ ...ctx, stdin: toByteSource("a".repeat(19999) + "\n"), signal: controller.signal });
  const rejection = assert.rejects(Promise.resolve(pending), /cancel named output/);
  await writing;
  assert.equal(writes, 1);
  controller.abort(new Error("cancel named output"));
  await rejection;
  assert.equal(writes, 1);
  assert.equal(closed, 1);
});

for (const destination of ["input", "alias"]) test(`ordinary sort -o ${destination} preserves input aliases and inode`, async () => {
  const ctx = await context(["-o", destination, "input"]);
  await writeFuseFile(ctx.fs, "/work/input", Buffer.from("b\na\n"));
  await linkFusePath(ctx.fs, "/work/input", "/work/alias");
  const initial = await statFusePath(ctx.fs, "/work/input");
  assert.equal((await createSortCommand().execute(ctx)).exitCode, 0);
  for (const path of ["/work/input", "/work/alias"]) {
    assert.equal(Buffer.from(await readFuseFile(ctx.fs, path)).toString(), "a\nb\n");
    assert.equal((await statFusePath(ctx.fs, path)).ino, initial.ino);
  }
});

for (const args of [[], ["-u"], ["-z", "-r"]]) test(`short byte records avoid per-record owners: ${args.join(" ")}`, async t => {
  const ctx = await context(args);
  const delimiter = args.includes("-z") ? "\0" : "\n";
  const rows = Array.from({ length: 4096 }, (_, i) => String((i * 65537) % 997).padStart(7, "0"));
  const expected = (args.includes("-u") ? [...new Set(rows)] : [...rows]).sort();
  if (args.includes("-r")) expected.reverse();
  let reads = 0, closes = 0;
  const read = SortRecord.prototype.read, close = SortRecord.prototype.close;
  t.mock.method(SortRecord.prototype, "read", function(this: SortRecord, ...args: Parameters<typeof read>) { reads++; return read.apply(this, args); });
  t.mock.method(SortRecord.prototype, "close", function(this: SortRecord) { closes++; return close.call(this); });
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(rows.join(delimiter)) });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(ctx.output).toString(), expected.join(delimiter) + delimiter);
  assert.equal(reads, 0);
  assert.equal(closes, 0);
});

for (const flags of [[], ["-u"], ["-z", "-r"]]) test(`packed byte sort spills once either table or payload fills: ${flags.join(" ")}`, async t => {
  t.mock.method(SortRecord.prototype, "read", () => { throw new Error("short spilled records must remain packed"); });
  for (const width of [0, 24]) {
    const ctx = await context(["-S", "1M", ...flags]);
    const separator = flags.includes("-z") ? "\0" : "\n";
    const rows = Array.from({ length: width ? 11000 : 21000 }, (_, i) => width ? String((i * 65537) % 997).padStart(width, "0") : "");
    const sorted = (flags.includes("-u") ? [...new Set(rows)] : [...rows]).sort();
    if (flags.includes("-r")) sorted.reverse();
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(rows.join(separator) + separator) });
    assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
    assert.equal(Buffer.concat(ctx.output).toString(), sorted.join(separator) + separator);
  }
});

test("packed byte sort resumes a split oversized record without rereading inputs", async () => {
  const ctx = await context(["-S", "1M", "-u"]);
  const rows = ["b", "a".repeat(19000), "a", "b", "z"];
  const bytes = Buffer.from(rows.join("\n"));
  const scratch = new Uint8Array(97);
  let closed = 0;
  const stdin = (async function* () {
    try {
      for (let offset = 0; offset < bytes.length; offset += scratch.length) {
        const part = bytes.subarray(offset, offset + scratch.length);
        scratch.set(part);
        yield scratch.subarray(0, part.length);
      }
    } finally { scratch.fill(255); closed++; }
  })();
  const result = await createSortCommand().execute({ ...ctx, stdin });
  assert.equal(result.exitCode, 0, Buffer.concat(ctx.errors).toString());
  assert.equal(Buffer.concat(ctx.output).toString(), [...new Set(rows)].sort().join("\n") + "\n");
  assert.equal(closed, 1);
});

test("registered cleanup cancels packed sorting after its input reader closes", async t => {
  const ctx = await context();
  let cleanup: (() => void | Promise<void>) | undefined;
  let inputClosed = false, cancelled = false;
  const charge = SortWork.prototype.charge;
  t.mock.method(SortWork.prototype, "charge", function(this: SortWork, units?: number) {
    if (inputClosed && !cancelled) {
      cancelled = true;
      return Promise.resolve(cleanup!());
    }
    return charge.call(this, units);
  });
  const result = await createSortCommand().execute({ ...ctx,
    registerCleanup(callback) { cleanup = callback; },
    stdin: (async function* () { try { yield Buffer.from("c\nb\na\n"); } finally { inputClosed = true; } })(),
  });
  assert.equal(result.exitCode, 2);
  assert.equal(Buffer.concat(ctx.output).length, 0);
  assert.match(Buffer.concat(ctx.errors).toString(), /ECANCELED/);
});

// Compact observations from GNU coreutils sort 9.4, LC_ALL=C.
for (const [args, stdin, stderr, exitCode] of [
  [["-c"], "b\na\n", "sort: -:2: disorder: a\n", 1],
  [["-c", "-"], "b\na", "sort: -:2: disorder: a\n", 1],
  [["-cz"], "b\0a\0", "sort: -:2: disorder: a\0", 1],
  [["--chec=quiet"], "b\na\n", "", 1],
  [["--check=q"], "b\na\n", "", 1],
  [["--check=silent"], "b\na\n", "", 1],
  [["--check=diagnose-first"], "b\na\n", "sort: -:2: disorder: a\n", 1],
  [["--check"], "a\nb\n", "", 0],
  [["-C"], "b\na\n", "", 1],
  [["--check=quiet", "--check"], "b\na\n", "sort: options '-cC' are incompatible\n", 2],
  [["--check", "missing"], "", "sort: open failed: missing: No such file or directory\n", 2],
  [["-C", "missing"], "", "sort: open failed: missing: No such file or directory\n", 2],
  [["missing"], "", "sort: cannot read: missing: No such file or directory\n", 2],
  [["-m", "a b"], "", "sort: cannot read: 'a b': No such file or directory\n", 2],
  [["."], "", "sort: read failed: .: Is a directory\n", 2],
  [["-c", "."], "", "sort: read failed: .: Is a directory\n", 2],
  [["-o", "missing/out"], "b\na\n", "sort: open failed: missing/out: No such file or directory\n", 2],
  [["--files0-from=missing"], "", "sort: open failed: missing: No such file or directory\n", 2],
  [["-R", "--random-source=missing"], "", "sort: open failed: missing: No such file or directory\n", 2],
] as const) {
  test(`GNU check/error output: ${args.join(" ")}`, async () => {
    const ctx = await context(args);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(stdin) });
    assert.equal(result.exitCode, exitCode);
    assert.equal(Buffer.concat(ctx.output).toString(), "");
    assert.equal(Buffer.concat(ctx.errors).toString(), stderr);
    assert.deepEqual(await readFuseDirectory(ctx.fs, "/work"), []);
  });
}

for (const args of [["-o", "--check=quiet"], ["--output", "--check=quiet"], ["-no", "--check=quiet"]]) {
  test(`GNU check/error values remain filenames: ${args.join(" ")}`, async () => {
    const ctx = await context(args);
    const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource("2\n1\n") });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(ctx.output).toString(), "");
    assert.equal(Buffer.concat(ctx.errors).toString(), "");
    assert.equal(Buffer.from(await readFuseFile(ctx.fs, "/work/--check=quiet")).toString(), "1\n2\n");
    assert.deepEqual((await readFuseDirectory(ctx.fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["--check=quiet"]);
  });
}

test("GNU check/error names and record bytes survive diagnostics", async () => {
  const ctx = await context(["-c", "--", "--check=quiet"]);
  const offending = Buffer.from([97, 0, 255, 9, 13]);
  await writeFuseFile(ctx.fs, "/work/--check=quiet", Buffer.concat([Buffer.from("b\n"), offending]));
  const result = await createSortCommand().execute(ctx);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(Buffer.concat(ctx.errors), Buffer.concat([Buffer.from("sort: --check=quiet:2: disorder: "), offending, Buffer.from("\n")]));
  assert.equal(Buffer.concat(ctx.output).length, 0);
});

test("GNU check/error streams spilled records and releases scratch storage", async () => {
  const ctx = await context(["-c", "-S1M"]);
  const record = "a".repeat(300_000);
  const result = await createSortCommand().execute({ ...ctx, stdin: toByteSource(`b\n${record}\n`) });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.concat(ctx.output).length, 0);
  assert.equal(Buffer.concat(ctx.errors).toString(), `sort: -:2: disorder: ${record}\n`);
  assert.ok(ctx.errors.every(chunk => chunk.length <= 16_384));
  assert.deepEqual(await readFuseDirectory(ctx.fs, "/work"), []);
});
