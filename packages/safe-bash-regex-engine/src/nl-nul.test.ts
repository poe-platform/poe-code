import assert from "node:assert/strict";
import { test } from "node:test";
import { Pattern } from "./text/regex.js";

const budget = { step() {}, async checkpoint() {}, maxBufferBytes: 65536 };

for (const unicode of [false, true]) {
  for (const [source, input, expected] of [
    ["^.$", "\0", undefined],
    ["a.b", "a\0b", undefined],
    ["^.*$", "a\0b", undefined],
    ["^.*am\\(b\\|c\\)$", "a\0amb", undefined],
    ["^[^a]$", "\0", "\0"],
    ["a", "\0a\0", "a"],
    ["^.$", "x", "x"],
    ["^.*$", "axb", "axb"],
    ["^.*am\\(b\\|c\\)$", "axamb", "axamb"],
    ["^a**$", "aaa", "aaa"],
  ] as const) test(`nl NUL matching ${source} on ${JSON.stringify(input)} (unicode=${unicode})`, async () => {
    const pattern = new Pattern(source, false, false, "nl", "", {}, unicode);
    assert.equal((await pattern.find(input, budget))?.groups[0], expected);
  });

  for (const dialect of ["sed", "awk", "jq"] as const) {
    test(`${dialect} dot still matches NUL (unicode=${unicode})`, async () => {
      const pattern = new Pattern("^.$", false, false, dialect, "", {}, unicode);
      assert.equal((await pattern.find("\0", budget))?.groups[0], "\0");
    });
  }
}
