import assert from "node:assert/strict";
import test from "node:test";
import { streamCommands } from "../../src/commands/streams.js";
import { chunks, fixture, run } from "./helpers.js";

for (const source of ["-", "list0", "operands"]) {
  for (const mode of ["auto", "always", "never", "only"]) {
    test(`wc preserves count padding for ${source} with --total=${mode}`, async () => {
      const result = await run("wc", ["-l", `--total=${mode}`,
        ...(source === "operands" ? ["a", "b"] : [`--files0-from=${source}`])], {
        fs: await fixture({ a: "one\n", b: "two\nthree\n", list0: "a\0b\0" }),
        commands: streamCommands(), stdin: chunks("a\0b\0"),
      });
      const padding = source === "-" ? "" : " ";
      const stdout = mode === "only" ? "3\n"
        : `${padding}1 a\n${padding}2 b\n` + (mode === "never" ? "" : `${padding}3 total\n`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    });
  }
}

test("wc stdin lists retain minimal padding for multiple counts and wider later rows", async () => {
  const fs = await fixture({ a: "one\n", b: "two\n".repeat(12) });
  for (const [flags, stdout] of [
    [["-l"], "1 a\n12 b\n13 total\n"],
    [[], "1 1 4 a\n12 12 48 b\n13 13 52 total\n"],
  ] as const) {
    const result = await run("wc", [...flags, "--files0-from=-"], {
      fs, commands: streamCommands(), stdin: chunks("a\0b\0"),
    });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
  }
});

test("wc stdin list padding preserves empty-name failures and successful counts", async () => {
  const result = await run("wc", ["-l", "--files0-from=-"], {
    fs: await fixture({ a: "one\n", b: "two\nthree\n" }),
    commands: streamCommands(), stdin: chunks("a\0\0b\0"),
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
    1, "1 a\n2 b\n3 total\n", "wc: -:2: invalid zero-length file name\n",
  ]);
});
