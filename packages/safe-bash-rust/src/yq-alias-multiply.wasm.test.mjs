import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/alias-multiply-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native alias multiplication`, async () => {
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
    for (const item of cases.filter(item => item.exitCode !== 0)) {
      assert.equal((await shell.exec("cat > /aliases.yaml", {stdin: item.input})).exitCode, 0);
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq -i ${args} /aliases.yaml`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr]);
      assert.equal((await shell.exec("cat /aliases.yaml")).stdout, item.input);
    }
    for (const [expression, expected] of [["2 * 1.5", "3\n"], ['"n" * 2', "nn\n"], ['2 * "n"', "nn\n"]]) {
      const result = await shell.exec(`jq -nr '${expression}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
