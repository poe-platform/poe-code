import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-yq/src/integer-range-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native integer expression bounds`, async () => {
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
    const jq = await shell.exec("jq -nc 9223372036854775808");
    assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, "9223372036854775808\n", ""]);
    await shell.exec("printf 'a: old\\n' > /data.yaml");
    for (const command of [
      "yq -i '.a = 9223372036854775808' /data.yaml",
      "yq -s '9223372036854775808' . /data.yaml",
    ]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr],
        [1, "", 'Error: strconv.ParseInt: parsing "9223372036854775808": value out of range\n']);
      assert.equal((await shell.exec("cat /data.yaml")).stdout, "a: old\n");
      assert.equal((await shell.exec("test ! -e /9223372036854775808.yml")).exitCode, 0);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
