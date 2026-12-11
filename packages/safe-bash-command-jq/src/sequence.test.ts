import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";
import reference from "./fixtures/sequence.json" with { type: "json" };

for (const { args, input, stdout, stderr, status } of reference.cases) {
  test(`jq sequence matches recorded ${reference.version}: ${JSON.stringify({ args, input })}`, async () => {
    for (const source of [input, (async function* () {
      for (const byte of Buffer.from(input)) yield Uint8Array.of(byte);
    })()]) {
      const result = await run(args, source);
      assert.deepEqual(
        { stdout: result.stdout, stderr: result.stderr, status: result.exitCode },
        { stdout, stderr, status },
      );
    }
  });
}
