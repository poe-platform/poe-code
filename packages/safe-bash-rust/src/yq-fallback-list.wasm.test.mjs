import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/fallback-list-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native fallback lists`, async () => {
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
    const input = 'a: [false, true, null]\nb: 7\n';
    assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
    const saved = await shell.exec("yq -ojson -I0 -i '[.a[] // .b]' /data.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, '[7,true,7]\n');
    const split = await shell.exec(`yq -ojson -I0 -s '"result"' '[.a[] // .b]'`, {stdin: input});
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /result.json")).stdout, '[7,true,7]\n');
    assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
    for (const command of [
      `yq -ojson -I0 -i '(true, false) // error("rhs")' /data.yaml`,
      `yq -ojson -I0 -s '"result"' '(true, false) // error("rhs")' /data.yaml`,
    ]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", "Error: rhs\n"]);
      assert.equal((await shell.exec("cat /data.yaml")).stdout, input);
      assert.equal((await shell.exec("cat /result.json")).stdout, '[7,true,7]\n');
    }
    const jq = await shell.exec(`jq -c '(true, false) // "fallback"'`, {stdin: 'null\n'});
    assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, 'true\n', '']);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
