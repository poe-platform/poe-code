import assert from "node:assert/strict";
import test from "node:test";
import { Budget, Bytes, LimitError } from "./budget.js";
import type { Cell } from "./csv.js";
import { defaultLimits } from "./options.js";
import { Writer } from "./writer.js";

function cell(decoded: readonly number[], raw = decoded, faithful = true): Cell {
  const budget = new Budget(defaultLimits, new AbortController().signal);
  const result = { decoded: new Bytes(budget), raw: new Bytes(budget), faithful };
  for (const byte of decoded) result.decoded.push(byte);
  for (const byte of raw) result.raw.push(byte);
  return result;
}

for (const width of [255, 256, 257]) {
  test(`short views are reused only within a wide ${width}-column row`, async t => {
    const cells = Array.from({ length: width }, () => cell([120]));
    const budget = new Budget(defaultLimits, new AbortController().signal);
    const writer = new Writer(44, budget);
    const view = t.mock.method(Bytes.prototype, "view");
    const first = await writer.row(cells, undefined, true);
    assert.equal(Buffer.from(first).toString(), Array(width).fill("x").join(",") + "\n");
    assert.equal(view.mock.callCount(), width < 256 ? width * 2 : 1);
    budget.release(first.length);
    // Mutating a sink's output must not change the input or a later write.
    first.fill(0);
    cells[0]!.decoded.view()[0] = 121;
    cells[0]!.raw.view()[0] = 121;
    const before = view.mock.callCount();
    const second = await writer.row(cells, undefined, true);
    assert.equal(Buffer.from(second).toString(), "y," + Array(width - 1).fill("x").join(",") + "\n");
    assert.equal(view.mock.callCount() - before, width < 256 ? width * 2 : 2);
    budget.release(second.length);
    assert.equal(budget.retained, 0);
  });
}

test("all byte values and empty cells have distinct views, including repeated selections", async t => {
  const cells = Array.from({ length: 257 }, (_, byte) => cell(byte === 256 ? [] : [byte]));
  const positions = Array.from({ length: 514 }, (_, index) => 256 - index % 257);
  const budget = new Budget(defaultLimits, new AbortController().signal);
  const view = t.mock.method(Bytes.prototype, "view");
  const output = await new Writer(44, budget).row(cells, positions);
  assert.equal(view.mock.callCount(), 257);
  const expected: number[] = [];
  for (const [index, byte] of positions.entries()) {
    if (index) expected.push(44);
    if ([10, 13, 34, 44].includes(byte)) expected.push(34);
    if (byte !== 256) expected.push(byte);
    if (byte === 34) expected.push(34);
    if ([10, 13, 34, 44].includes(byte)) expected.push(34);
  }
  expected.push(10);
  assert.deepEqual(output, Uint8Array.from(expected));
  budget.release(output.length);
  assert.equal(budget.retained, 0);
});

test("raw and decoded output keep quoting, CR normalization and BOM handling", async () => {
  const cells = [cell([120], [34, 120, 34]), cell([], [34, 34]), cell([13], [34, 13, 34]), cell([34], [34, 34, 34, 34]), cell([120], [121], false)];
  const positions = Array.from({ length: 260 }, (_, index) => index % cells.length);
  for (const raw of [false, true]) {
    const budget = new Budget(defaultLimits, new AbortController().signal);
    const writer = new Writer(44, budget);
    const output = await writer.row(cells, positions, raw);
    const row = raw ? ['"x"', '""', '"\r"', '""""', 'x'] : ['x', '', '"\r"', '""""', 'x'];
    assert.equal(Buffer.from(output).toString(), positions.map(index => row[index]).join(",") + "\n");
    budget.release(output.length);
    const bom = cell([239, 187, 191]);
    const bomWriter = new Writer(44, budget);
    for (const prefix of ['"\ufeff",', '\ufeff,']) {
      const result = await bomWriter.row([bom, cell([])], [0, ...Array<number>(255).fill(1)], true);
      assert.equal(Buffer.from(result).toString(), prefix + ",".repeat(254) + "\n");
      budget.release(result.length);
    }
    assert.equal(budget.retained, 0);
  }
});

test("wide row reservations and work limits retain their exact boundaries", async () => {
  const cells = [cell([120])];
  const positions = Array<number>(256).fill(0);
  for (const limits of [
    { maxRetainedBytes: 8191 }, { maxRetainedBytes: 16383 }, { maxRetainedBytes: 16895 },
    { maxOutputBytes: 511 }, { maxWork: 767 },
    { maxRetainedBytes: 16896, maxOutputBytes: 512, maxWork: 768 },
  ]) {
    const budget = new Budget({ ...defaultLimits, ...limits }, new AbortController().signal);
    const result = new Writer(44, budget).row(cells, positions, true);
    if (limits.maxWork === 768) {
      const output = await result;
      assert.equal(output.length, 512);
      assert.equal(budget.retained, 512);
      budget.release(output.length);
    } else {
      await assert.rejects(result, (error: unknown) => error instanceof LimitError && error.limit === Object.keys(limits)[0]);
    }
    assert.equal(budget.retained, 0);
  }
});

test("cancellation during a wide row yield releases both plans and output", async t => {
  const controller = new AbortController();
  const reason = new Error("cancel wide row");
  const budget = new Budget(defaultLimits, controller.signal);
  const checkpoint = budget.checkpoint.bind(budget);
  t.mock.method(budget, "checkpoint", () => {
    const pending = checkpoint();
    if (pending) controller.abort(reason);
    return pending;
  });
  await assert.rejects(new Writer(44, budget).row([cell([120])], Array<number>(33000).fill(0), true), error => error === reason);
  assert.equal(controller.signal.aborted, true);
  assert.equal(budget.retained, 0);
});

