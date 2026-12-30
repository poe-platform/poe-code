import assert from "node:assert/strict";
import test from "node:test";
import { streamCommands } from "../../src/commands/streams.js";
import { chunks, fixture, run } from "./helpers.js";

// Recorded GNU wc 9.4/9.12 output; no host command is needed by these tests.
const conflict = "wc: extra operand 'a'\nfile operands cannot be combined with --files0-from\nTry 'wc --help' for more information.\n";

for (const source of ["list0", "-"]) {
  for (const args of [
    ["-c", `--files0-from=${source}`, "a"],
    ["a", "-c", "--files0-from", source],
  ]) {
    test(`wc rejects conflicting filename sources: ${args.join(" ")}`, async () => {
      const result = await run("wc", args, {
        fs: await fixture({ a: "AAA", b: "BB", list0: "b\0" }),
        commands: streamCommands(), stdin: chunks("b\0"),
      });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", conflict]);
    });
  }
}

for (const source of ["missing", "-"]) {
  test(`wc rejects operands before reading the ${source} filename source`, async () => {
    const stdin = chunks("b\0");
    const result = await run("wc", ["-c", `--files0-from=${source}`, "--", "a", "b"], {
      commands: streamCommands(), stdin,
    });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", conflict]);
    const iterator = stdin[Symbol.asyncIterator]();
    assert.deepEqual(await iterator.next(), { value: new TextEncoder().encode("b"), done: false });
    await iterator.return?.();
  });
}

for (const [args, stdout] of [
  [["-c", "--files0-from=list0"], "2 b\n"],
  [["-c", "--files0-from=-"], "2 b\n"],
  [["-c", "a"], "3 a\n"],
] as const) {
  test(`wc retains valid filename selection: ${args.join(" ")}`, async () => {
    const result = await run("wc", args, {
      fs: await fixture({ a: "AAA", b: "BB", list0: "b\0" }),
      commands: streamCommands(), stdin: chunks("b\0"),
    });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
  });
}
