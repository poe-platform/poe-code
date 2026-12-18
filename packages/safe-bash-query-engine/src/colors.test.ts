import assert from "node:assert/strict";
import { test } from "node:test";
import { stringify } from "./input.js";
import { Budget, resolveJqLimits, type Json } from "./limits.js";

// Recorded jq 1.7 output, matching the jq 1.7.1 color table and renderer.
const color = ["31", "32", "33", "34", "35", "36", "37", "90"].map(code => `\x1b[${code}m`);
const cases = [
  [null, "\x1b[31mnull\x1b[0m"],
  [false, "\x1b[32mfalse\x1b[0m"],
  [true, "\x1b[33mtrue\x1b[0m"],
  [42, "\x1b[34m42\x1b[0m"],
  ["text", '\x1b[35m"text"\x1b[0m'],
  [[], "\x1b[36m[]\x1b[0m"],
  [{}, "\x1b[37m{}\x1b[0m"],
  [{ key: [null] }, '\x1b[37m{\x1b[0m\x1b[90m"key"\x1b[0m\x1b[37m:\x1b[0m\x1b[36m[\x1b[31mnull\x1b[0m\x1b[36m\x1b[36m]\x1b[0m\x1b[37m\x1b[37m}\x1b[0m'],
  [NaN, "\x1b[34m\x1b[31mnull\x1b[0m\x1b[0m"],
] satisfies [Json, string][];

for (const [value, expected] of cases) {
  test(`custom palette renders and measures ${JSON.stringify(value)}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const format = { indent: "", ascii: false, color };
    const bytes = Buffer.byteLength(expected);
    assert.equal(await stringify(value, budget, format, bytes, "maxOutputBytes"), expected);
    await assert.rejects(stringify(value, budget, format, bytes - 1, "maxOutputBytes"), { message: "maxOutputBytes limit exceeded" });
  });
}
