import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/commented-sequence-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves commented sequence entries and sibling boundaries`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.input);
    }
    assert.equal((await shell.exec("printf '%s\\n' '- # comment' '- 1' > /data.yaml")).exitCode, 0);
    for (const command of ["yq -ojson -I0 -s '\"result\"' . /data.yaml", "yq -ojson -I0 -i . /data.yaml"]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /result.json")).stdout, "[null,1]\n");
    }
    assert.equal((await shell.exec("cat /data.yaml")).stdout, "[null,1]\n");
    assert.equal((await shell.exec("printf '%s\\n' '- # comment' '- 1' > /data.yaml")).exitCode, 0);
    assert.equal((await shell.exec("yq -i . /data.yaml")).exitCode, 0);
    assert.equal((await shell.exec("yq -ojson -I0 . /data.yaml")).stdout, "[null,1]\n");
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
