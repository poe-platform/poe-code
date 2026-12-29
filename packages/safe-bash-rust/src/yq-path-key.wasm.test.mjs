import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/path-key-cases.json", import.meta.url), "utf8"));

test("Rust yq matches native path and key ancestry", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], `${item.args.join(" ")} on ${item.input}`);
    }
    assert.equal((await shell.exec("printf 'a: [7, 8]\\n' > /data.yaml")).exitCode, 0);
    const saved = await shell.exec("yq -ojson -I0 -i '.a[1] | path' /data.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, '["a",1]\n');
    const jq = await shell.exec("jq -c 'path(.a[0])'", {stdin: '{"a":[1]}\n'});
    assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, '["a",0]\n', '']);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
