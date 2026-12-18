import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("Wasm conditionals use virtual descriptors and locale-aware matching", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const script of [
      "[[ -e /dev/stdout && ! -e /dev/fd/9 ]]",
      "LC_ALL=C.utf8; [[ é == [[:alpha:]] && é =~ [[:alpha:]] ]]",
      "LC_ALL=en_US.utf8; [[ é =~ [a-z] && a =~ [[.a.]] && é =~ [[=e=]] ]]",
      "re='^(ab)\\1$'; [[ abab =~ $re ]] && [[ ${BASH_REMATCH[1]} == ab ]]",
    ]) {
      const out = await shell.exec(script);
      assert.deepEqual([out.exitCode, out.stdout, out.stderr], [0, "", ""], script);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
