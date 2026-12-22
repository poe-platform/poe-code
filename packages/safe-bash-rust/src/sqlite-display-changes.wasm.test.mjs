import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-sqlite3/src/display-changes-cases.json", import.meta.url), "utf8"));

for (const item of cases) test(`Rust sqlite3 display changes: ${item.name}`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
    const result = await shell.exec(`sqlite3 ${args}`, {stdin: item.input});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.args.join(" "));
    for (const [path, content] of Object.entries(item.files ?? {})) {
      assert.equal((await shell.exec(`cat ${path}`)).stdout, content);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
