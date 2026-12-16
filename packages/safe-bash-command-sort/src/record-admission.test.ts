import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError, toByteSource, type ByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createSortCommand } from "./index.js";
import { SortRecordBudget } from "./sort-admission.js";

const originalAdmit = SortRecordBudget.prototype.admit;
const originalUint8Array = Uint8Array;

for (const args of [[], ["-c"]]) test(`sort ${args.join(" ")} does not copy later refused payload from an admitted record's chunk`, async context => {
  const input = Buffer.from("a\n" + "b".repeat(113) + "\n");
  const copied: number[] = [];
  const set = Uint8Array.prototype.set;
  context.mock.method(Uint8Array.prototype, "set", function(this: Uint8Array, source: ArrayLike<number>, offset?: number) {
    if (source instanceof Uint8Array && source.buffer === input.buffer) copied.push(source.length);
    return set.call(this, source, offset);
  });
  context.mock.method(SortRecordBudget.prototype, "admit", function(this: SortRecordBudget, length: number) {
    if (length === 113) throw new FsError("EFBIG", { message: "sort buffer limit exceeded" });
    originalAdmit.call(this, length);
  });
  // Typed-array constructors copy without calling the observable set method.
  globalThis.Uint8Array = new Proxy(originalUint8Array, { construct(target, argumentsList, newTarget) {
    const source: unknown = argumentsList[0];
    if (source instanceof originalUint8Array && source.buffer === input.buffer) copied.push(source.length);
    return Reflect.construct(target, argumentsList, newTarget);
  } });
  const result = await (async () => {
    try { return await execute(args, { async *[Symbol.asyncIterator]() { yield input; } }); }
    finally { globalThis.Uint8Array = originalUint8Array; }
  })();
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout.length, 0);
  assert.deepEqual(copied, [1], "only the first admitted record may be copied");
  assert.equal(Uint8Array, originalUint8Array);
});

async function execute(args: readonly string[], stdin: ByteSource, fs = createMemoryFuseFileSystem(), signal = new AbortController().signal) {
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  const definition = createSortCommand();
  const result = await definition.execute({
    command: "sort", args, stdin, fs: fs, signal, cwd: "/", env: {},
    stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
    stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

for (const args of [[], ["-u"], ["-n"], ["-k1,1"], ["-c"], ["-cu"], ["-z"]]) {
  for (const shape of ["one chunk", "fragmented", "unterminated"] as const) {
    test(`sort ${args.join(" ")} admits ${shape} completed records before allocation`, async context => {
      const delimiter = args.includes("-z") ? 0 : 10;
      const record = Buffer.alloc(113, 98);
      const chunks = shape === "one chunk"
        ? [Buffer.concat([Buffer.from([97, delimiter]), record, Buffer.from([delimiter])])]
        : [Buffer.concat([Buffer.from([97, delimiter]), record.subarray(0, 57)]),
          Buffer.concat([record.subarray(57), Buffer.from(shape === "unterminated" ? [] : [delimiter])])];
      const admissions: number[] = [];
      let refuse = true, allocations = 0, closed = 0;
      SortRecordBudget.prototype.admit = function (byteLength) {
        admissions.push(byteLength);
        if (refuse && byteLength === record.length) throw new FsError("EFBIG", { message: "sort buffer limit exceeded" });
        originalAdmit.call(this, byteLength);
      };
      globalThis.Uint8Array = new Proxy(originalUint8Array, { construct(target, argumentsList, newTarget) {
        const input: unknown = argumentsList[0];
        if (input === record.length || input instanceof originalUint8Array && input.byteLength === record.length) allocations++;
        return Reflect.construct(target, argumentsList, newTarget);
      } });
      context.after(() => { SortRecordBudget.prototype.admit = originalAdmit; globalThis.Uint8Array = originalUint8Array; });
      const source = async function* () { try { yield* chunks; } finally { closed++; } };
      const result = await execute(args, source());
      assert.equal(result.exitCode, 2);
      assert.equal(result.stderr, "sort: EFBIG: sort buffer limit exceeded\n");
      assert.equal(result.stdout.length, 0);
      assert.deepEqual(admissions, [1, 113]);
      assert.equal(allocations, 0, "refusal precedes completed-record copy or concatenation");
      assert.equal(closed, 1);
      refuse = false;
      const control = await execute(args, source());
      assert.equal(control.exitCode, 0, control.stderr);
      if (args.includes("-n") || args.includes("-k1,1") || args.includes("-c") || args.includes("-cu")) {
        assert(allocations > 0, "the observer must see admitted completed-record allocation");
      } else {
        assert.equal(allocations, 0, "packed records need no individual payload allocation");
        assert(control.stdout.length > 0);
      }
      assert.equal(closed, 2);
    });
  }
}

test("sort shares one record budget across operands and preserves output on refusal", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/one", Buffer.from("a\n"));
  await writeFuseFile(fs, "/two", Buffer.from("b\n"));
  await writeFuseFile(fs, "/out", Buffer.from("unchanged"));
  const owners = new Set<SortRecordBudget>();
  let calls = 0;
  SortRecordBudget.prototype.admit = function (length) {
    owners.add(this);
    if (++calls === 2) throw new FsError("EFBIG", { message: "sort buffer limit exceeded" });
    originalAdmit.call(this, length);
  };
  context.after(() => { SortRecordBudget.prototype.admit = originalAdmit; });
  const result = await execute(["-o", "/out", "/one", "/two"], toByteSource(""), fs);
  assert.equal(result.exitCode, 2);
  assert.equal(calls, 2);
  assert.equal(owners.size, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "unchanged");
});

for (const args of [["-c"], ["-cu"]]) {
  test(`sort ${args.join(" ")} stops on disorder before admitting later records`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/one", Buffer.from(args.includes("-cu") ? "a\na\nc\n" : "b\na\nc\n"));
    const admissions: number[] = [];
    SortRecordBudget.prototype.admit = function (length) { admissions.push(length); originalAdmit.call(this, length); };
    context.after(() => { SortRecordBudget.prototype.admit = originalAdmit; });
    const result = await execute([...args, "/one"], toByteSource(""), fs);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "sort: disorder at record 2\n");
    assert.deepEqual(admissions, [1, 1]);
  });
}

test("sort check mode keeps delimiter accounting and raw producer bytes", async context => {
  const admissions: number[] = [];
  SortRecordBudget.prototype.admit = function (length) { admissions.push(length); originalAdmit.call(this, length); };
  context.after(() => { SortRecordBudget.prototype.admit = originalAdmit; });
  const buffer = Buffer.alloc(3);
  const stdin = (async function* () {
    try {
      buffer.set([97, 255, 0]); yield buffer;
      buffer.set([98, 128, 0]); yield buffer;
      buffer[0] = 99; yield buffer.subarray(0, 1);
    } finally { buffer.fill(0); }
  })();
  const result = await execute(["-cz"], stdin);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(admissions, [2, 2, 1]);
});

test("sort admission fixtures restore constructors and methods", () => {
  assert.equal(SortRecordBudget.prototype.admit, originalAdmit);
  assert.equal(globalThis.Uint8Array, originalUint8Array);
});
