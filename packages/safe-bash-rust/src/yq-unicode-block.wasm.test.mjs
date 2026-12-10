import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/unicode-block-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves Unicode whitespace in block values`, async () => {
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
    const input = "a: |-\n  \u00a0\n";
    assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
    const saved = await shell.exec("yq -ojson -I0 -i '.' /data.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, '{"a":"\u00a0"}\n');
    const split = await shell.exec(`yq -ojson -I0 -s '"result"' '.'`, {stdin: '|\n  one\n  \u00a0'});
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /result.json")).stdout, '"one\\n\u00a0"\n');
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
