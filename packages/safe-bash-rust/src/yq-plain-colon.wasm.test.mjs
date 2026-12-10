import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";

// Output captured from Mike yq 4.54.3.
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/plain-colon-cases.json", import.meta.url), "utf8"));
for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves plain colons and mapping separators`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const result = await shell.exec("yq -o=json -I=0 '.'", {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.input);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
