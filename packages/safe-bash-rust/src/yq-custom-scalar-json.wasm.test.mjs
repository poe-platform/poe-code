import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/custom-scalar-json-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq coerces custom scalars only at JSON output`, async () => {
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
    const input = 'a: !custom "false"\n';
    assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
    const saved = await shell.exec("yq -ojson -I0 -i '.' /data.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, '{"a":true}\n');
    const split = await shell.exec(`yq -ojson -I0 -s '.a' '.'`, {stdin: input});
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /false.json")).stdout, '{"a":true}\n');
    const invalid = 'a: !custom "12\\n"\n';
    assert.equal((await shell.exec(`printf '%s' '${invalid}' > /bad.yaml`)).exitCode, 0);
    const failure = await shell.exec("yq -ojson -I0 -i '.' /bad.yaml");
    assert.equal(failure.exitCode, 1);
    assert.equal(failure.stdout, "");
    assert.equal((await shell.exec("cat /bad.yaml")).stdout, invalid);
    assert.equal((await shell.exec("printf old > /result.json")).exitCode, 0);
    const failedSplit = await shell.exec(`yq -ojson -I0 -s '"result"' '.'`, {stdin: invalid});
    assert.equal(failedSplit.exitCode, 1);
    assert.equal(failedSplit.stdout, "");
    assert.equal((await shell.exec("cat /result.json")).stdout, "old");
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
