import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { ResolvedFusePath } from "@poe-code/safe-fs";
import { type CommandContext, type FuseInode } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { planOperands, verifyOperandDestinations, type Operand } from "./files.js";
import { parseOptions } from "./options.js";

const encode = (value: string) => new TextEncoder().encode(value);
function entry(path: string): ResolvedFusePath {
  return { ino: Object.freeze({}) as FuseInode, attr: { type: "file", size: 0n },
    canonicalPath: new BytePath(encode(path)), ancestors: [], async forget() {} };
}
function fixture(count: number) {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  let live = 0, peak = 0, reservations = 0, reads = 0, decodes = 0;
  const context: CommandContext = { command: "gzip", args: [], cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("unexpected output"); } }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) {
      reservations++;
      live += bytes;
      peak = Math.max(peak, live);
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= bytes; };
    } },
  };
  const parent = entry("/dir");
  const plans: Operand[] = Array.from({ length: count }, (_, index) => {
    const path = new BytePath(encode("/dir"));
    const bytes = path.bytes.bind(path);
    path.bytes = () => { decodes++; return bytes(); };
    return { fs, source: `/dir/in${index}`, destination: `/dir/out${index}`,
      get realSource() { reads++; return `/dir/in${index}`; },
      sourceEntry: entry(`/dir/in${index}`),
      destinationParent: { ...parent, canonicalPath: path, name: encode(`out${index}`), trailingSlash: false }, async release() {} };
  });
  return { context, controller, plans, get live() { return live; }, get peak() { return peak; },
    get reservations() { return reservations; }, get reads() { return reads; }, get decodes() { return decodes; } };
}

for (const count of [2, 4, 8, 128]) test(`destination validation does linear identity work for ${count} plans`, async t => {
  const f = fixture(count);
  t.after(() => f.context.fs.destroy());
  await verifyOperandDestinations(f.context, f.plans);
  assert.ok(f.reads <= 2 * count, `source reads: ${f.reads}`);
  assert.equal(f.decodes, count);
  assert.ok(f.reservations > 0);
  assert.equal(f.live, 0);
});

for (const failure of ["abort", "budget", "admission"] as const) test(`${failure} stops before inspecting source identities`, async t => {
  const f = fixture(2);
  t.after(() => f.context.fs.destroy());
  const reason = new Error(failure);
  if (failure === "abort") f.controller.abort(reason);
  const context = { ...f.context,
    ...(failure === "budget" ? { checkBudget() { throw reason; } } : {}),
    ...(failure === "admission" ? { memoryBudget: { reserve() { throw reason; } } } : {}),
  };
  await assert.rejects(verifyOperandDestinations(context, f.plans), error => error === reason);
  assert.equal(f.reads, 0);
  assert.equal(f.decodes, 0);
  assert.equal(f.live, 0);
});

for (const pass of ["sizing", "sources", "destinations"] as const) {
  test(`validation cooperatively cancels during ${pass}`, async t => {
    const f = fixture(768);
    t.after(() => f.context.fs.destroy());
    const reason = new Error(pass);
    let checkpoints = 0;
    registerYieldCheckpoint(f.controller.signal, () => {
      checkpoints++;
      if ((pass === "sizing" && f.reservations === 0)
        || (pass === "sources" && f.reads > 0 && f.decodes === 0)
        || (pass === "destinations" && f.decodes > 0)) f.controller.abort(reason);
    });
    await assert.rejects(verifyOperandDestinations(f.context, f.plans), error => error === reason);
    assert.ok(checkpoints > 0);
    assert.ok(f.decodes < f.plans.length);
    assert.equal(f.live, 0);
  });
}

for (const collision of ["inode", "path", "duplicate", "bom", "unicode"] as const) {
  test(`validation preserves ${collision} collisions and releases the index`, async t => {
    const f = fixture(2);
    t.after(() => f.context.fs.destroy());
    const first = f.plans[0]!, second = f.plans[1]!;
    if (collision === "inode") f.plans[0] = { ...first, destinationEntry: second.sourceEntry! };
    if (collision === "path" || collision === "bom") f.plans[0] = { ...first,
      destinationParent: { ...first.destinationParent!, name: encode(`${collision === "bom" ? "\ufeff" : ""}in1`) } };
    if (collision === "duplicate" || collision === "unicode") {
      const name = encode(collision === "unicode" ? "é😀" : "out0");
      f.plans[0] = { ...first, destinationParent: { ...first.destinationParent!, name } };
      f.plans[1] = { ...second, destinationParent: { ...second.destinationParent!, name: name.slice() } };
    }
    await assert.rejects(verifyOperandDestinations(f.context, f.plans), error => {
      assert.equal((error as { code: string }).code, "EINVAL");
      assert.ok((error as Error).message.includes(collision === "duplicate" || collision === "unicode"
        ? "multiple operands share a destination path" : "overlapping input/output operands"));
      return true;
    });
    assert.equal(f.live, 0);
  });
}

