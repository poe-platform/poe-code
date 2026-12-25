import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./classify.js";

// Recorded file/libmagic 5.45 results; no native tools run in CI.
for (const [hex, description, mime, encoding] of [
  ["686985780a", "ASCII text, with LF, NEL line terminators", "text/plain", "us-ascii"],
  ["686985", "ASCII text, with NEL line terminators", "text/plain", "us-ascii"],
  ["610d0a620d630a6485", "ASCII text, with CRLF, CR, LF, NEL line terminators", "text/plain", "us-ascii"],
  ["636166e985780a", "ISO-8859 text, with LF, NEL line terminators", "text/plain", "iso-8859-1"],
  ["68690a", "ASCII text", "text/plain", "us-ascii"],
  ["686900780a", "data", "application/octet-stream", "binary"],
  ["68698500780a", "data", "application/octet-stream", "binary"],
] as const) {
  test(`NEL text classification: ${hex}`, () => {
    for (const complete of [true, false]) {
      assert.deepEqual(classify(Buffer.from(hex, "hex"), complete), { description, mime, encoding });
    }
  });
}

test("Unicode NEL retains its Unicode encoding", () => {
  for (const hex of ["6869c285780a", "efbbbf6869c2850a"]) {
    const result = classify(Buffer.from(hex, "hex"), true);
    assert.equal(result.mime, "text/plain");
    assert.equal(result.encoding, "utf-8");
    assert.match(result.description, /, with LF, NEL line terminators$/u);
  }
});
