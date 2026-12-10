import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";
const {cases} = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/contains-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native containment`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const expression = "'" + item.expression.replaceAll("'", "'\\''") + "'";
      const result = await shell.exec(`yq ${expression}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], `${item.expression} on ${item.input}`);
    }
    const numbers = await shell.exec("jq 'contains(1.0)'", {stdin: "1"});
    assert.deepEqual([numbers.exitCode, numbers.stdout, numbers.stderr], [0, "true\n", ""]);
    const mismatch = await shell.exec("jq 'contains(1)'", {stdin: "null"});
    assert.notEqual(mismatch.exitCode, 0);
    assert.ok(mismatch.stderr.includes("cannot have their containment checked"));
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
