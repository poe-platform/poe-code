import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves empty collections`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const source of ["[]", "{}", "items: []\nmeta: {}\n"]) {
      const result = await shell.exec(`printf '%s' '${source}' | yq .`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, source.endsWith("\n") ? source : `${source}\n`);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
