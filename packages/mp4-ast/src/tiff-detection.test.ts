import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";

it("recognizes both TIFF byte orders from their complete four-byte signatures", () => {
  const plugin = image2Ast();
  for (const header of ["49492a00", "4d4d002a"]) {
    const bytes = Buffer.from(header, "hex");
    assert.equal(plugin.detect(bytes), true);
    assert.equal(plugin.detect(bytes, "image.bin"), true);
    for (let length = 0; length < bytes.length; length++) {
      assert.equal(plugin.detect(bytes.subarray(0, length)), false);
    }
    for (let index = 0; index < bytes.length; index++) {
      const invalid = Buffer.from(bytes);
      invalid[index] = invalid[index]! ^ 0xff;
      assert.equal(plugin.detect(invalid), false);
    }
  }
});
