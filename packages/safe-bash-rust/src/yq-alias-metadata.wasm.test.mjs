import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import {readFile} from "node:fs/promises";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/alias-metadata-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq alias metadata matches native`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const c of cases) {
      const command = "yq " + c.args.map(arg => "'" + arg.replaceAll("'", "'\\''") + "'").join(" ");
      const result = await shell.exec(command, {stdin: c.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], c.expected, command + "\n" + c.input);
    }
    const jq = await shell.exec("jq -c 'map(type)'", {stdin: '[{},[],"x",null,true,1]'});
    assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, '["object","array","string","null","boolean","number"]\n', ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
