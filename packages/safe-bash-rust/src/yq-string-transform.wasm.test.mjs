import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import {readFile} from "node:fs/promises";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/string-transform-cases.json", import.meta.url), "utf8"));

test("Rust yq matches native string transforms", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode ?? 0, item.stdout, item.stderr ?? ""], item.args.at(-1));
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
