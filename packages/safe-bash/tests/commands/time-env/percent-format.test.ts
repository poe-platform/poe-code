import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./helpers.js";

test("bundled date preserves modified percent literals and custom clock resolution", async () => {
  const env = { TZ: "UTC" };
  const result = await run("date", ["+%5%|%%|%-N|%N"], {
    clock: () => 120.123456, clockResolutionNanoseconds: 1000,
  }, { env });
  assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
    { exitCode: 0, stdout: "   %5%|%|120123|120123456\n", stderr: "" });
  assert.deepEqual(env, { TZ: "UTC" });
});
