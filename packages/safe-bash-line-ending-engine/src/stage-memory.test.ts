import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createOutputOperation, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, settings, type ConversionOptions, type LineEndingLimits } from "./internal.js";
import { Lifecycle } from "./io.js";
import { Files, Stage } from "./stage.js";

const options: ConversionOptions = {
  keepBom: false, addBom: false, keepUtf16: false, assume: "bytes", force: false,
  quiet: true, newline: false, sevenBit: false, mac: false, keepDate: false,
  newFile: true, addEol: false, verbose: false, allowChown: true,
};

async function setup(t: TestContext, limits: Partial<LineEndingLimits>, memoryBudget?: CommandContext["memoryBudget"]) {
  const fs = createMemoryFuseFileSystem();
  const caller = new AbortController();
  const context: CommandContext = {
    command: "dos2unix", args: [], fs, cwd: "/", env: {}, signal: caller.signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    ...(memoryBudget ? { memoryBudget } : {}),
  };
  const output = createOutputOperation(context, context.stdout);
  const admission = { closed: false };
  const budget = new Budget(context, settings({ limits }), output.signal, caller.signal, admission);
  const life = new Lifecycle(budget, output, context.stdout, caller.signal, admission);
  t.after(async () => { await output.close(); await fs.destroy(); });
  const files = new Files(life);
  await writeFuseFile(fs, "/in", new TextEncoder().encode("ABCD"));
  const input = (await files.stat("/in"))!.attr;
  const stage = new Stage(files, "/out", undefined);
  await stage.open(false);
  await stage.append(new TextEncoder().encode("ABCD"));
  return { fs, budget, output, caller, stage, input };
}

for (const [chunkSize, maxBufferedBytes, retained, maximum] of [
  [1, 1, 0, 1], [4, 5, 3, 2], [3, 8, 0, 3], [Infinity, Infinity, 0, 16_384], [100_000, Infinity, 0, 65_536],
] as const) {
  test(`publication bounds reads and preserves short chunks: ${chunkSize}/${maxBufferedBytes}/${retained}`, async t => {
    const { fs, budget, stage, input } = await setup(t, { chunkSize, maxBufferedBytes });
    budget.retain(retained);
    const requests: number[] = [];
    const read = fs.read.bind(fs);
    const probe = t.mock.method(fs, "read", async (...[ino, fh, position, size, opts]: Parameters<typeof fs.read>) => {
      requests.push(size);
      return read(ino, fh, position, Math.min(size, 1), opts);
    });
    await stage.publish(input, options);
    probe.mock.restore();
    assert.deepEqual(requests, Array(5).fill(maximum));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "ABCD");
    if (Number.isFinite(maxBufferedBytes)) {
      budget.retain(maxBufferedBytes - retained);
      budget.retain(-maxBufferedBytes);
    }
  });
}

test("publication with no remaining budget rejects before reading or copying", async t => {
  const { fs, budget, stage, input } = await setup(t, { chunkSize: 4, maxBufferedBytes: 4 });
  budget.retain(4);
  const read = t.mock.method(fs, "read");
  await assert.rejects(stage.publish(input, options), /buffered bytes limit exceeded/);
  assert.equal(read.mock.callCount(), 0);
  budget.retain(-4);
});

test("publication rechecks the budget after the asynchronous read before owning bytes", async t => {
  const { fs, budget, stage, input } = await setup(t, { chunkSize: 4, maxBufferedBytes: 4 });
  const read = fs.read.bind(fs);
  t.mock.method(fs, "read", async (...args: Parameters<typeof fs.read>) => {
    const bytes = await read(...args);
    budget.retain(1);
    return bytes;
  });
  await assert.rejects(stage.publish(input, options), /buffered bytes limit exceeded/);
  budget.retain(3);
  budget.retain(-4);
});

test("publication rejects a provider chunk exceeding the requested maximum", async t => {
  const { fs, stage, input } = await setup(t, { chunkSize: 1, maxBufferedBytes: 4 });
  let reads = 0;
  t.mock.method(fs, "read", async () => new TextEncoder().encode(reads++ ? "" : "ABCD"));
  await assert.rejects(stage.publish(input, options), { code: "EIO" });
});

for (const outcome of ["success", "failure", "cancel"] as const) {
  test(`publication owns and charges bytes until consumer settlement: ${outcome}`, async t => {
    let live = 0;
    const { fs, budget, output, caller, stage, input } = await setup(t, { chunkSize: 4, maxBufferedBytes: 4 }, {
      reserve(bytes) { live += bytes; return () => { live -= bytes; }; },
    });
    const bytes = new TextEncoder().encode("ABCD");
    t.mock.method(fs, "read", async () => bytes);
    const reason = new Error("publication interrupted");
    await writeFuseFile(fs, "/out", new Uint8Array());
    // Deliberately leave the source suspended: Stage owns closing it when the consumer settles.
    fs.publish = async (parent, name, source) => {
      const next = await source[Symbol.asyncIterator]().next();
      bytes.fill(0);
      assert.deepEqual(next.value, new TextEncoder().encode("ABCD"));
      assert.equal(live, 4);
      assert.throws(() => budget.retain(1), /buffered bytes limit exceeded/);
      if (outcome === "cancel") caller.abort(reason);
      if (outcome !== "success") throw reason;
      return fs.lookup(parent, name);
    };
    if (outcome === "success") await stage.publish(input, options);
    else await assert.rejects(stage.publish(input, options), error => error === reason);
    assert.equal(live, 0);
    budget.retain(4);
    budget.retain(-4);
    const release = t.mock.method(fs, "release");
    await output.close();
    assert.equal(release.mock.callCount(), 1);
  });
}

test("publication refuses shared admission before yielding its owned copy", async t => {
  const refused = new Error("shared memory refused");
  const { fs, stage, input } = await setup(t, {}, { reserve() { throw refused; } });
  let yielded = false;
  fs.publish = async (_parent, _name, source) => {
    for await (const ignoredBytes of source) yielded = true;
    throw new Error("unexpected publication");
  };
  await assert.rejects(stage.publish(input, options), error => error === refused);
  assert.equal(yielded, false);
});
