import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createPagerCommand } from "./index.js";

function fixture(t: TestContext, name: "less" | "more") {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const controller = new AbortController();
  const output: Uint8Array[] = [];
  let live = 0;
  let reservations = 0;
  const context: CommandContext = {
    command: name, args: ["-N"], cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: toByteSource("a\n"),
    stdout: { async write(bytes) { output.push(bytes.slice()); } },
    stderr: { async write() { assert.fail("Unexpected diagnostic"); } },
    memoryBudget: { reserve(bytes) {
      assert.ok(bytes > 0);
      live += bytes;
      reservations++;
      let released = false;
      return () => {
        assert.equal(released, false, "each reservation retires once");
        released = true;
        live -= bytes;
      };
    } },
  };
  return { context, controller, output, get live() { return live; }, get reservations() { return reservations; } };
}

for (const name of ["less", "more"] as const) {
  test(`${name} rejects formatted input before retaining it or publishing output`, async t => {
    const f = fixture(t, name);
    const reason = new Error("memory exhausted");
    let reads = 0;
    let closed = false;
    await assert.rejects(async () => createPagerCommand(name).execute({
      ...f.context,
      stdin: (async function* () {
        try {
          reads++;
          yield Uint8Array.of(97, 10);
          reads++;
          yield Uint8Array.of(98, 10);
        } finally { closed = true; }
      })(),
      memoryBudget: { reserve() { throw reason; } },
    }), error => error === reason);
    assert.equal(reads, 1);
    assert.equal(closed, true);
    assert.deepEqual(f.output, []);
  });

  for (const outcome of ["success", "read failure", "sink failure", "read cancellation", "sink cancellation", "growth rejection"] as const) {
    test(`${name} retires formatted reservations after ${outcome}`, async t => {
      const f = fixture(t, name);
      const reason = new Error(outcome);
      const reserve = f.context.memoryBudget!.reserve;
      const context: CommandContext = {
        ...f.context,
        stdin: (async function* () {
          yield Uint8Array.of(97, 10);
          assert.ok(f.live >= 2, "input remains admitted between reads");
          if (outcome === "read failure") throw reason;
          if (outcome === "read cancellation") f.controller.abort(reason);
          yield Uint8Array.of(98, 10, 99, 10);
        })(),
        memoryBudget: { reserve(bytes) {
          if (outcome === "growth rejection" && f.reservations > 0) throw reason;
          return reserve(bytes);
        } },
        stdout: { async write(bytes) {
          assert.ok(f.live >= 6, "input stays admitted until the sink completes");
          if (outcome === "sink failure") throw reason;
          if (outcome === "sink cancellation") {
            queueMicrotask(() => f.controller.abort(reason));
            return new Promise<void>(() => {});
          }
          f.output.push(bytes.slice());
        } },
      };
      const execute = async () => createPagerCommand(name).execute(context);
      if (outcome === "success") {
        assert.deepEqual(await execute(), { exitCode: 0 });
        assert.equal(Buffer.concat(f.output).toString(), "     1  a\n     2  b\n     3  c\n");
      } else await assert.rejects(execute, error => error === reason);
      assert.ok(f.reservations > 0);
      assert.equal(f.live, 0);
    });
  }

  for (const args of [["-N"], ["+/a"]]) {
    test(`${name} admits ${args[0]} scratch before formatting or decoding`, async t => {
      const f = fixture(t, name);
      const reason = new Error("scratch rejected");
      const encode = t.mock.method(TextEncoder.prototype, "encode");
      const decode = t.mock.method(TextDecoder.prototype, "decode");
      let inputComplete = false;
      let scratch = 0;
      const reserve = f.context.memoryBudget!.reserve;
      await assert.rejects(async () => createPagerCommand(name).execute({
        ...f.context, args,
        stdin: (async function* () {
          yield Uint8Array.of(97, 10);
          inputComplete = true;
        })(),
        memoryBudget: { reserve(bytes) {
          if (inputComplete) { scratch++; throw reason; }
          return reserve(bytes);
        } },
      }), error => error === reason);
      assert.equal(scratch, 1);
      assert.equal(encode.mock.callCount(), 0);
      assert.equal(decode.mock.callCount(), 0);
      assert.deepEqual(f.output, []);
      assert.equal(f.live, 0);
    });
  }

  test(`${name} keeps decoded search storage admitted through matching and retires it`, async t => {
    const f = fixture(t, name);
    const reserve = f.context.memoryBudget!.reserve;
    let peak = 0;
    assert.deepEqual(await createPagerCommand(name).execute({
      ...f.context, args: ["+/a"],
      memoryBudget: { reserve(bytes) {
        const release = reserve(bytes);
        peak = Math.max(peak, f.live);
        return release;
      } },
    }), { exitCode: 0 });
    assert.ok(peak >= 4, "input and decoded search text overlap");
    assert.equal(f.live, 0);
    assert.equal(Buffer.concat(f.output).toString(), "a\n");
  });

  test(`${name} ignores empty chunks without consuming memory admission`, async t => {
    const f = fixture(t, name);
    assert.deepEqual(await createPagerCommand(name).execute({
      ...f.context,
      stdin: (async function* () { for (let i = 0; i < 256; i++) yield new Uint8Array(); })(),
      memoryBudget: { reserve() { assert.fail("empty input needs no buffer"); } },
    }), { exitCode: 0 });
    assert.deepEqual(f.output, []);
  });
}

test("more admits filename banners before construction and releases them on sink failure", async t => {
  const f = fixture(t, "more");
  const reason = new Error("banner sink failure");
  await assert.rejects(async () => createPagerCommand("more", {}, async function* () {}).execute({
    ...f.context, args: ["one", "two"],
    stdout: { async write() {
      assert.ok(f.live > 0);
      throw reason;
    } },
  }), error => error === reason);
  assert.ok(f.reservations > 0);
  assert.equal(f.live, 0);
});
