import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./helpers.js";

for (const [input, expected] of [
  ["next monday 10:00", "2024-01-08 10:00:00\n"],
  ["1/5", "2024-01-05 00:00:00\n"],
  ["Jan 5", "2024-01-05 00:00:00\n"],
] as const) {
  test(`bundled date parses ${input}`, async () => {
    const env = { TZ: "UTC" };
    const { exitCode, stdout, stderr } = await run("date", ["-d", input, "+%F %T"],
      { clock: () => Date.parse("2024-01-05T12:34:56Z") }, { env });
    assert.deepEqual({ exitCode, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
    assert.deepEqual(env, { TZ: "UTC" });
  });
}
