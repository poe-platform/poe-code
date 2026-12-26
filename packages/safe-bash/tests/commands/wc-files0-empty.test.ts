import assert from "node:assert/strict";
import test from "node:test";
import { streamCommands } from "../../src/commands/streams.js";
import { chunks, fixture, run } from "./helpers.js";

// Recorded GNU wc outputs: empty records count toward the automatic total row.
const cases = [
  { list: "", rows: "", total: "0", auto: false, errors: [] },
  { list: "\0", rows: "", total: "0", auto: false, errors: [1] },
  { list: "\0a\0", rows: "1 a\n", total: "1", auto: true, errors: [1] },
  { list: "a\0\0", rows: "1 a\n", total: "1", auto: true, errors: [2] },
  { list: "a\0\0b\0", rows: "1 a\n2 b\n", total: "3", auto: true, errors: [2] },
  { list: "\0\0", rows: "", total: "0", auto: true, errors: [1, 2] },
  { list: "a\0\0\0b\0", rows: "1 a\n2 b\n", total: "3", auto: true, errors: [2, 3] },
  { list: "a\0", rows: "1 a\n", total: "1", auto: false, errors: [] },
  { list: "a", rows: "1 a\n", total: "1", auto: false, errors: [] },
  { list: "a\0b\0", rows: "1 a\n2 b\n", total: "3", auto: true, errors: [] },
  { list: "a\0b", rows: "1 a\n2 b\n", total: "3", auto: true, errors: [] },
];

for (const source of ["list0", "-"]) {
  for (const mode of ["auto", "never", "always", "only"]) {
    test(`wc --files0-from=${source} preserves empty records with --total=${mode}`, async () => {
      for (const entry of cases) {
        const result = await run("wc", ["-c", `--files0-from=${source}`, `--total=${mode}`], {
          fs: await fixture({ a: "A", b: "BC", list0: entry.list }),
          commands: streamCommands(),
          stdin: source === "-" ? chunks(entry.list) : "unused stdin",
        });
        const stdout = mode === "only" ? `${entry.total}\n` : entry.rows
          + (mode === "always" || (mode === "auto" && entry.auto) ? `${entry.total} total\n` : "");
        const stderr = entry.errors.map(position => `wc: ${source}:${position}: invalid zero-length file name\n`).join("");
        assert.deepEqual([result.exitCode, result.stdout, result.stderr],
          [entry.errors.length ? 1 : 0, stdout, stderr], JSON.stringify(entry.list));
      }
    });
  }
}

test("wc leaves stdin unread for an empty named list and retains implicit stdin without a list", async () => {
  const fs = await fixture({ list0: "" });
  const result = await run("wc", ["-c", "--files0-from=list0"], {
    fs, commands: streamCommands(),
    stdin: { [Symbol.asyncIterator]() { return { async next() { assert.fail("empty list must not read stdin"); } }; } },
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  const ordinary = await run("wc", ["-c"], { commands: streamCommands(), stdin: "unused stdin" });
  assert.deepEqual([ordinary.exitCode, ordinary.stdout, ordinary.stderr], [0, "12\n", ""]);
});
