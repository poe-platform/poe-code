import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createEnableCommand } from "./index.js";

for (const kind of ["argument", "output"] as const) {
  test(`enable rejects oversized ${kind} before encoding`, async (t) => {
    const encode = t.mock.method(TextEncoder.prototype, "encode");
    const context = { args: kind === "argument" ? ["x".repeat(64)] : [],
      signal: new AbortController().signal,
      stdout: { write() { assert.fail("output must be admitted first"); } },
      stderr: { write() { assert.fail("diagnostics must be admitted first"); } },
    } as unknown as CommandContext;
    const command = createEnableCommand({
      builtins: new Set(["x".repeat(64)]),
      limits: kind === "argument" ? { maxArgumentBytes: 8 } : { maxOutputBytes: 8 },
    });
    await assert.rejects(async () => command.execute(context), {
      name: "RangeError", message: `enable ${kind} limit exceeded`,
    });
    assert.deepEqual(encode.mock.calls.map(call => call.arguments[0]), []);
  });
}

for (const [name, bytes] of [
  ["x", 1], ["é", 2], ["中", 3], ["😀", 4],
  ["\ud800", 3], ["\udc00", 3], ["\ud800x", 4], ["\ud800\ud800", 6],
] as const) {
  test(`enable counts cumulative UTF-8 arguments for ${JSON.stringify(name)}`, async (t) => {
    const encode = t.mock.method(TextEncoder.prototype, "encode");
    const disabled = new Set<string>();
    const context = { args: ["-n", name, name], signal: new AbortController().signal,
      stdout: { write() { assert.fail("named mutations must not print"); } },
      stderr: { write() { assert.fail("valid names must not fail"); } },
    } as unknown as CommandContext;
    const budget = 2 + 2 * bytes;
    for (const maxArgumentBytes of [budget - 1, budget]) {
      const command = createEnableCommand({ builtins: new Set([name]), disabled, limits: { maxArgumentBytes } });
      if (maxArgumentBytes < budget) {
        await assert.rejects(async () => command.execute(context), { name: "RangeError", message: "enable argument limit exceeded" });
        assert.equal(disabled.size, 0);
      } else {
        assert.equal((await command.execute(context)).exitCode, 0);
        assert.deepEqual([...disabled], [name]);
      }
    }
    assert.equal(encode.mock.callCount(), 0);
  });

  test(`enable admits exact UTF-8 output for ${JSON.stringify(name)}`, async (t) => {
    const normalized = new TextDecoder().decode(new TextEncoder().encode(name));
    const encode = t.mock.method(TextEncoder.prototype, "encode");
    for (const off of [false, true]) {
      const expected = `enable ${off ? "-n " : ""}${normalized}\n`;
      const budget = (off ? 11 : 8) + bytes;
      const chunks: Uint8Array[] = [];
      const context = { args: ["-a"], signal: new AbortController().signal,
        stdout: { write(chunk: Uint8Array) { chunks.push(chunk); } },
        stderr: { write() { assert.fail("listing must not diagnose"); } },
      } as unknown as CommandContext;
      for (const maxOutputBytes of [budget - 1, budget]) {
        const before = encode.mock.callCount();
        const command = createEnableCommand({ builtins: new Set([name]),
          disabled: new Set(off ? [name] : []), limits: { maxOutputBytes } });
        if (maxOutputBytes < budget) {
          await assert.rejects(async () => command.execute(context), { name: "RangeError", message: "enable output limit exceeded" });
          assert.equal(chunks.length, 0);
          assert.equal(encode.mock.callCount(), before);
        } else {
          assert.equal((await command.execute(context)).exitCode, 0);
          assert.equal(chunks.length, 1);
          assert.equal(chunks[0]!.length, budget);
          assert.equal(new TextDecoder().decode(chunks[0]), expected);
          assert.equal(encode.mock.callCount(), before + 1);
        }
      }
    }
  });
}

test("enable admits each listing and diagnostic against cumulative output", async (t) => {
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  for (const diagnostic of [false, true]) {
    const first = diagnostic ? "enable: a: not a shell builtin\n" : "enable a\n";
    const second = diagnostic ? "enable: b: not a shell builtin\n" : "enable b\n";
    for (const budget of [first.length, first.length + second.length]) {
      const chunks: Uint8Array[] = [];
      const sink = { write(chunk: Uint8Array) { chunks.push(chunk); } };
      const context = { args: diagnostic ? ["a", "b"] : [], signal: new AbortController().signal,
        stdout: diagnostic ? { write() { assert.fail("unexpected stdout"); } } : sink,
        stderr: diagnostic ? sink : { write() { assert.fail("unexpected stderr"); } },
      } as unknown as CommandContext;
      const command = createEnableCommand({ builtins: new Set(diagnostic ? [] : ["a", "b"]), limits: { maxOutputBytes: budget } });
      const before = encode.mock.callCount();
      if (budget === first.length) {
        await assert.rejects(async () => command.execute(context), { name: "RangeError", message: "enable output limit exceeded" });
        assert.equal(new TextDecoder().decode(chunks[0]), first);
        assert.equal(chunks.length, 1);
      } else {
        assert.equal((await command.execute(context)).exitCode, diagnostic ? 1 : 0);
        assert.equal(chunks.map(chunk => new TextDecoder().decode(chunk)).join(""), first + second);
        assert.equal(chunks.length, 2);
      }
      assert.equal(encode.mock.callCount() - before, chunks.length);
    }
  }
});

test("enable rejects help and diagnostics before encoding", async (t) => {
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  for (const args of [["--help"], ["-é"], ["x".repeat(64)]]) {
    const context = { args, signal: new AbortController().signal,
      stdout: { write() { assert.fail("output must be admitted first"); } },
      stderr: { write() { assert.fail("diagnostics must be admitted first"); } },
    } as unknown as CommandContext;
    await assert.rejects(async () => createEnableCommand({ limits: { maxOutputBytes: 8 } }).execute(context), {
      name: "RangeError", message: "enable output limit exceeded",
    });
  }
  assert.equal(encode.mock.callCount(), 0);
});

test("enable bounds work and encoded scratch as rejected text grows", async (t) => {
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const codePointAt = t.mock.method(String.prototype, "codePointAt");
  for (const size of [64, 512, 4096]) {
    const name = "é".repeat(size);
    for (const kind of ["argument", "output", "diagnostic"] as const) {
      const context = { args: kind === "output" ? [] : [name], signal: new AbortController().signal,
        stdout: { write() { assert.fail("output must be admitted first"); } },
        stderr: { write() { assert.fail("diagnostics must be admitted first"); } },
      } as unknown as CommandContext;
      const command = createEnableCommand({ builtins: new Set(kind === "diagnostic" ? [] : [name]),
        limits: { maxArgumentBytes: kind === "argument" ? 8 : Infinity, maxOutputBytes: 8 } });
      const before = codePointAt.mock.callCount();
      await assert.rejects(async () => command.execute(context), {
        name: "RangeError", message: `enable ${kind === "argument" ? "argument" : "output"} limit exceeded`,
      });
      // Unlimited argument admission may scan the operand; finite admission stays bounded.
      assert.ok(codePointAt.mock.callCount() - before <= (kind === "diagnostic" ? size + 8 : 8));
    }
  }
  assert.equal(encode.mock.callCount(), 0);
});
