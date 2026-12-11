import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { type CommandContext, toByteSource } from "safe-bash-contracts";
import { createSortCommand } from "./index.js";
import { SortRecord, SortStorage } from "./records.js";

function context(args: readonly string[], input: Uint8Array): CommandContext & { output: Uint8Array[] } {
  const output: Uint8Array[] = [];
  return {
    command: "sort", args, fs: createMemoryFuseFileSystem(), cwd: "/", env: { LC_ALL: "C" },
    signal: new AbortController().signal, stdin: toByteSource(input), output,
    stdout: { async write(bytes) { output.push(new Uint8Array(bytes)); } },
    stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
    onInternalError(error) { throw error; },
  };
}

for (const flag of ["-f", "-d", "-i", "-fdi"]) {
  test(`large ${flag} comparisons stop after the first unequal page without scratch copies`, async t => {
    const length = flag === "-fdi" ? 2 * 1024 * 1024 : 128 * 1024;
    const rows = ["b", "a"].map(prefix => Buffer.from(prefix + "x".repeat(length) + "\n"));
    const ctx = context([flag, "-S1M"], Buffer.concat(rows));
    const opened = ctx.fs.createAnonymous = t.mock.fn(ctx.fs.createAnonymous!);
    const released = t.mock.method(ctx.fs, "release");
    const acquire = t.mock.method(SortStorage.prototype, "acquire");
    const read = SortRecord.prototype.read;
    let bytesRead = 0;
    t.mock.method(SortRecord.prototype, "read", async function (this: SortRecord, ...args: Parameters<typeof read>) {
      const bytes = await read.apply(this, args);
      bytesRead += bytes.length;
      return bytes;
    });
    const result = await createSortCommand().execute(ctx);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(Buffer.concat(ctx.output), Buffer.concat([...rows].reverse()));
    assert.equal(acquire.mock.callCount(), 2, "only the two original records need stores");
    assert.ok(opened.mock.callCount() > 0, "the explicit budget must spill records");
    assert.equal(released.mock.callCount(), opened.mock.callCount());
    assert.ok(bytesRead <= rows.reduce((total, row) => total + row.length - 1, 0) + 2 * 16 * 1024,
      "comparison must not read the full records before finding their first-byte difference");
  });
}

const page = 16 * 1024;
// Row orders recorded from GNU coreutils sort 9.4 in the C locale.
for (const { args, order } of [
  { args: ["-f"], order: [11, 4, 3, 8, 9, 5, 2, 6, 0, 7, 1, 10 ] },
  { args: ["-d"], order: [4, 5, 8, 9, 1, 11, 3, 2, 10, 0, 6, 7 ] },
  { args: ["-i"], order: [4, 9, 5, 2, 1, 11, 3, 10, 6, 0, 8, 7 ] },
  { args: ["-fdi"], order: [4, 5, 8, 9, 11, 3, 2, 10, 7, 6, 1, 0 ] },
  { args: ["-fdi", "-z"], order: [4, 5, 8, 9, 3, 11, 2, 10, 7, 6, 1, 0 ] },
  { args: ["-fdr"], order: [0, 1, 6, 7, 10, 2, 3, 11, 9, 8, 5, 4 ] },
  { args: ["-fs"], order: [11, 4, 3, 8, 9, 5, 2, 6, 0, 7, 1, 10 ] },
  { args: ["-fu"], order: [11, 4, 3, 8, 9, 5, 2, 6, 0, 7, 1, 10 ] },
  { args: ["-dis"], order: [4, 5, 8, 9, 1, 2, 3, 10, 11, 0, 6, 7 ] },
  { args: ["-bf"], order: [11, 4, 3, 5, 2, 6, 0, 8, 9, 7, 1, 10 ] },
  { args: ["-t:", "-k2,2f", "-k1,1r"], order: [3, 2, 0, 1 ] },
  { args: ["-df", "-t:", "-k2,2"], order: [3, 2, 1, 0 ] },
  { args: ["-f", "-t:", "-k2,2i"], order: [2, 1, 3, 0 ] },
]) {
  test(`transformed page boundaries and ties match native sort (${args.join(" ")})`, async () => {
    const rows = [
      "z:" + "a".repeat(page - 1) + "!B", "y:" + "A".repeat(page - 1) + "b",
      "x:" + "!".repeat(2 * page) + "a", "w:" + "\x01".repeat(2 * page) + "a",
      "v:" + "\x01".repeat(2 * page), "u:" + "!".repeat(2 * page),
      "t:" + "a!".repeat(page) + "C", "s:" + "a".repeat(page) + "b",
      "r:\t" + "a".repeat(page), "q: " + "a".repeat(page),
      "p:" + "\xff".repeat(page) + "a", "o:" + "\0".repeat(page) + "a",
    ];
    const delimiter = args.includes("-z") ? "\0" : "\n";
    const selected = (args.includes("-t:") ? rows.slice(0, 4) : rows.map(row => row.slice(2)))
      .map(row => delimiter === "\0" ? row.replaceAll("\0", "\x02") : row);
    const input = Buffer.from(selected.join(delimiter) + delimiter, "latin1");
    const expected = Buffer.from(order.map(index => selected[index]).join(delimiter) + delimiter, "latin1");
    const ctx = context(args, input);
    assert.equal((await createSortCommand({ limits: { memoryBytes: 1024 * 1024 } }).execute(ctx)).exitCode, 0);
    assert.deepEqual(Buffer.concat(ctx.output), expected);
  });
}

