import assert from "node:assert/strict";
import test from "node:test";
import { streamCommands } from "../../src/commands/streams.js";
import { chunks, fixture, run } from "./helpers.js";

// Complete GNU wc 9.4 outputs for valid UTF-8 filename lists.
const cases = [
  { name: "leading U+FEFF with a plain-name decoy", list: "\uFEFFa\0", stdout: "3 \uFEFFa\n" },
  { name: "leading U+FEFF without a plain-name decoy", list: "\uFEFFa\0", stdout: "3 \uFEFFa\n", noDecoy: true },
  { name: "two leading U+FEFF characters", list: "\uFEFF\uFEFFa\0", stdout: "5 \uFEFF\uFEFFa\n" },
  { name: "U+FEFF in a later record", list: "a\0\uFEFFa\0", stdout: "1 a\n3 \uFEFFa\n4 total\n" },
  { name: "U+FEFF inside a filename", list: "a\uFEFF\0", stdout: "2 a\uFEFF\n" },
  { name: "ordinary UTF-8", list: "é\0", stdout: "4 é\n" },
];

for (const source of ["list0", "-"]) {
  for (const entry of cases) {
    test(`wc --files0-from=${source} preserves ${entry.name}`, async () => {
      const files: Record<string, string> = {
        a: "A", "\uFEFFa": "BCD", "\uFEFF\uFEFFa": "EFGHI", "a\uFEFF": "JK", é: "LMNO", list0: entry.list,
      };
      if (entry.noDecoy) delete files.a;
      const result = await run("wc", ["-c", `--files0-from=${source}`], {
        fs: await fixture(files),
        commands: streamCommands(),
        env: { LC_ALL: "C" },
        // Split the multibyte characters across asynchronous stdin chunks.
        stdin: source === "-" ? chunks(entry.list) : "",
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.stdoutBytes, Buffer.from(entry.stdout));
      assert.equal(result.stderr, "");
    });
  }

  for (const [mode, stdout] of [
    ["auto", "3 \uFEFFa\n5 \uFEFF\uFEFFa\n8 total\n"],
    ["always", "3 \uFEFFa\n5 \uFEFF\uFEFFa\n8 total\n"],
    ["only", "8\n"],
    ["never", "3 \uFEFFa\n5 \uFEFF\uFEFFa\n"],
  ] as const) {
    test(`wc --files0-from=${source} preserves U+FEFF with --total=${mode}`, async () => {
      const list = "\uFEFFa\0\uFEFF\uFEFFa\0";
      const result = await run("wc", ["-c", `--files0-from=${source}`, `--total=${mode}`], {
        fs: await fixture({ a: "A", "\uFEFFa": "BCD", "\uFEFF\uFEFFa": "EFGHI", list0: list }),
        commands: streamCommands(),
        stdin: source === "-" ? chunks(list) : "",
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.stdoutBytes, Buffer.from(stdout));
      assert.equal(result.stderr, "");
    });
  }
}
