import assert from "node:assert/strict";
import test from "node:test";
import { Pattern } from "./text/regex.js";

for (const source of ["(?=a)a", "(?!a)b", "(?<=a)b", "(?<!a)b", "(a)\\1", "(?P<a>a)(?P=a)", "(?P<a>a)\\k<a>", "(?>a)", "(?(1)a|b)", "(?#comment)a", "a++", "a*+", "a?+", "a{1,2}+", "\\G", "\\K", "\\Z"]) {
  test(`Rust regex rejects fancy-regex syntax: ${source}`, () => {
    assert.throws(() => new Pattern(source, true, false, "rust-regex"), /unsupported/u);
  });
}

test("Rust regex retains captures, flags, and character class intersections", async () => {
  const pattern = new Pattern("(?sx)(?P<name> [a-z&&[^b]]+ ) . z", true, false, "rust-regex");
  const match = await pattern.find("aa\nz", { step() {}, async checkpoint() {}, maxBufferBytes: 65536 });
  assert.equal(match?.groups[0], "aa\nz");
});
