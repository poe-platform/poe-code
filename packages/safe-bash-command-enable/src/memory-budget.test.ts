import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createEnableCommand } from "./index.js";

for (const args of [[], ["missing😀"], ["-😀"], ["--help"]]) {
  test(`enable refuses allocation before output: ${JSON.stringify(args)}`, async (t) => {
    const reason = new Error("memory exhausted");
    let reservations = 0;
    const encode = t.mock.method(TextEncoder.prototype, "encode");
    const builtins = new Set([":"]);
    const iterate = t.mock.method(builtins, Symbol.iterator);
    const context = { args, signal: new AbortController().signal,
      memoryBudget: { reserve() { reservations++; throw reason; } },
      stdout: { write() { assert.fail("stdout before admission"); } },
      stderr: { write() { assert.fail("stderr before admission"); } },
    } as unknown as CommandContext;
    await assert.rejects(async () => createEnableCommand({ builtins,
      limits: { maxOutputBytes: args.length ? 4096 : 9 },
    }).execute(context), error => error === reason);
    assert.equal(reservations, 1);
    assert.equal(encode.mock.callCount(), 0);
    assert.equal(iterate.mock.callCount(), 0);
  });
}

for (const diagnostic of [false, true]) {
  for (const outcome of ["success", "byte-limit", "admission", "reject", "throw", "abort"] as const) {
    test(`enable releases live ${diagnostic ? "diagnostics" : "listing"} memory after ${outcome}`, async (t) => {
      const lines = diagnostic
        ? ["enable: a😀: not a shell builtin\n", "enable: zé\ud800: not a shell builtin\n"]
        : ["enable a😀\n", "enable zé\ud800\n"];
      const encoded = lines.map(line => new TextEncoder().encode(line));
      const reason = new Error(outcome);
      let live = 0;
      let peak = 0;
      let writes = 0;
      let reservations = 0;
      let allocations = 0;
      const inventoryBytes = diagnostic ? 0 : 2 * 8;
      const maximum = Math.max(inventoryBytes * 3, inventoryBytes + Math.max(...lines.map((line, i) => line.length * 2 + encoded[i]!.length)));
      const originalEncode = TextEncoder.prototype.encode;
      t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, text: string) {
        allocations++;
        assert.equal(live, inventoryBytes + text.length * 2 + Buffer.byteLength(text), "reserve formatted text and encoding before allocation");
        return originalEncode.call(this, text);
      });
      const builtins = new Set(diagnostic ? [] : ["zé\ud800", "a😀"]);
      const originalIterator = builtins[Symbol.iterator];
      t.mock.method(builtins, Symbol.iterator, function (this: Set<string>) {
        assert.equal(live, inventoryBytes, "admit inventory before copying host references");
        return originalIterator.call(this);
      });
      const command = createEnableCommand({ builtins, limits: {
        maxOutputBytes: outcome === "byte-limit" ? encoded[0]!.length : Infinity,
      } });
      for (let repetition = 0; repetition < 2; repetition++) {
        const controller = new AbortController();
        writes = 0;
        allocations = 0;
        const sink = { write(bytes: Uint8Array) {
          const index = writes++;
          assert.deepEqual(bytes, encoded[index]);
          assert.equal(live, inventoryBytes + lines[index]!.length * 2 + bytes.length, "only this line is live across output");
          if (outcome === "throw") throw reason;
          if (outcome === "abort") controller.abort(reason);
          return Promise.resolve().then(() => {
            assert.ok(live > 0, "keep the reservation until the sink settles");
            if (outcome === "reject") throw reason;
          });
        } };
        const context = { args: diagnostic ? ["--", "a😀", "zé\ud800"] : [],
          signal: controller.signal, stdout: sink, stderr: sink,
          memoryBudget: { reserve(bytes: number) {
            reservations++;
            if (outcome === "admission" && bytes !== inventoryBytes && bytes !== inventoryBytes * 2) throw reason;
            assert.ok(bytes > 0);
            assert.ok(live + bytes <= maximum, "bounded live scratch");
            live += bytes;
            peak = Math.max(peak, live);
            let released = false;
            return () => {
              assert.equal(released, false);
              released = true;
              live -= bytes;
            };
          } },
        } as unknown as CommandContext;
        if (outcome === "success") assert.equal((await command.execute(context)).exitCode, diagnostic ? 1 : 0);
        else await assert.rejects(async () => command.execute(context), error => outcome === "byte-limit"
          ? error instanceof RangeError && error.message === "enable output limit exceeded" : error === reason);
        assert.equal(writes, outcome === "success" ? 2 : outcome === "admission" ? 0 : 1);
        assert.equal(allocations, writes, "encode each line exactly once");
        assert.equal(live, 0);
      }
      assert.ok(reservations > 0);
      assert.ok(peak <= maximum);
    });
  }
}

