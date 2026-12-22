import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/null-multiply-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves asymmetric null multiplication`, async () => {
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
    for (const [input, expected] of [
      ['a: "text"\nb: null\n', 'a: "text"\nb: null\n'],
      ["a: null\nb: [1, 2]\n", "a: [1, 2]\nb: [1, 2]\n"],
      ["a: null\nb: {x: {y: 2}}\n", "a:\n  x:\n    y: 2\nb: {x: {y: 2}}\n"],
    ]) {
      assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
      const split = await shell.exec(`yq -s '"result"' '.a *= .b' /data.yaml`);
      assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /result.yml")).stdout, expected);
      const saved = await shell.exec(`yq -i '.a *= .b' /data.yaml`);
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /data.yaml")).stdout, expected);
    }
    const invalid = "a: null\nb: 2\n";
    assert.equal((await shell.exec(`printf '%s' '${invalid}' > /data.yaml`)).exitCode, 0);
    const rejected = await shell.exec("yq -i '.a *= .b' /data.yaml");
    assert.deepEqual([rejected.exitCode, rejected.stdout, rejected.stderr], [1, "", "Error: cannot multiply !!null with !!int\n"]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, invalid);
    for (const expression of ["null * 2", "2 * null", "null * null"]) {
      const jq = await shell.exec(`jq -n '${expression}'`);
      assert.equal(jq.exitCode, 5);
      assert.equal(jq.stdout, "");
      assert.ok(jq.stderr.includes(runtime === "Rust" ? "cannot apply *" : "cannot be multiplied"), jq.stderr);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
