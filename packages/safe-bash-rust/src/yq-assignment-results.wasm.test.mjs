import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";

const cases = JSON.parse(await readFile(new URL("../tests/fixtures/yq-assignment-results.json", import.meta.url), "utf8"));
for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq emits completed assignments once`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      for (const mode of ["eval", "eval-all"]) {
        const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
        const result = await shell.exec(`yq ${mode} ${args}`, {stdin: item.input});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], `${mode} ${args}`);
      }
    }
    const input = "a: 1\nb: 10\n";
    assert.equal((await shell.exec("cat > /input.yml", {stdin: input})).exitCode, 0);
    const saved = await shell.exec("yq -i '.a = (2, 3)' /input.yml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /input.yml")).stdout, "a: 3\nb: 10\n");
    const split = await shell.exec(`yq -s '"result_" + $index' '.a = (2, 3)'`, {stdin: input});
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /result_0.yml")).stdout, "a: 3\nb: 10\n");
    assert.notEqual((await shell.exec("cat /result_1.yml")).exitCode, 0);
    for (const [expression, stdout] of [
      [".a = (2, 3)", '{"a":2}\n{"a":3}\n'],
      [".a |= (2, 3)", '{"a":2}\n'],
      [".a = empty", ""],
      [".a |= empty", "{}\n"],
    ]) {
      const result = await shell.exec(`jq -c '${expression}'`, {stdin: '{"a":1}'});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