for (const length of [0, 1, 31, 32, 1023, 1024, 1025, 2049]) {
  test(`output copying preserves bytes and exact budgets for ${length}-byte fields`, async () => {
    for (const raw of [false, true]) {
      const value = Array<number>(length).fill(120);
      const cells = [cell(value, [34, ...value, 34])];
      const expected = (raw || length === 0 ? '"' + 'x'.repeat(length) + '"' : 'x'.repeat(length)) + '\n';
      const size = expected.length;
      const work = length + size;
      for (const limits of [
        { maxWork: work - 1 }, ...(length >= 32 ? [{ maxWork: length + 2 }] : []), { maxOutputBytes: size - 1 }, { maxRetainedBytes: 64 + size - 1 },
        { maxWork: work, maxOutputBytes: size, maxRetainedBytes: 64 + size },
      ]) {
        const budget = new Budget({ ...defaultLimits, ...limits }, new AbortController().signal);
        const output = new Writer(44, budget).row(cells, undefined, raw);
        if (limits.maxWork === work) {
          const bytes = await output;
          assert.equal(Buffer.from(bytes).toString(), expected);
          budget.release(bytes.length);
        } else {
          await assert.rejects(output, (error: unknown) => error instanceof LimitError && error.limit === Object.keys(limits)[0]);
          if (limits.maxWork !== undefined) assert.throws(() => budget.work(), LimitError);
        }
        assert.equal(budget.retained, 0);
      }
    }
  });
}

test("cancellation while copying a long field releases its output at the original checkpoint", async t => {
  const controller = new AbortController();
  const reason = new Error("cancel copy");
  const budget = new Budget(defaultLimits, controller.signal);
  const bytes = new Uint8Array(65536).fill(120);
  let work = 0;
  const charge = budget.work.bind(budget);
  t.mock.method(budget, "work", (size = 1) => { charge(size); work += size; });
  const checkpoint = budget.checkpoint.bind(budget);
  t.mock.method(budget, "checkpoint", () => {
    const pending = checkpoint();
    if (pending) { assert.equal(work, 65537); controller.abort(reason); }
    return pending;
  });
  await assert.rejects(new Writer(44, budget).values([bytes]), error => error === reason);
  assert.equal(controller.signal.aborted, true);
  assert.equal(budget.retained, 0);
});

for (const mutation of ["reuse", "grow", "view"] as const) {
  test(`a pending row preserves captured storage when its owner changes through ${mutation}`, async t => {
    const budget = new Budget(defaultLimits, new AbortController().signal);
    const input = cell([120, 121, 122]);
    let resume!: () => void;
    const pending = new Promise<void>(resolve => { resume = resolve; });
    let yielded = false;
    t.mock.method(budget, "checkpoint", () => {
      if (!yielded) { yielded = true; return pending; }
    });
    const output = new Writer(44, budget).row([input]);
    assert.equal(yielded, true);
    if (mutation === "reuse") {
      input.decoded.free();
      for (const byte of [97, 98, 99]) await input.decoded.push(byte);
    } else if (mutation === "grow") {
      await input.decoded.push(97);
      await input.decoded.push(98);
      input.decoded.view()[0] = 97;
    } else input.decoded.view()[0] = 97;
    resume();
    const bytes = await output;
    assert.equal(Buffer.from(bytes).toString(), mutation === "view" ? "ayz\n" : "xyz\n");
    budget.release(bytes.length);
    input.decoded.free(); input.raw.free();
    assert.equal(budget.retained, 0);
  });
}

test("a yielded wide row retains its existing sharing of short views", async t => {
  const budget = new Budget(defaultLimits, new AbortController().signal);
  const cells = Array.from({ length: 256 }, () => cell([120]));
  let resume!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  let yielded = false;
  t.mock.method(budget, "checkpoint", () => {
    if (!yielded) { yielded = true; return pending; }
  });
  const output = new Writer(44, budget).row(cells);
  cells[0]!.decoded.view()[0] = 121;
  resume();
  const bytes = await output;
  assert.equal(Buffer.from(bytes).toString(), Array(256).fill("y").join(",") + "\n");
  budget.release(bytes.length);
  for (const value of cells) { value.decoded.free(); value.raw.free(); }
  assert.equal(budget.retained, 0);
});

test("row storage is captured before a synchronous host yield callback can reuse it", async t => {
  const budget = new Budget(defaultLimits, new AbortController().signal);
  const input = cell([120, 121, 122]);
  let changed = false;
  const schedule = globalThis.setImmediate;
  budget.work(65535);
  t.mock.method(globalThis, "setImmediate", (callback: (...args: unknown[]) => void, ...args: unknown[]) => {
    if (!changed) {
      changed = true;
      input.decoded.free();
      for (const byte of [97, 98, 99]) input.decoded.push(byte);
    }
    return schedule(callback, ...args);
  });
  const bytes = await new Writer(44, budget).row([input]);
  assert.equal(Buffer.from(bytes).toString(), "xyz\n");
  budget.release(bytes.length);
  input.decoded.free(); input.raw.free();
  assert.equal(budget.retained, 0);
});

test("values accepts a Uint8Array from another realm across a yield", async () => {
  const { runInNewContext } = await import("node:vm");
  const values = runInNewContext("new Uint8Array([120, 121, 122])") as Uint8Array;
  const budget = new Budget(defaultLimits, new AbortController().signal);
  budget.work(65535);
  const bytes = await new Writer(44, budget).values([values]);
  assert.equal(Buffer.from(bytes).toString(), "xyz\n");
  budget.release(bytes.length);
  assert.equal(budget.retained, 0);
});
