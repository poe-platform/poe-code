import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/scalar-concat-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves scalar spelling and presentation when concatenating`, async () => {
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
    assert.equal((await shell.exec("cat > /data.yaml", {stdin: 'a: &n !!int "0x10"\n'})).exitCode, 0);
    const saved = await shell.exec("yq -i '.a += \"x\"' /data.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, 'a: &n !!str "0x10x"\n');
    for (const expression of ['1 + "x"', '"x" + true', '[] + "x"', '"x" + {}']) {
      const jq = await shell.exec(`jq -n '${expression}'`);
      assert.notEqual(jq.exitCode, 0);
      assert.equal(jq.stdout, "");
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust yq bounds mixed scalar concatenation", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const result = await shell.exec(`yq -n '("é" * 2040) + 1234567890123456789'`, {limits: {maxMemoryBytes: 4096}});
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /max(?:Value|Memory)Bytes/u);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
