import assert from "node:assert/strict";
import test from "node:test";
import { fileQuote } from "./args.js";

test("filename diagnostics preserve GNU quoting for apostrophes and shell metacharacters", () => {
  assert.equal(fileQuote("'?"), "''\\''?'");
  assert.equal(fileQuote("#'"), "\"#'\"");
});

test("filename diagnostics preserve a leading UTF-8 BOM", () => {
  assert.equal(fileQuote("\xef\xbb\xbf", true), "\ufeff");
  assert.equal(fileQuote("\xef\xbb\xbffile", true), "\ufefffile");
});
