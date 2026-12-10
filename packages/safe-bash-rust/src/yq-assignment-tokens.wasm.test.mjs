import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/assignment-token-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native assignment token boundaries`, async () => {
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
    assert.equal((await shell.exec("printf 'a: 4\\n' > /data.yaml; printf 'old\\n' > /0.yml")).exitCode, 0);
    for (const operator of ["/", "//"]) for (const command of [`yq -i '.a ${operator}= 2' /data.yaml`, `yq -s '.a ${operator}= 2' . /data.yaml`]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", `Error: '${operator}' expects 2 args but there is 1\n`]);
      assert.equal((await shell.exec("cat /data.yaml")).stdout, "a: 4\n");
      assert.equal((await shell.exec("cat /0.yml")).stdout, "old\n");
    }
    for (const [expression, expected] of [["4 | . /= 2", "2\n"], ["null | . //= 2", "2\n"], ["4 | . //= 2", "4\n"]]) {
      const result = await shell.exec(`jq -nc '${expression}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
