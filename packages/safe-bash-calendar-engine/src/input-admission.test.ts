import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { parseDate, TimeZone } from "./time-env/calendar.js";
import { command, settings } from "./time-env/shared.js";

for (const [label, input] of [
  ["daylight suffix", `2024-01-05 00:00 EST${" ".repeat(2048)}DST`],
  ["dotted timezone", `2024-01-05 00:00 U${".".repeat(2048)}TC`],
  ["whitespace", `x${"\u2003".repeat(1024)}x`],
  ["Sept", `Sept${" ".repeat(2048)}5 2024`],
  ["nested comments", `2024-01-05 ${"(".repeat(2048)}note${")".repeat(2048)}`],
] as const) {
  for (const aborted of [false, true]) {
    test(`date ${label} input ${aborted ? "cancellation" : "byte admission"} precedes parsing`, async t => {
      const values = createCommandArguments([input]);
      const controller = new AbortController();
      const reason = new Error("cancelled before parsing");
      if (aborted) controller.abort(reason);
      const parse = t.mock.fn(async () => {
        parseDate(values.args[0]!, new TimeZone("UTC"), () => 0n);
        return 0;
      });
      const definition = command("date", settings({ limits: { maxArgumentBytes: 2048 } }), parse);
      await assert.rejects(async () => definition.execute({
        command: "date", args: values.args, argumentValues: values, cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: controller.signal,
        stdout: { async write() { assert.fail("must not write output"); } },
        stderr: { async write() { assert.fail("must not write diagnostics"); } },
      }), aborted ? (error: unknown) => error === reason : { code: "EFBIG" });
      assert.equal(parse.mock.callCount(), 0);
    });
  }
}
