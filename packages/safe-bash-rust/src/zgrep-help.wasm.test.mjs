import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("zgrep help agrees between TypeScript and native Rust", async () => {
  const rust = new RustWasmBash({cwd: "/", forceNative: true});
  const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
  const ts = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  try {
    let expected;
    for (const shell of [ts, rust]) {
      const result = await shell.exec("zgrep --help");
      assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
      assert.match(result.stdout, /^Usage: zgrep /u);
      assert.match(result.stdout, /gzip.*plain/u);
      assert.doesNotMatch(result.stdout, /--recursive|--dereference-recursive|--directories|--devices/u);
      if (expected !== undefined) assert.equal(result.stdout, expected);
      expected = result.stdout;
    }
    assert.equal(rust._companion, null);
  } finally {await ts.dispose();await rust.dispose();}
});
