import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/arithmetic-associativity-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native arithmetic grouping`, async () => {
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
    assert.equal((await shell.exec("cat > /data.yaml", {stdin: "a: 20\nb: 3\nc: 2\n"})).exitCode, 0);
    const saved = await shell.exec("yq -i '.a -= .b - .c' /data.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, "a: 19\nb: 3\nc: 2\n");
    for (const [expression, expected] of [["10 - 3 - 2", "5\n"], ["2 * 3 + 4", "10\n"], ["20 / 2 / 2", "5\n"]]) {
      const jq = await shell.exec(`jq -n '${expression}'`);
      assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, expected, ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust yq evaluates long numeric chains with bounded memory", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  const expression = `1000${" - 1".repeat(2000)}`;
  try {
    const result = await shell.exec(`yq -n '${expression}'`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "1000\n", ""]);
    const limited = await shell.exec(`yq -n '${expression}'`, {limits: {maxMemoryBytes: 4096}});
    assert.notEqual(limited.exitCode, 0);
    assert.equal(limited.stdout, "");
    assert.match(limited.stderr, /limit/iu);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