test("enable borrows valid arguments and builtin state without reserving or encoding them", async (t) => {
  const name = "a😀\ud800";
  const disabled = new Set<string>();
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const context = { args: ["-n", name], signal: new AbortController().signal,
    memoryBudget: { reserve() { assert.fail("no command-owned buffers for valid operands"); } },
  } as unknown as CommandContext;
  const command = createEnableCommand({ builtins: new Set([name]), disabled,
    limits: { maxArgumentBytes: 2 + Buffer.byteLength(name) },
  });
  assert.equal((await command.execute(context)).exitCode, 0);
  assert.ok(disabled.has(name));
  assert.equal((await command.execute({ ...context, args: [name] })).exitCode, 0);
  assert.equal(disabled.size, 0);
  assert.equal(encode.mock.callCount(), 0);
});

test("enable retains borrowed help encoding until cancellation settles", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel help");
  let live = 0;
  const context = { args: ["--help"], signal: controller.signal,
    memoryBudget: { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } },
    stdout: { async write(bytes: Uint8Array) {
      assert.equal(live, bytes.length);
      controller.abort(reason);
      await Promise.resolve();
      assert.equal(live, bytes.length);
    } },
  } as unknown as CommandContext;
  await assert.rejects(async () => createEnableCommand().execute(context), error => error === reason);
  assert.equal(live, 0);
});

for (const lateFailure of [false, true]) {
  test(`enable keeps cancelled output charged until the sink ${lateFailure ? "rejects" : "resolves"}`, async () => {
    const controller = new AbortController();
    const reason = new Error("cancelled pending output");
    const pending = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    let live = 0;
    const line = "enable :\n";
    const context = { args: [], signal: controller.signal,
      memoryBudget: { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } },
      stdout: { write() { started.resolve(); return pending.promise; } },
    } as unknown as CommandContext;
    const result = Promise.resolve(createEnableCommand({ builtins: new Set([":", "echo"]) }).execute(context));
    const rejected = assert.rejects(result, error => error === reason);
    await started.promise;
    controller.abort(reason);
    await rejected;
    assert.equal(live, line.length * 3, "inventory retires, but the pending line remains charged");
    if (lateFailure) pending.reject(new Error("late sink rejection"));
    else pending.resolve();
    await pending.promise.catch(() => {});
    assert.equal(live, 0);
  });
}

for (const refused of [false, true]) {
  test(`enable releases invalid-option formatting after ${refused ? "refused admission" : "output"}`, async () => {
    const reason = new Error("output refused");
    const output = "enable: -😀: invalid option\nenable: usage: enable [-a] [-dnps] [-f filename] [name ...]\n";
    let live = 0;
    let writes = 0;
    const context = { args: ["-😀"], signal: new AbortController().signal,
      memoryBudget: { reserve(bytes: number) {
        if (refused && live > 0) throw reason;
        live += bytes;
        return () => { live -= bytes; };
      } },
      stderr: { write(bytes: Uint8Array) {
        writes++;
        assert.equal(new TextDecoder().decode(bytes), output);
        assert.equal(live, 4 + output.length * 2 + bytes.length);
      } },
    } as unknown as CommandContext;
    if (refused) await assert.rejects(async () => createEnableCommand().execute(context), error => error === reason);
    else assert.equal((await createEnableCommand().execute(context)).exitCode, 2);
    assert.equal(writes, refused ? 0 : 1);
    assert.equal(live, 0);
  });
}
