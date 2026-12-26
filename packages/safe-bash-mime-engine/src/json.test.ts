import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

test("sniffing recognizes a complete JSON document beyond 512 bytes", () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ message: "x".repeat(600) }));
  assert.equal(bytes.length, 614);
  assert.equal(classify(bytes, true).mime, "application/json");
  assert.equal(sniffMimeType("attachment", bytes), "application/json");
  assert.equal(sniffMimeType("attachment", bytes.subarray(0, 512)), "text/plain");
  assert.equal(sniffMimeType("attachment", new TextEncoder().encode('{"value":1}')), "application/json");
});

test("complete JSON includes scalar values and preserves encoding", () => {
  for (const text of ['"hello"', '"雪"', "0\n", "-12.5e+2", "true", "false", "null", " \ttrue\r\n"]) {
    const bytes = new TextEncoder().encode(text);
    assert.deepEqual(classify(bytes, true), {
      description: "JSON text data",
      mime: "application/json",
      encoding: text.includes("雪") ? "utf-8" : "us-ascii",
    }, text);
    assert.equal(classify(bytes, false).mime, "text/plain", text);
  }
  assert.equal(sniffMimeType("attachment", new TextEncoder().encode("true")), "application/json");
});

test("invalid JSON and data after a JSON prefix remain plain text", () => {
  for (const text of ["plain", "truth", "undefined", "01", "NaN", "true false", '"unfinished', '{"value":}', '{"value":1}' + " ".repeat(600) + "trailing"]) {
    const bytes = new TextEncoder().encode(text);
    assert.equal(classify(bytes, true).mime, "text/plain", text);
    assert.equal(sniffMimeType("attachment", bytes), "text/plain", text);
  }
});
