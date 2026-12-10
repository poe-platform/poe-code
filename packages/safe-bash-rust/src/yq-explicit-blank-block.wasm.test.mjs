import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/explicit-blank-block-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq retains explicitly indented whitespace in block values`, async () => {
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
    const input = "a: |2+\n    ";
    assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
    const saved = await shell.exec("yq -i '.' /data.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, 'a: |2\n    \n');
    assert.equal((await shell.exec("yq -ojson -I0 . /data.yaml")).stdout, '{"a":"  \\n"}\n');
    const split = await shell.exec(`yq --unwrapScalar=false -s '"result"' '.'`, {stdin: '|2+\n    '});
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /result.yml")).stdout, '|2\n    \n');
    assert.equal((await shell.exec("yq -ojson -I0 . /result.yml")).stdout, '"  \\n"\n');
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
