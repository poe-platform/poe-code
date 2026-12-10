import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/null-output-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq emits explicit null literals and saves their spelling`, async () => {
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
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.args.at(-1));
    }
    for (const expression of ["null", "null + null", "null | . + null"]) {
      const result = await shell.exec(`yq -n '${expression}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "null\n", ""]);
    }
    assert.equal((await shell.exec("printf 'a: 1\\n' > /data.yaml")).exitCode, 0);
    for (const command of ["yq -s '\"result\"' null /data.yaml", "yq -i null /data.yaml"]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /result.yml")).stdout, "null\n");
    }
    assert.equal((await shell.exec("cat /data.yaml")).stdout, "null\n");
    assert.equal((await shell.exec("printf 'a: ~\\nb: null\\nc:\\n' > /data.yaml")).exitCode, 0);
    for (const command of ["yq -s '\"spelling\"' '.a = null' /data.yaml", "yq -i '.a = null' /data.yaml"]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /spelling.yml")).stdout, "a: null\nb: null\nc:\n");
    }
    assert.equal((await shell.exec("cat /data.yaml")).stdout, "a: null\nb: null\nc:\n");
    for (const input of ["-\n", "a:\n  -\n  - null\n", '- "- "\n-\n']) {
      const result = await shell.exec("yq .", {stdin: input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, input, ""]);
    }
    assert.equal((await shell.exec("printf 'a:\\n  -\\n  - null\\n' > /data.yaml")).exitCode, 0);
    for (const command of ["yq -s '\"empty\"' . /data.yaml", "yq -i . /data.yaml"]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /empty.yml")).stdout, "a:\n  -\n  - null\n");
    }
    assert.equal((await shell.exec("cat /data.yaml")).stdout, "a:\n  -\n  - null\n");
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
