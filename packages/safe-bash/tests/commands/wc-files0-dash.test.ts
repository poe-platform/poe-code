import assert from "node:assert/strict";
import test from "node:test";
import { streamCommands } from "../../src/commands/streams.js";
import { chunks, fixture, run } from "./helpers.js";

for (const source of ["-", "list0"]) {
  for (const mode of ["auto", "always", "only", "never"]) {
    for (const mixed of [false, true]) {
      test(`wc handles ${mixed ? "mixed" : "lone"} dash filenames from ${source} with --total=${mode}`, async () => {
        const list = mixed ? "a\0-\0b\0" : "-\0";
        const result = await run("wc", ["-l", `--files0-from=${source}`, `--total=${mode}`], {
          fs: await fixture({ a: "one\n", b: "two\nthree\n", list0: list }),
          commands: streamCommands(),
          stdin: chunks(source === "-" ? list : "input\nmore\n"),
        });
        const total = (mixed ? 3 : 0) + (source === "-" ? 0 : 2);
        const rows = [
          ...(mixed ? ["1 a"] : []),
          ...(source === "-" ? [] : ["2 -"]),
          ...(mixed ? ["2 b"] : []),
        ];
        const expected = mode === "only" ? [String(total)] : [
          ...rows,
          ...(mode === "always" || (mode === "auto" && mixed) ? [`${total} total`] : []),
        ];
        assert.equal(result.exitCode, source === "-" ? 1 : 0);
        // Column padding is independent of filename selection and totals.
        assert.equal(result.stdout.replace(/^ +/gm, ""), expected.map(row => `${row}\n`).join(""));
        assert.equal(result.stderr, source === "-"
          ? "wc: when reading file names from stdin, no file name of '-' allowed\n"
          : "");
      });
    }
  }
}
