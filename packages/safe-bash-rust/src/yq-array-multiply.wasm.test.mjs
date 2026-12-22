import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/array-multiply-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq replaces arrays while preserving merge presentation`, async () => {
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
    const input = 'a: [1, 2]\nb:\n  - 3\n  - 4\n';
    const expected = 'a: [3, 4]\nb:\n  - 3\n  - 4\n';
    assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
    const split = await shell.exec(`yq -s '"result"' '.a *= .b' /data.yaml`);
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /result.yml")).stdout, expected);
    const saved = await shell.exec("yq -i '.a *= .b' /data.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, expected);
    const rejected = await shell.exec("yq -i '.a *= true' /data.yaml");
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.equal((await shell.exec("cat /data.yaml")).stdout, expected);
    const aliased = 'a: &a [1, 2]\nb: *a\nc: [3, 4]\n';
    assert.equal((await shell.exec(`printf '%s' '${aliased}' > /aliases.yaml`)).exitCode, 0);
    const aliasRejected = await shell.exec("yq -i '.b *= .c' /aliases.yaml");
    assert.deepEqual([aliasRejected.exitCode, aliasRejected.stdout, aliasRejected.stderr], [1, "", "Error: cannot multiply  with !!seq\n"]);
    assert.equal((await shell.exec("cat /aliases.yaml")).stdout, aliased);
    const jq = await shell.exec("jq -n '[1] * [2]'");
    assert.equal(jq.exitCode, 5);
    assert.equal(jq.stdout, "");
    assert.ok(jq.stderr.includes(runtime === "Rust" ? "cannot apply *" : "cannot be multiplied"), jq.stderr);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
