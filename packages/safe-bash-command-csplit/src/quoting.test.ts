import assert from "node:assert/strict";
import { test } from "node:test";
import { quoteBytes } from "./quoting.js";

test("the quoting export preserves raw byte strings in C and UTF-8 locales", () => {
  assert.equal(quoteBytes("", false), "''");
  assert.equal(quoteBytes("a'b\\c\n\0\xff", false), "'a\\'b\\\\c\\n\\000\\377'");
  assert.equal(quoteBytes("caf\xc3\xa9", false), "'caf\\303\\251'");
  assert.equal(quoteBytes("caf\xc3\xa9", true), "\xe2\x80\x98caf\xc3\xa9\xe2\x80\x99");
  assert.equal(quoteBytes("\xe2\x80\x99\xff\xc3", true), "\xe2\x80\x98\\\xe2\x80\x99\\377\\303\xe2\x80\x99");
});