for (const [flag, order] of [
  ["-fn", [2, 1, 0, 3]],
  ["-fg", [1, 0, 2, 3]],
  ["-fh", [2, 1, 0, 3]],
  ["-fM", [2, 3, 0, 1]],
  ["-fV", [3, 1, 0, 2]],
  ["-diV", [3, 2, 1, 0]],
] as const) {
  test(`large transformed specialized ordering matches native sort (${flag})`, async () => {
    const rows = ["jan2", "Feb10", "-12", "3k"].map(token => token + "x".repeat(page) + "\n");
    const input = Buffer.from(rows.join(""));
    const expected = Buffer.from(order.map(index => rows[index]).join(""));
    const ctx = context([flag], input);
    assert.equal((await createSortCommand().execute(ctx)).exitCode, 0);
    assert.deepEqual(Buffer.concat(ctx.output), expected);
  });
}

for (const [flag, env] of [["-fdiR", { LC_ALL: "C" }], ["-fdi", { LC_ALL: "en_US.UTF-8" }]] as const) {
  test(`transformed ${flag} ordering in ${env.LC_ALL} is independent of the spill threshold`, async t => {
    t.mock.method(Math, "random", () => 0.5);
    const input = Buffer.from(["a!", "B", "a\x01", "c", "!!"].map(key => key + "x".repeat(8000) + "\n").join(""));
    const outputs: Buffer[] = [];
    for (const budget of ["1M", "8M"]) {
      const ctx = context([flag, "-s", "-S", budget], input);
      assert.equal((await createSortCommand().execute({ ...ctx, env })).exitCode, 0);
      outputs.push(Buffer.concat(ctx.output));
    }
    assert.deepEqual(outputs[0], outputs[1]);
  });
}

for (const [flag, byte] of [["-f", 97], ["-d", 33], ["-i", 1]] as const) {
  test(`large ${flag} scans cancel between pages and release spilled input`, async t => {
    const row = Buffer.alloc(512 * 1024, byte);
    row[row.length - 1] = 10;
    const ctx = context([flag, "-S1M"], Buffer.concat([row, row]));
    const controller = new AbortController(), reason = new Error("cancel comparison");
    const opened = ctx.fs.createAnonymous = t.mock.fn(ctx.fs.createAnonymous!);
    const released = t.mock.method(ctx.fs, "release");
    const read = SortRecord.prototype.read;
    let pages = 0;
    t.mock.method(SortRecord.prototype, "read", async function (this: SortRecord, ...args: Parameters<typeof read>) {
      const bytes = await read.apply(this, args);
      if (++pages === 2) controller.abort(reason);
      return bytes;
    });
    await assert.rejects(Promise.resolve(createSortCommand().execute({ ...ctx, signal: controller.signal })), error => error === reason);
    assert.equal(pages, 2);
    assert.equal(ctx.output.length, 0);
    assert.ok(opened.mock.callCount() > 0);
    assert.equal(released.mock.callCount(), opened.mock.callCount());
  });
}
