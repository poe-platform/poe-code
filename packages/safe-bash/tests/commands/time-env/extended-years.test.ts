import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./helpers.js";

test("bundled date renders an extended year and preserves instant bounds", async () => {
  const env = { TZ: "UTC" };
  const result = await run("date", ["-d", "10000-01-01", "+%F %s"], {}, { env });
  assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
    { exitCode: 0, stdout: "+10000-01-01 253402300800\n", stderr: "" });
  const invalid = await run("date", ["-d", "275760-09-14", "+%F"], {}, { env, fs: result.fs });
  assert.deepEqual({ exitCode: invalid.exitCode, stdout: invalid.stdout, stderr: invalid.stderr },
    { exitCode: 1, stdout: "", stderr: "date: date is outside the supported range\n" });
  assert.deepEqual(env, { TZ: "UTC" });
});
