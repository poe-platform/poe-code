import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-yq/src/float-tag-cases.json" with {type: "json"};

test("Rust yq preserves explicit float tags", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.name);
    }
    for (const item of cases.filter(item => item.args.at(-1) === ".c = 3")) for (const mode of ["-i", "-s '\"piece\"'"]) {
      await shell.exec(`printf '%s' '${item.input.replaceAll("'", "'\\''")}' > /data.yaml`);
      const result = await shell.exec(`yq ${mode} '.c = 3' /data.yaml`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      const path = mode === "-i" ? "/data.yaml" : "/piece.yml";
      assert.equal((await shell.exec(`cat ${path}`)).stdout, item.stdout);
      const types = await shell.exec(`yq -ojson -I0 '[.a,.b] | map(type)' ${path}`);
      assert.deepEqual([types.exitCode, types.stdout, types.stderr], [0, '["!!float","!!float"]\n', ""]);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
