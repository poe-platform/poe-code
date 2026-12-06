import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("native Wasm applies simple shell casing without changing raw bytes", async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const [source, expected] of [
      ['LC_ALL=C.UTF-8; value="ᾀßİΣé"; printf "%s\\n" "${value@U}" "${value@u}" "${value@L}" "${value^^?}"', "ᾈßİΣÉ\nᾈßİΣé\nᾀßiσé\nᾈßİΣÉ\n"],
      ['LC_ALL=C; value="ᾀßİΣé"; printf "%s\\n" "${value@U}" "${value@L}"', "ᾀßİΣé\nᾀßİΣé\n"],
      ["LC_ALL=C.UTF-8; value=$'\\377a'; printf '%q\\n' \"${value@U}\" \"${value@u}\"", "$'\\377A'\n$'\\377a'\n"],
    ]) {
      const result = await shell.exec(source);
      assert.deepEqual([result.exitCode, result.stderr, result.stdout], [0, "", expected]);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
