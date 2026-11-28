import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("Rust col resolves overstrikes and reverse feeds without a bridge", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [script, stdout] of [
      ["printf 'ab\\bc\\tZ\\n' | col -bx", "ac      Z\n"],
      ["printf 'a\\nb\\vc\\n' | col -b", "ac\nb\n"],
      ["printf 'a\\nb\\0337c\\n' | col -bx", "ac\nb\n"],
      ["printf 'a\\0337b\\n' | col -bx", " b\na\n"],
      ["printf 'a\\0339b\\0338c\\n' | col -bx", "a c\n b\n"],
      ["printf 'a\\0338b\\0338c\\n' | col -bx", "  c\nab\n"],
      ["printf '\\0338\\0338\\0338a' | col -bx", "a\n"],
      ["printf 'a\\0339b\\n' | col -bfx", "a\x1b9\r b\n\x1b9"],
      ["printf 'a\\0339b' | col --fine -bx", "a\x1b9\r b\x1b9\r"],
      ["printf 'a\\0338b\\n' | col -bfx", " b\x1b9\ra\n"],
      ["printf 'a\\n\\n\\0338b' | col -bfx", "a\n\x1b9b\x1b9\r"],
      ["printf '界\\tZ\\n' | col -x", "界      Z\n"],
      ["printf 'a\\000b\\n' | col -x", "ab\n"],
      ["printf 'a\\000b\\n' | col -xp", "a\0b\n"],
    ]) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    }
    const help = await shell.exec("col --help");
    assert.equal(help.exitCode, 0);
    assert.match(help.stdout, /--no-backspaces/u);
    assert.match(help.stdout, /--fine/u);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
