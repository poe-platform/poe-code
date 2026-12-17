import assert from "node:assert/strict";
import test from "node:test";
import { createOptionsParser, formats } from "./options.js";

const parseOptions = createOptionsParser([
  { ...formats.xz, format: "xz", names: ["xz", "unxz", "xzcat"] },
]);

test("XZ defaults to upstream preset 6 and preserves explicit presets", () => {
  assert.equal(parseOptions("xz", []).level, 6);
  assert.equal(parseOptions("xz", ["-1"]).level, 1);
  assert.equal(parseOptions("xz", ["--fast"]).level, 0);
});
