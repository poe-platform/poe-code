import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/float-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves float types and spelling`, async () => {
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
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode ?? 0, item.stdout, item.stderr ?? ""], item.name);
    }
    const jq = await shell.exec("jq -nc '[1.0+1, 1/1, 1.0-1]'");
    assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, "[2,1,0]\n", ""]);
    const jqOverflow = await shell.exec("jq -nc '[1e308 * 1e308, -1e308 * 1e308, (1e308 * 1e308) - (1e308 * 1e308)]'");
    assert.deepEqual([jqOverflow.exitCode, jqOverflow.stdout, jqOverflow.stderr], [0, "[1.7976931348623157e+308,-1.7976931348623157e+308,null]\n", ""]);
    await shell.exec("printf 'a: 1e308\\n' > /data.yaml");
    const inplace = await shell.exec("yq -i -ojson '1, (.a *= .a)' /data.yaml");
    assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [1, "", `Error: ${"json: error calling MarshalJSON for type *yqlib.CandidateNode: ".repeat(2)}json: unsupported value: +Inf\n`]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, "a: 1e308\n");
    assert.equal((await shell.exec("printf 'a: 1.0\\n' > /float.yaml")).exitCode, 0);
    const update = await shell.exec("yq -i '.a *= 1000000' /float.yaml");
    assert.deepEqual([update.exitCode, update.stdout, update.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /float.yaml")).stdout, "a: 1e+06\n");
    const split = await shell.exec("yq -s '1 / 100000' .a /float.yaml");
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /1e-05.yml")).stdout, "1e+06\n");
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
