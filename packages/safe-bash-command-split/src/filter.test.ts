import assert from "node:assert/strict";
import { test } from "node:test";
import { files, run } from "./test-helpers.js";
import { evalSyncSplit } from "./split.js";

test("sync split defers filters without writing files", () => {
  assert.equal(evalSyncSplit(new TextEncoder().encode("one\n"), ["--filter=cat"], undefined, () => {
    assert.fail("filter must not write a split file");
  }), undefined);
});

// GNU split 9.12 preserves ordinary filter exit statuses, including 128 + SIGPIPE.
// CommandInvoker returns exit codes, not process wait statuses or signal metadata.
for (const exitCode of [0, 1, 7, 141, 255]) {
  test(`filter exit ${exitCode} preserves status and stops only on failure`, async () => {
    const names: string[] = [];
    const result = await run(["-b2", `--filter=exit ${exitCode}`], "abcd", {
      limits: { maxChunkBytes: 1 },
    }, {
      async invoke(command, args, options) {
        assert.equal(command, "sh");
        assert.deepEqual(args, ["-c", `exit ${exitCode}`]);
        names.push(options!.env!.FILE!);
        // Do not consume stdin: successful filters must still drain each piece.
        return { exitCode };
      },
    });
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, exitCode === 0 ? "" : `split: filter exited with status ${exitCode}\n`);
    assert.deepEqual(names, exitCode === 0 ? ["xaa", "xab"] : ["xaa"]);
    assert.deepEqual(await files(result.fs), {});
  });
}
