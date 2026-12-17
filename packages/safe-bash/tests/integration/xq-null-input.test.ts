import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { evalSyncXq, xqCommands } from "../../src/commands/xq/index.js";

for (const xml of ["not XML", "<a/>"]) {
  test(`xq null input keeps shell execution consistent with explicit limits: ${xml}`, async () => {
    const results = [];
    for (const options of [{}, { limits: {} }]) {
      const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(xqCommands(options));
      try {
        results.push(await shell.exec("xq -n 42", { stdin: new TextEncoder().encode(xml) }));
      } finally { await shell.dispose(); }
    }
    for (const result of results) {
      assert.equal(result.exitCode, xml === "<a/>" ? 0 : 1, result.stderr);
      assert.equal(result.stdout, "42\n");
      if (xml === "<a/>") assert.equal(result.stderr, "");
      else assert.ok(result.stderr.includes("Invalid XML:"), result.stderr);
    }
    assert.equal(results[0]!.stderr, results[1]!.stderr);
  });
}

test("xq published synchronous evaluator rejects invalid null input", () => {
  assert.equal(evalSyncXq(new TextEncoder().encode("not XML"), ["-n", "42"]), undefined);
  assert.deepEqual(evalSyncXq(new TextEncoder().encode("<a/>"), ["-n", "42"]), { jsonStr: "null", jqArgs: ["-n", "42"] });
});
