import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-yq/src/nonfinite-cases.json" with {type: "json"};

test("Rust yq preserves non-finite floats", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      for (const file of item.files ?? []) await shell.exec(`printf '%s' '${file.before.replaceAll("'", "'\\''")}' > ${file.path}`);
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.name);
      for (const file of item.files ?? []) assert.equal((await shell.exec(`cat ${file.path}`)).stdout, file.after, item.name);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
