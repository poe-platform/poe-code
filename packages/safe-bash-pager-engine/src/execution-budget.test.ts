import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { createPagerCommand } from "./index.js";

function fixture(t: TestContext, name: "less" | "more", args: string[]) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const output: Uint8Array[] = [];
  let live = 0;
  let reservations = 0;
  const context: CommandContext = {
    command: name, args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource("a\nb\n"),
    stdout: { async write(bytes) { output.push(bytes.slice()); } },
    stderr: { async write() { assert.fail("Unexpected diagnostic"); } },
    memoryBudget: { reserve(bytes) {
      live += bytes;
      reservations++;
      let released = false;
      return () => {
        assert.equal(released, false);
        released = true;
        live -= bytes;
      };
    } },
  };
  return { context, output, get live() { return live; }, get reservations() { return reservations; } };
}

for (const name of ["less", "more"] as const) {
  for (const args of [[], ["-N"]]) {
    test(`${name} ${args.join(" ")} rejects an exhausted budget before reads or allocation`, async t => {
      const f = fixture(t, name, args);
      const reason = new Error("execution exhausted");
      await assert.rejects(async () => createPagerCommand(name).execute({
        ...f.context,
        stdin: (async function* () { assert.fail("must not start input"); yield new Uint8Array(); })(),
        checkBudget() { throw reason; },
      }), error => error === reason);
      assert.equal(f.reservations, 0);
      assert.deepEqual(f.output, []);
    });

    test(`${name} ${args.join(" ")} closes input when the budget expires during a later read`, async t => {
      const f = fixture(t, name, args);
      // Even public diagnostic errors from the owner must retain their identity.
      const reason = new PublicDiagnostic("execution exhausted");
      let exhausted = false;
      let closed = false;
      let reads = 0;
      await assert.rejects(async () => createPagerCommand(name).execute({
        ...f.context,
        stdin: (async function* () {
          try {
            reads++; yield Uint8Array.of(97, 10);
            exhausted = true;
            reads++; yield Uint8Array.of(98, 10);
            reads++; yield Uint8Array.of(99, 10);
          } finally { closed = true; }
        })(),
        checkBudget() { if (exhausted) throw reason; },
      }), error => error === reason);
      assert.equal(reads, 2);
      assert.equal(closed, true);
      assert.equal(f.live, 0);
      assert.equal(f.reservations, args.length ? 1 : 0);
      assert.equal(Buffer.concat(f.output).toString(), args.length ? "" : "a\n");
    });

    test(`${name} ${args.join(" ")} checks the budget after output before more work or success`, async t => {
      const f = fixture(t, name, args);
      const reason = new Error("execution exhausted at sink");
      let exhausted = false;
      let closed = false;
      await assert.rejects(async () => createPagerCommand(name).execute({
        ...f.context,
        stdin: (async function* () {
          try { yield Uint8Array.of(97, 10); }
          finally { closed = true; }
        })(),
        stdout: { async write(bytes) { f.output.push(bytes.slice()); exhausted = true; } },
        checkBudget() { if (exhausted) throw reason; },
      }), error => error === reason);
      assert.equal(Buffer.concat(f.output).toString(), args.length ? "     1  " : "a\n");
      assert.equal(closed, true);
      assert.equal(f.live, 0);
    });

    test(`${name} ${args.join(" ")} keeps unlimited execution when no budget is supplied`, async t => {
      const f = fixture(t, name, args);
      assert.deepEqual(await createPagerCommand(name).execute(f.context), { exitCode: 0 });
      assert.equal(Buffer.concat(f.output).toString(), args.length ? "     1  a\n     2  b\n" : "a\nb\n");
      assert.equal(f.live, 0);
    });
  }

  test(`${name} checks the budget repeatedly while scanning one long line`, async t => {
    const f = fixture(t, name, ["-N"]);
    const reason = new Error("execution exhausted during scan");
    let inputComplete = false;
    let checks = 0;
    await assert.rejects(async () => createPagerCommand(name).execute({
      ...f.context,
      stdin: (async function* () { yield new Uint8Array(65536).fill(97); inputComplete = true; })(),
      checkBudget() { if (inputComplete && ++checks === 3) throw reason; },
    }), error => error === reason);
    assert.equal(checks, 3);
    assert.deepEqual(f.output, []);
    assert.equal(f.live, 0);
  });
}

for (const growth of [false, true]) {
  test(`budget stops bounded input copying and releases ${growth ? "old and new" : "new"} storage`, async t => {
    const f = fixture(t, "less", ["-N"]);
    const reason = new Error("execution exhausted during copy");
    const set = Uint8Array.prototype.set;
    let exhausted = false;
    let copied = 0;
    let closed = false;
    t.mock.method(Uint8Array.prototype, "set", function (this: Uint8Array, source: ArrayLike<number>, offset?: number) {
      if (this.length === (growth ? 196608 : 131072)) {
        assert.equal(exhausted, false, "do not copy again after budget exhaustion");
        copied += source.length;
        exhausted = true;
      }
      Reflect.apply(set, this, [source, offset]);
    });
    await assert.rejects(async () => createPagerCommand("less").execute({
      ...f.context,
      stdin: (async function* () {
        try {
          if (growth) yield new Uint8Array(65536).fill(97);
          yield new Uint8Array(131072).fill(98);
        } finally { closed = true; }
      })(),
      checkBudget() { if (exhausted) throw reason; },
    }), error => error === reason);
    assert.ok(copied > 0 && copied <= 16384, `copied ${copied} bytes without a checkpoint`);
    assert.equal(closed, true);
    assert.equal(f.live, 0);
    assert.deepEqual(f.output, []);
  });
}

test("budget interrupts long-line decoding before the next bounded decode", async t => {
  const f = fixture(t, "less", ["+/b"]);
  const reason = new Error("execution exhausted during decoding");
  const decode = TextDecoder.prototype.decode;
  let decoded = 0;
  let exhausted = false;
  t.mock.method(TextDecoder.prototype, "decode", function (this: TextDecoder, input?: AllowSharedBufferSource, options?: TextDecodeOptions) {
    assert.equal(exhausted, false);
    decoded += input?.byteLength ?? 0;
    exhausted = true;
    return Reflect.apply(decode, this, [input, options]);
  });
  await assert.rejects(async () => createPagerCommand("less").execute({
    ...f.context, stdin: toByteSource(new Uint8Array(65536).fill(97)),
    checkBudget() { if (exhausted) throw reason; },
  }), error => error === reason);
  assert.ok(decoded > 0 && decoded <= 16384, `decoded ${decoded} bytes without a checkpoint`);
  assert.equal(f.live, 0);
  assert.deepEqual(f.output, []);
});

test("streaming search decoding preserves a UTF-8 character spanning a checkpoint", async t => {
  const f = fixture(t, "less", ["+/🙂"]);
  const input = "a".repeat(16383) + "🙂\n";
  assert.deepEqual(await createPagerCommand("less").execute({ ...f.context, stdin: toByteSource(input) }), { exitCode: 0 });
  assert.equal(Buffer.concat(f.output).toString(), input);
  assert.equal(f.live, 0);
});
