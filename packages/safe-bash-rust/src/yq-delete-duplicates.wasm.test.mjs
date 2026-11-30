import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";

const {cases} = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/delete-duplicate-cases.json", import.meta.url), "utf8"));

test("Rust yq deletes duplicate map keys with native key semantics", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.name);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
