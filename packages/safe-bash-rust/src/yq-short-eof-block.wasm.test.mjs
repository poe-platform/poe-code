import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/short-eof-block-cases.json", import.meta.url), "utf8"));

test("Rust yq retains short EOF blank lines in block values", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], `${item.args.join(" ")} on ${item.input}`);
    }
    const input = '|+\n    one\n\n ';
    assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
    const saved = await shell.exec("yq -ojson -I0 -i '.' /data.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, '"one\\n\\n\\n"\n');
    const split = await shell.exec(`yq -ojson -I0 -s '"result"' '.'`, {stdin: '|-\n  hello\n'});
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /result.json")).stdout, '"hello"\n');
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
