import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/merge-flags-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq merge flags match native semantics`, async () => {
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
    const input = 'a: [1, 2]\nb: [3, 4]\n';
    const expected = 'a: [1, 2, 3, 4]\nb: [3, 4]\n';
    assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
    const saved = await shell.exec("yq -i '.a = .a *+ .b' /data.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, expected);
    for (const expression of [".a = .a *+ true", ".a = .a *d {}", ".a = .a *? true", ".a = .a *n true"]) {
      const rejected = await shell.exec(`yq -i '${expression}' /data.yaml`);
      assert.equal(rejected.exitCode, 1);
      assert.equal(rejected.stdout, "");
      assert.equal((await shell.exec("cat /data.yaml")).stdout, expected);
    }
    assert.equal((await shell.exec("printf 'a: [1]\\n' > /left.yml; printf 'a: [2]\\nb: 5\\n' > /right.yml")).exitCode, 0);
    const all = await shell.exec("yq ea 'select(fi == 0) *+ select(fi == 1)' /left.yml /right.yml");
    assert.deepEqual([all.exitCode, all.stdout, all.stderr], [0, "a: [1, 2]\nb: 5\n", ""]);
    const chain = await shell.exec("yq ea '2 *+ 3 + 1' /left.yml /right.yml");
    assert.equal(chain.exitCode, 0);
    assert.equal(chain.stdout, "8\n".repeat(8));
    for (const [expression, expected] of [["2 * 3 + 1", "7\n"], ['{"a":1} * {"b":2}', '{"a":1,"b":2}\n']]) {
      const jq = await shell.exec(`jq -nc '${expression}'`);
      assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, expected, ""]);
    }
    assert.notEqual((await shell.exec("jq -n '[1] *+ [2]' ")).exitCode, 0);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust yq bounds flagged merge memory and member work", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const items = Array(16).fill(0).join(",");
    const memory = await shell.exec(`yq -n '[${items}] *+d [${items}]'`, {limits: {maxMemoryBytes: 4096}});
    assert.notEqual(memory.exitCode, 0);
    assert.equal(memory.stdout, "");
    assert.match(memory.stderr, /maxMemoryBytes|maxValueBytes/u);
    const steps = await shell.exec("yq -ojson -I0 '.a *+ .b'", {
      stdin: JSON.stringify({a: [1], b: Array(30).fill(1)}), limits: {maxLoopIterations: 24},
    });
    assert.notEqual(steps.exitCode, 0);
    assert.equal(steps.stdout, "");
    assert.match(steps.stderr, /maxSteps/u);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});


test("Rust deep merges charge new array elements before saving files", async () => {
  const input = JSON.stringify({a: [], b: Array(40).fill(1)}) + "\n";
  const shell = new RustWasmBash({cwd: "/", forceNative: true, files: {"/data.json": input}});
  try {
    shell.setLimits({maxLoopIterations: 30});
    const result = await shell.exec("yq -i '.a = .a *d .b' /data.json");
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /maxSteps/);
    shell.setLimits({});
    assert.equal((await shell.exec("cat /data.json")).stdout, input);
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
