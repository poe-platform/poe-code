import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./classify.js";

// Recorded file/libmagic 5.45 MIME types: default, -e encoding, -e text, -e soft.
for (const [name, text, types] of [
  ["HTML", "<!DOCTYPE html><html><head><title>Audit</title></head><body>Hello</body></html>\n",
    ["text/html", "text/plain", "application/octet-stream", "text/plain"]],
  ["XML", '<?xml version="1.0"?><root><item>hello</item></root>\n',
    ["text/xml", "text/plain", "application/octet-stream", "text/plain"]],
  ["ASCII", "hello world\n",
    ["text/plain", "text/plain", "application/octet-stream", "text/plain"]],
  ["JSON", '{"name":"audit","items":[1,2,3]}\n',
    ["application/json", "application/json", "application/json", "application/json"]],
] as const) {
  for (const [index, excluded] of ["", "encoding", "text", "soft"].entries()) {
    test(`${name} MIME with ${excluded || "no"} exclusion`, () => {
      const actual = classify(Buffer.from(text), true, { exclude: new Set(excluded ? [excluded] : []) });
      assert.equal(actual.mime, types[index]);
      assert.equal(actual.encoding, excluded === "encoding" ? "binary" : "us-ascii");
    });
  }
}