test("destination identity preserves BOM bytes and parent inode identity", async t => {
  const f = fixture(3);
  t.after(() => f.context.fs.destroy());
  f.plans[1] = { ...f.plans[1]!, destinationParent: { ...f.plans[0]!.destinationParent!, name: encode("\ufeffout0") } };
  f.plans[2] = { ...f.plans[2]!, destinationParent: { ...f.plans[0]!.destinationParent!, ino: entry("/other").ino } };
  await verifyOperandDestinations(f.context, f.plans);
  assert.equal(f.live, 0);
});

for (const firstMatch of [true, false]) test(`malformed names preserve first-inode short circuit (${firstMatch})`, async t => {
  const f = fixture(2);
  t.after(() => f.context.fs.destroy());
  f.plans[0] = { ...f.plans[0]!, destinationEntry: f.plans[firstMatch ? 0 : 1]!.sourceEntry!,
    destinationParent: { ...f.plans[0]!.destinationParent!, name: Uint8Array.of(255) } };
  await assert.rejects(verifyOperandDestinations(f.context, f.plans), firstMatch ? { code: "EINVAL" } : TypeError);
  assert.equal(f.live, 0);
});

test("path read failures and late budget failures release index admission", async t => {
  const f = fixture(2);
  t.after(() => f.context.fs.destroy());
  const reason = new Error("path read");
  f.plans[1]!.destinationParent!.canonicalPath.bytes = () => { throw reason; };
  await assert.rejects(verifyOperandDestinations(f.context, f.plans), error => error === reason);
  assert.equal(f.live, 0);
  await assert.rejects(verifyOperandDestinations({ ...f.context, checkBudget() {
    if (f.live > 0) throw reason;
  } }, f.plans), error => error === reason);
  assert.equal(f.live, 0);
});

test("long destination names are included in working-memory admission", async t => {
  const f = fixture(2);
  t.after(() => f.context.fs.destroy());
  await verifyOperandDestinations(f.context, f.plans);
  const initial = f.peak;
  f.plans[0] = { ...f.plans[0]!, destinationParent: { ...f.plans[0]!.destinationParent!, name: encode("x".repeat(8192)) } };
  await verifyOperandDestinations(f.context, f.plans);
  assert.ok(f.peak >= initial + 8192);
  assert.equal(f.live, 0);
});

test("stdout-only operands need no index admission", async t => {
  const f = fixture(2);
  t.after(() => f.context.fs.destroy());
  await verifyOperandDestinations({ ...f.context, memoryBudget: { reserve() { assert.fail("no destinations"); } } },
    f.plans.map(plan => ({ fs: plan.fs, source: plan.source, sourceEntry: plan.sourceEntry!, release: plan.release })));
});

for (const failure of ["collision", "admission", "budget", "abort"] as const) {
  test(`planning releases retained filesystem entries after validation ${failure}`, async t => {
    const f = fixture(0);
    t.after(() => f.context.fs.destroy());
    const memory = f.context.fs;
    await writeFuseFile(memory, "/input", encode("input"));
    let lookups = 0, forgets = 0;
    const reason = new Error(failure);
    const context: CommandContext = { ...f.context, fs: { ...memory,
      async lookup(...args) { const result = await memory.lookup(...args); lookups++; return result; },
      async forget(ino, count) { forgets += count; return memory.forget(ino, count); },
      async destroy() { assert.fail("borrowed filesystem destroyed"); },
    },
    ...(failure === "admission" ? { memoryBudget: { reserve() { throw reason; } } } : {}),
    ...(failure === "budget" || failure === "abort" ? { checkBudget() {
      if (failure === "abort") f.controller.abort(reason);
      else throw reason;
    } } : {}),
    };
    await assert.rejects(planOperands(context, parseOptions("gzip", ["-k", "/input", "/input"])),
      failure === "collision" ? { code: "EINVAL" } : error => error === reason);
    assert.ok(lookups > 0);
    assert.equal(lookups, forgets);
    assert.equal(f.live, 0);
  });
}

for (const pass of ["sources", "destinations"] as const) test(`execution budget interrupts ${pass}`, async t => {
  const f = fixture(768);
  t.after(() => f.context.fs.destroy());
  const reason = new Error("execution budget");
  await assert.rejects(verifyOperandDestinations({ ...f.context, checkBudget() {
    if (pass === "sources" ? f.reads >= 256 : f.decodes >= 256) throw reason;
  } }, f.plans), error => error === reason);
  assert.ok(f.decodes < f.plans.length);
  assert.equal(f.live, 0);
});

test("malformed canonical parent paths release admission", async t => {
  const f = fixture(2);
  t.after(() => f.context.fs.destroy());
  f.plans[0] = { ...f.plans[0]!, destinationParent: { ...f.plans[0]!.destinationParent!,
    canonicalPath: new BytePath(Uint8Array.of(47, 255)) } };
  await assert.rejects(verifyOperandDestinations(f.context, f.plans), TypeError);
  assert.equal(f.live, 0);
});
