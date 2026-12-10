import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-yq/src/dot-path-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native unquoted dot paths`, async () => {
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
    const jq = await shell.exec("jq -nc .123");
    assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, "0.123\n", ""]);
    await shell.exec('printf \'"123": 1\\n"foo+0e3": two\\n\' > /data.yaml');
    const inplace = await shell.exec("yq -i '.123 += 1' /data.yaml");
    assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, '"123": 2\n"foo+0e3": two\n');
    const split = await shell.exec("yq -s '.foo+0e3' . /data.yaml");
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /two.yml")).stdout, '"123": 2\n"foo+0e3": two\n');
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
