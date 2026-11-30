import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";

const {cases} = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/regex-argument-cases.json", import.meta.url), "utf8"));

test("Rust yq regex arguments match native exit status and diagnostics", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.name);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust jq keeps string-only regex arguments", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const expression of ['match({})', 'capture(12)', 'match("a"; {})']) {
      const result = await shell.exec(`jq '${expression}'`, {stdin: '"aaa"\n'});
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /not a string/u);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
