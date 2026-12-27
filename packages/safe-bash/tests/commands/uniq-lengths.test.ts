import assert from "node:assert/strict";
import test from "node:test";
import { textCommands } from "../../src/commands/text.js";
import { chunks, run } from "./helpers.js";

test("uniq compares key lengths after field, character and width selection", async () => {
  const input = "prefix\nprefix-long\nprefix-long\nprefix\n";
  for (const [args, expected] of [
    [[], "prefix\nprefix-long\nprefix\n"],
    [["-c"], "      1 prefix\n      2 prefix-long\n      1 prefix\n"],
    [["-w", "6"], "prefix\n"],
    [["-f", "1"], "prefix\n"],
    [["-s", "7"], "prefix\nprefix-long\nprefix\n"],
  ] as const) for (const width of [1, 7, 65536]) {
    const result = await run("uniq", args, { commands: textCommands(), stdin: chunks(input, width) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});
