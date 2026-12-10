import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/compact-sequence-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq compacts YAML sequence indentation without compacting JSON`, async () => {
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
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], `${item.args.join(" ")} on ${item.input}`);
    }
    assert.equal((await shell.exec("printf 'a:\\n  - 1\\n  - 2\\n' > /data.yaml")).exitCode, 0);
    for (const command of ["yq -c -s '\"result\"' . /data.yaml", "yq -c -i . /data.yaml"]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /result.yml")).stdout, "a:\n- 1\n- 2\n");
    }
    assert.equal((await shell.exec("cat /data.yaml")).stdout, "a:\n- 1\n- 2\n");
    assert.equal((await shell.exec("yq -0 -c . /data.yaml")).stdout, "a:\n- 1\n- 2\0");
    const json = await shell.exec("yq -ojson -c -s '\"result\"' . /data.yaml");
    assert.deepEqual([json.exitCode, json.stdout, json.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /result.json")).stdout, '{\n  "a": [\n    1,\n    2\n  ]\n}\n');
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
