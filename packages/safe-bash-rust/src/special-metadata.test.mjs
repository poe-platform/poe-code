import { test } from "node:test";
import assert from "node:assert/strict";
import { RustWasmBash } from "./index.js";

test("native metadata preserves special inode modes without treating them as regular files", () => {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const view = new DataView(memory.buffer);
  // The host metadata protocol carries raw POSIX type bits even if its legacy
  // ordinary-file discriminator is zero. No content read is needed for stat.
  for (const [mode, type] of [[0o020600, "character"], [0o010600, "fifo"], [0o140600, "socket"]]) {
    view.setUint32(0, 0, true); view.setUint32(8, mode, true);
    const stat = RustWasmBash.prototype._decodeStat.call({ exports: { memory } }, 0, 76);
    assert.equal(stat.type, type); assert.equal(stat.mode, mode); assert.equal(stat.isFile, false);
  }
});
