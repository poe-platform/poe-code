import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq uses minimum YAML indentation for -I0 and -I1`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  }
  const source = "a:\n  b:\n    - 1\n    - 2\n";
  try {
    for (const flags of ["", "-I0", "-I1"]) {
      const result = await shell.exec(`yq ${flags} .`, {stdin: source});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, source, ""], flags);
      const nul = await shell.exec(`yq ${flags} -0 .`, {stdin: source});
      assert.deepEqual([nul.exitCode, nul.stdout, nul.stderr], [0, `${source.slice(0, -1)}\0`, ""], flags);
      await shell.exec(`printf '%s' '${source}' > /data.yaml`);
      const inplace = await shell.exec(`yq ${flags} -i . /data.yaml; cat /data.yaml`);
      assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [0, source, ""], flags);
      const split = await shell.exec(`yq ${flags} -s '"piece"' . /data.yaml; cat /piece.yml`);
      assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, source, ""], flags);
    }
    const json = await shell.exec("yq -ojson -I0 .", {stdin: source});
    assert.deepEqual([json.exitCode, json.stdout, json.stderr], [0, '{"a":{"b":[1,2]}}\n', ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
