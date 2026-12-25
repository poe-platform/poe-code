import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("Rust jq stops repeat at a finite consumer without a companion", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [filter, stdout] of [
      ["[limit(3;repeat(.+1))]", "[1,1,1]\n"],
      ["[limit(5;repeat(.+1,.+2))]", "[1,2,1,2,1]\n"],
      ['first(repeat(1,error("unused")))', "1\n"],
    ]) {
      const result = await shell.exec(`printf 0 | jq -c '${filter}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], filter);
      assert.equal(shell._companion, null);
    }
  } finally {await shell.dispose();}
});
