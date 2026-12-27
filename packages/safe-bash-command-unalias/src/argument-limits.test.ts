import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, shellValueFromBytes, type CommandContext } from "safe-bash-contracts";
import { createUnaliasCommand } from "./index.js";

for (const bytes of [[255], [255, 254], [97], [226, 130, 172], [239, 187, 191, 97]]) {
  for (const maximum of [bytes.length, bytes.length - 1]) {
    test(`unalias admits owned bytes ${bytes} at their exact length with limit ${maximum}`, async () => {
      const argumentValues = createCommandArguments([shellValueFromBytes(Uint8Array.from(bytes))]);
      const aliases = new Map<string, string>();
      let stderr = "";
      const context = { args: argumentValues.args, argumentValues, signal: new AbortController().signal,
        stdout: { write() { assert.fail("unexpected stdout"); } },
        stderr: { write(chunk: Uint8Array) { stderr += new TextDecoder().decode(chunk); } },
      } as CommandContext;
      const command = createUnaliasCommand({ aliases, limits: { maxArgumentBytes: maximum } });
      if (maximum === bytes.length) {
        assert.equal((await command.execute(context)).exitCode, 1);
        assert.equal(stderr, `unalias: ${argumentValues.args[0]}: not found\n`);
      } else {
        await assert.rejects(async () => command.execute(context), /unalias argument limit exceeded/);
        assert.equal(stderr, "");
      }
      assert.equal(aliases.size, 0);
    });
  }
}

test("unalias rejects oversized arguments without allocating their UTF-8 encoding", async (t) => {
  const context = { args: ["x".repeat(4096)], signal: new AbortController().signal } as CommandContext;
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  await assert.rejects(
    async () => createUnaliasCommand({ limits: { maxArgumentBytes: 8 } }).execute(context),
    { name: "RangeError", message: "unalias argument limit exceeded" },
  );
  assert.equal(encode.mock.callCount(), 0);
});

for (const value of ["", "ascii", "é", "€", "😀", "\ufeffa", "\ud800", "\udc00", "\ud800a", "\ud800\ud800", "😀\udc00"]) {
  test(`unalias counts ordinary string UTF-8 bytes for ${JSON.stringify(value)}`, async () => {
    const args = ["first", value];
    const length = args.reduce((total, arg) => total + new TextEncoder().encode(arg).length, 0);
    for (const maximum of [length, length - 1]) {
      const aliases = new Map([["first", "one"], [value, "two"]]);
      const initial = [...aliases];
      const sink = { write() { assert.fail("unexpected output"); } };
      const context = { args, signal: new AbortController().signal, stdout: sink, stderr: sink } as CommandContext;
      const command = createUnaliasCommand({ aliases, limits: { maxArgumentBytes: maximum } });
      if (maximum === length) {
        assert.equal((await command.execute(context)).exitCode, 0);
        assert.equal(aliases.size, 0);
      } else {
        await assert.rejects(async () => command.execute(context), /unalias argument limit exceeded/);
        assert.deepEqual([...aliases], initial);
      }
    }
  });
}

for (const prefix of ["-a", "--help", "-x", "known", "missing"]) {
  test(`unalias rejects a later oversized owned value before processing ${prefix}`, async () => {
    const aliases = new Map([["known", "value"]]);
    const argumentValues = createCommandArguments([prefix, shellValueFromBytes(Uint8Array.of(255, 254))]);
    const sink = { write() { assert.fail("unexpected output"); } };
    const context = { args: argumentValues.args, argumentValues, signal: new AbortController().signal,
      stdout: sink, stderr: sink,
    } as CommandContext;
    await assert.rejects(async () => createUnaliasCommand({ aliases,
      limits: { maxArgumentBytes: prefix.length + 1 },
    }).execute(context), /unalias argument limit exceeded/);
    assert.deepEqual([...aliases], [["known", "value"]]);
  });
}

for (const forged of [false, true]) {
  test(`unalias rejects ${forged ? "forged" : "mismatched"} argument carriers before effects`, async () => {
    const owned = createCommandArguments(["-a"]);
    const argumentValues = forged ? { ...owned } : owned;
    const aliases = new Map([["known", "value"]]);
    const sink = { write() { assert.fail("unexpected output"); } };
    const context = { args: forged ? owned.args : [...owned.args], argumentValues,
      signal: new AbortController().signal, stdout: sink, stderr: sink,
    } as CommandContext;
    await assert.rejects(async () => createUnaliasCommand({ aliases }).execute(context), TypeError);
    assert.deepEqual([...aliases], [["known", "value"]]);
  });
}

test("unalias preserves zero, finite default and unlimited argument limits", async () => {
  const sink = { write() { assert.fail("unexpected output"); } };
  const aliases = new Map([["", "empty"], ["x".repeat(1024 * 1024 + 1), "large"]]);
  const context = { args: [""], signal: new AbortController().signal, stdout: sink, stderr: sink } as CommandContext;
  assert.equal((await createUnaliasCommand({ aliases, limits: { maxArgumentBytes: 0 } }).execute(context)).exitCode, 0);
  const large = { ...context, args: [...aliases.keys()] };
  await assert.rejects(async () => createUnaliasCommand({ aliases }).execute(large), /unalias argument limit exceeded/);
  assert.equal(aliases.size, 1);
  assert.equal((await createUnaliasCommand({ aliases, limits: { maxArgumentBytes: Infinity } }).execute(large)).exitCode, 0);
  assert.equal(aliases.size, 0);
});
