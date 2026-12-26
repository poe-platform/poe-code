import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// MIME and charset recorded with file/libmagic 5.45, LC_ALL=C, TZ=UTC.
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>\n';
for (const [name, text, expected] of [
  ["SVG root", svg, ["image/svg+xml", "image/svg+xml", "image/svg+xml", "text/plain"]],
  ["XML SVG", '<?xml version="1.0"?>\n' + svg, ["image/svg+xml", "image/svg+xml", "image/svg+xml", "text/plain"]],
  ["ASCII", "hello\n", ["text/plain", "application/octet-stream", "application/octet-stream", "text/plain"]],
  ["JSON", '{"a":1}\n', ["application/json", "application/json", "application/json", "application/json"]],
] as const) {
  for (const [index, excluded] of [[], ["text"], ["ascii"], ["soft"]].entries()) {
    test(`${name} with exclusions ${excluded.join(", ") || "none"}`, () => {
      const actual = classify(Buffer.from(text), true, { exclude: new Set(excluded) });
      assert.equal(actual.mime, expected[index]);
      assert.equal(actual.encoding, "us-ascii");
    });
  }
}

test("SVG retains encoding, signature boundaries and inspection controls when text is excluded", () => {
  for (const name of ["text", "ascii"]) {
    const exclude = new Set([name]);
    const bytes = Buffer.from("<svg>雪</svg>\n");
    assert.equal(classify(bytes, true, { exclude }).encoding, "utf-8");
    assert.equal(classify(bytes, true, { exclude }).mime, "image/svg+xml");
    assert.equal(classify(bytes, true, { exclude: new Set([name, "encoding"]) }).encoding, "binary");
    for (const text of ["<svgish/>", "<svg", "text <svg/>", "<!-- <svg/> -->", "<svg/>\0", '<?xml version="1.0"?><root/>']) {
      assert.equal(classify(Buffer.from(text), true, { exclude }).mime, "application/octet-stream");
    }
    for (const parameters of [{ bytes: 4 }, { regex: 4 }, { encoding: 4 }]) {
      assert.equal(classify(bytes, true, { exclude, parameters }).mime, "application/octet-stream");
    }
    assert.equal(classify(bytes, true, { exclude: new Set([name, "soft"]) }).mime, "application/octet-stream");
  }
});
