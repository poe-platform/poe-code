import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./helpers.js";

for (const [name, expected] of [
  ["XXX24", "1969-12-31 00:00:00 -2400 XXX\n"],
  ["XXX23", "1969-12-31 01:00:00 -2300 XXX\n"],
] as const) {
  test(`date formats the fixed POSIX offset ${name}`, async () => {
    const env = { TZ: name };
    const { exitCode, stdout, stderr } = await run("date", ["-d", "@0", "+%F %T %z %Z"], {}, { env });
    assert.deepEqual({ exitCode, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
    assert.deepEqual(env, { TZ: name });
  });
}
