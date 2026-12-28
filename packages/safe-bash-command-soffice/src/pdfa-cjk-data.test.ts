import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { decodePdfaCjkFont } from "./pdfa-cjk-data.js";

it("restores the exact CJK font program from the shared canonical face", () => {
  const bytes = decodePdfaCjkFont();
  assert.equal(bytes.length, 9_809_124);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "472b8f4082cd1cac83c935f967489b16e1c5c962f572b25232dd52d62ce90b71");
});

it("gives each document its own mutable font bytes", () => {
  const first = decodePdfaCjkFont(), original = first[0];
  first[0] = 255;
  assert.equal(decodePdfaCjkFont()[0], original);
});
