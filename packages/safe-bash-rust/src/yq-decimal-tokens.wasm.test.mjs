import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/decimal-token-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native decimal token boundaries`, async () => {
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
    assert.equal((await shell.exec("printf 'a: old\\n' > /data.yaml")).exitCode, 0);
    for (const command of ["yq -i '.a = 1-1' /data.yaml", "yq -s '1-1' . /data.yaml"]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", "Error: bad expression, please check expression syntax\n"]);
      assert.equal((await shell.exec("cat /data.yaml")).stdout, "a: old\n");
      assert.equal((await shell.exec("test -e /0.yml")).exitCode, 1);
    }
    for (const [expression, expected] of [["1-1", "0\n"], ["1 -1", "0\n"], ["- 1", "-1\n"], ["-(1)", "-1\n"]]) {
      const result = await shell.exec(`jq -n '${expression}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
