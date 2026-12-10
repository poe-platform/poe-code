import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/string-repeat-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq repeats strings only with integer counts`, async () => {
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
    const input = 's: "ab"\nn: 2\n';
    for (const [expression, expected] of [
      [".s *= .n", 's: "abab"\nn: 2\n'],
      [".n *= .s", 's: "ab"\nn: "abab"\n'],
    ]) {
      assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
      for (const command of [`yq -s '"result"' '${expression}' /data.yaml`, `yq -i '${expression}' /data.yaml`]) {
        const result = await shell.exec(command);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
        assert.equal((await shell.exec("cat /result.yml")).stdout, expected);
      }
      assert.equal((await shell.exec("cat /data.yaml")).stdout, expected);
    }
    const invalid = 's: "ab"\nn: 1.5\n';
    assert.equal((await shell.exec(`printf '%s' '${invalid}' > /data.yaml`)).exitCode, 0);
    const rejected = await shell.exec("yq -i '.s *= .n' /data.yaml");
    assert.deepEqual([rejected.exitCode, rejected.stdout, rejected.stderr], [1, "", "Error: cannot multiply !!str with !!float\n"]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, invalid);
    for (const [expression, expected] of [['"ab" * 1.5', "ab\n"], ['"ab" * -2', "null\n"]]) {
      const jq = await shell.exec(`jq -nr '${expression}'`);
      assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, expected, ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust yq rejects oversized UTF-8 repetition before allocating", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const result = await shell.exec(`yq -n '"é" * 4096'`, {limits: {maxMemoryBytes: 4096}});
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("maxValueBytes"), result.stderr);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
