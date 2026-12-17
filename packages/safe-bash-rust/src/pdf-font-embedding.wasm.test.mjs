import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import test from "node:test";

test("WASM embeds each bundled PDF font exactly once", () => {
  const wasm = readFileSync(new URL("../dist/safe_bash_rust.wasm", import.meta.url));
  for (const directory of ["../../pdf-ast-rust/src/fonts/", "../../terminal-png-rust/assets/"]) {
    const url = new URL(directory, import.meta.url);
    for (const name of readdirSync(url)) {
      if (!name.endsWith(".ttf") || name === "terminal-glyph-fallback.ttf") continue;
      const font = readFileSync(new URL(name, url));
      const offset = wasm.indexOf(font);
      assert.notEqual(offset, -1, `${name} must remain embedded`);
      assert.equal(wasm.indexOf(font, offset + 1), -1, `${name} must be embedded only once`);
    }
  }
});
