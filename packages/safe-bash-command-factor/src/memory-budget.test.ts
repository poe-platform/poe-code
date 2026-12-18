import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFactorCommand } from "./index.js";
import { FactorError } from "./internal.js";

function memory() {
  let live = 0;
  const reservations: number[] = [];
  const active = new Set<number>();
  return {
    reservations, active,
    get live() { return live; },
    reserve(bytes: number) {
      assert.ok(bytes > 0);
      const id = reservations.length;
      reservations.push(bytes);
      active.add(id);
      live += bytes;
      return () => {
        assert.ok(active.delete(id), "reservation released exactly once");
        live -= bytes;
      };
    },
  };
}

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    command: "factor", args: ["12"], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
    ...overrides,
  };
}

test("factor admits argument copies before encoding and preserves a denied reservation", async t => {
  const reason = new Error("memory denied");
  let encodes = 0, writes = 0, reserves = 0;
  const original = TextEncoder.prototype.encode;
  const input = context({
    memoryBudget: { reserve() { reserves++; throw reason; } },
    stdout: { async write() { writes++; } },
    stderr: { async write() { writes++; } },
  });
  t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, value: string) {
    encodes++;
    return original.call(this, value);
  });
  await assert.rejects(async () => createFactorCommand().execute(input), error => error === reason);
  assert.equal(reserves, 1);
  assert.equal(encodes, 0);
  assert.equal(writes, 0);
});

for (const owned of [false, true]) for (const source of ["argv", "stdin"] as const) {
  for (const outcome of ["success", "configured cap", "write failure", "cancellation", "read failure"] as const) {
    if (source === "argv" && outcome === "read failure") continue;
    test(`factor releases shared memory: ${source}, ${outcome}, owned=${owned}`, async () => {
      const budget = memory();
      const controller = new AbortController();
      const reason = new Error(outcome);
      let stdout = "", stderr = "", returned = false;
      const sink = { async write(value: Uint8Array) {
        assert.ok(budget.live >= 1024 + value.length, "writer and emitted copy overlap");
        if (outcome === "write failure") throw reason;
        if (outcome === "cancellation") controller.abort(reason);
        stdout += new TextDecoder().decode(value);
      } };
      const execution = createFactorCommand(outcome === "configured cap" ? { limits: { maxBufferedBytes: 1400 } } : {}).execute(context({
        args: source === "argv" ? ["12"] : [], memoryBudget: budget, signal: controller.signal,
        stdin: { async *[Symbol.asyncIterator]() {
          try {
            yield Uint8Array.of(49);
            yield Uint8Array.of(50, 10);
            if (outcome === "read failure") throw reason;
          } finally { returned = true; }
        } },
        stdout: owned ? { async write() { assert.fail("expected owned output"); }, ownedOutput: { ...sink, consumerClosed: new AbortController().signal } } : sink,
        stderr: { async write(value) { stderr += new TextDecoder().decode(value); } },
      }));
      if (outcome === "success" || outcome === "configured cap") {
        assert.equal((await execution).exitCode, outcome === "success" ? 0 : 1);
        assert.equal(stdout, outcome === "success" ? "12: 2 2 3\n" : "");
        assert.equal(stderr, outcome === "success" ? "" : "factor: buffered bytes limit exceeded\n");
      } else await assert.rejects(async () => execution, error => error === reason);
      assert.ok(budget.reservations.includes(1024), "writer admitted");
      assert.equal(budget.live, 0);
      assert.equal(budget.active.size, 0);
      if (source === "stdin") assert.ok(returned);
    });
  }
}

test("factor admits only its stdin copy, with token growth admitted before replacing storage", async t => {
  const budget = memory();
  const chunk = new TextEncoder().encode("0".repeat(65) + "12\n");
  const input = context({ args: [], stdin: { async *[Symbol.asyncIterator]() { yield chunk; } }, memoryBudget: budget });
  const NativeBytes = Uint8Array;
  const allocations: number[] = [];
  globalThis.Uint8Array = new Proxy(NativeBytes, {
    construct(target, args) {
      const size = args[0];
      if (typeof size === "number" && size > 0) {
        allocations.push(size);
        assert.equal(budget.reservations.at(-1), size, "reserve before allocation");
        if (size === 128) assert.equal(budget.live, 128 + 1024 + chunk.length + 64 + 128, "both token buffers overlap");
      }
      return Reflect.construct(target, args);
    },
  });
  t.after(() => { globalThis.Uint8Array = NativeBytes; });
  let copies = 0;
  const original = Uint8Array.from;
  t.mock.method(Uint8Array, "from", (value: Iterable<number> | ArrayLike<number>) => {
    if (value === chunk) {
      copies++;
      assert.equal(budget.live, 128 + 1024 + chunk.length, "caller chunk is not charged twice");
      assert.equal(budget.reservations.at(-1), chunk.length);
    }
    return Reflect.apply(original, Uint8Array, [value]);
  });
  assert.equal((await createFactorCommand().execute(input)).exitCode, 0);
  assert.equal(copies, 1);
  assert.ok(allocations.includes(1024));
  assert.ok(allocations.includes(64));
  assert.ok(allocations.includes(128));
  assert.ok(budget.reservations.includes(64));
  assert.ok(budget.reservations.includes(128));
  assert.equal(budget.live, 0);
});

for (const source of ["argv", "stdin"] as const) test(`factor unwinds denial at every allocation stage: ${source}`, async () => {
  const baseline = memory();
  const input = () => context({ args: source === "argv" ? ["12"] : [], stdin: toByteSource("12\n") });
  await createFactorCommand().execute({ ...input(), memoryBudget: baseline });
  assert.ok(baseline.reservations.length > 3);
  for (let denied = 0; denied < baseline.reservations.length; denied++) {
    const budget = memory();
    const reason = new Error(`deny reservation ${denied}`);
    let calls = 0;
    await assert.rejects(async () => createFactorCommand().execute({ ...input(), memoryBudget: {
      reserve(bytes) {
        if (calls++ === denied) throw reason;
        return budget.reserve(bytes);
      },
    } }), error => error === reason);
    assert.equal(budget.live, 0);
    assert.equal(budget.active.size, 0);
  }
});

for (const reason of [new FactorError("shared memory denied"), undefined]) test(`factor preserves arbitrary memory denial: ${String(reason)}`, async () => {
  let writes = 0;
  await assert.rejects(async () => createFactorCommand().execute(context({
    memoryBudget: { reserve() { throw reason; } },
    stdout: { async write() { writes++; } },
    stderr: { async write() { writes++; } },
  })), error => error === reason);
  assert.equal(writes, 0);
});

test("factor releases each record while streaming and retains large output until written", async () => {
  const budget = memory();
  let writes = 0;
  const value = 2n ** 256n;
  const expected = `${value}: ${Array(256).fill("2").join(" ")}\n`;
  const input = context({
    args: [], memoryBudget: budget,
    stdin: { async *[Symbol.asyncIterator]() {
      for (let index = 0; index < 4; index++) {
        if (index) assert.equal(budget.live, 128 + 1024 + String(value).length + 1 + 128, "only input and reusable buffers remain");
        yield new TextEncoder().encode(`${value}\n`);
      }
    } },
    stdout: { async write(bytes) {
      writes++;
      assert.equal(new TextDecoder().decode(bytes), expected);
      assert.ok(budget.live >= 1024 + bytes.length * 3, "record text and output bytes overlap");
    } },
  });
  assert.equal((await createFactorCommand().execute(input)).exitCode, 0);
  assert.equal(writes, 4);
  assert.equal(budget.live, 0);
});
