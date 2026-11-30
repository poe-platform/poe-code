import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/merge-flags-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq supports flagged merge operators`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], `${item.args.join(" ")} on ${item.input}`);
    }
    const input = 'a: [1, 2]\nb: [3, 4]\n';
    assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
    const rejected = await shell.exec("yq -i '.a = (.a *+ true)' /data.yaml");
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.equal((await shell.exec("cat /data.yaml")).stdout, input);
    const saved = await shell.exec("yq -i '.a = (.a *+ .b)' /data.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, 'a: [1, 2, 3, 4]\nb: [3, 4]\n');
    const jq = await shell.exec("jq -n '2 *+ 3'");
    assert.notEqual(jq.exitCode, 0);
    assert.equal(jq.stdout, "");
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
