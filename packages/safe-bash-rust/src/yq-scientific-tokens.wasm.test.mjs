import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-yq/src/scientific-token-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native scientific expression tokens`, async () => {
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
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode ?? 0, item.stdout, item.stderr ?? ""], item.args.at(-1));
    }
    const jq = await shell.exec("jq -nc '[0e3,10e3,0.1e3]'");
    assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, "[0E+3,1.0E+4,1E+2]\n", ""]);
    await shell.exec("printf 'a: 1\n' > /data.yaml");
    const inplace = await shell.exec("yq -i '.a = 0e3' /data.yaml");
    assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [1, "", 'Error: 1:7: lexer: invalid input text "e3"\n']);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, "a: 1\n");
    const invalidSplit = await shell.exec("yq -s '0e3' . /data.yaml");
    assert.deepEqual([invalidSplit.exitCode, invalidSplit.stdout, invalidSplit.stderr], [1, "", 'Error: 1:2: lexer: invalid input text "e3"\n']);
    const split = await shell.exec('yq -s \'"piece" # filename\' . /data.yaml');
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /piece.yml")).stdout, "a: 1\n");
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
