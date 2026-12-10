import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/assignment-style-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves scalar styles when assigning different types`, async () => {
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
    const input = 'a: "old"\nb: ~\n';
    for (const [expression, expected, tag] of [
      [".a = .b", "a: ~\nb: ~\n", "!!null\n"],
      [".b = .a", 'a: "old"\nb: "old"\n', "!!str\n"],
    ]) {
      assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
      for (const command of [`yq -s '"result"' '${expression}' /data.yaml`, `yq -i '${expression}' /data.yaml`]) {
        const result = await shell.exec(command);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
        assert.equal((await shell.exec("cat /result.yml")).stdout, expected);
      }
      assert.equal((await shell.exec("cat /data.yaml")).stdout, expected);
      assert.equal((await shell.exec("yq '.b | tag' /data.yaml")).stdout, tag);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
