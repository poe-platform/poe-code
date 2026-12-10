import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 shows widths and database filename`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [args, filename] of [["", ":memory:"], [":memory:", ":memory:"], ["relative.db", "relative.db"], ["/absolute.db", "/absolute.db"]]) {
      for (const [input, width] of [
        [".show\n", ""],
        [".width 4 -5 0\n.show\n", "4 -5 0 "],
        [".width 4 -5\n.width\n.show\n", ""],
        [".width 4 -5\n.width 2\n.show\n", "2 "],
      ]) {
        const result = await shell.exec(`sqlite3 ${args}`, {stdin: input});
        assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
        assert.ok(result.stdout.split("\n").includes(`       width: ${width}`), result.stdout);
        assert.ok(result.stdout.split("\n").includes(`    filename: ${filename}`), result.stdout);
      }
    }
    const redirected = await shell.exec("sqlite3 :memory: <<'SQL'\n.width 3 -4\n.output /settings\n.show\nSQL\ncat /settings");
    assert.deepEqual([redirected.exitCode, redirected.stderr], [0, ""]);
    assert.ok(redirected.stdout.split("\n").includes("       width: 3 -4 "), redirected.stdout);
    assert.ok(redirected.stdout.split("\n").includes("    filename: :memory:"), redirected.stdout);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
