import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq emits explicit null literals and saves their spelling`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  }
  try {
    for (const expression of ["null", "null + null", "null | . + null"]) {
      const result = await shell.exec(`yq -n '${expression}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "null\n", ""]);
    }
    assert.equal((await shell.exec("printf 'a: 1\\n' > /data.yaml")).exitCode, 0);
    for (const command of ["yq -s '\"result\"' null /data.yaml", "yq -i null /data.yaml"]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /result.yml")).stdout, "null\n");
    }
    assert.equal((await shell.exec("cat /data.yaml")).stdout, "null\n");
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
