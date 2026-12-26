import assert from "node:assert/strict";
import test from "node:test";
import { Pattern } from "./text/regex.js";

// Recorded Rust regex 1.12.3 results, followed by CRLF boundary and flag-scope cases.
for (const [source, text, expected] of [
  ["(?mR)^a$", "a\r\n", [0, 1]],
  ["(?mR)^a$", "a\r", [0, 1]],
  ["(?R).", "\r", undefined],
  ["(?sR).", "\r", [0, 1]],
  ["(?m)^a$", "a\n", [0, 1]],
  ["(?m)^a$", "a\r\n", undefined],
  ["(?mR)^a$", "x\ra\r", [2, 3]],
  ["(?mR)^a$", "x\r\na\r\n", [3, 4]],
  ["(?mR)^a$", "x\na\n", [2, 3]],
  ["(?mR)^$", "\r\n", [0, 0]],
  ["(?mR)^$", "x\r\nx", undefined],
  ["(?mR)\\r$", "\r\n", undefined],
  ["(?mR)^\\n", "\r\n", undefined],
  ["(?m)\\r$", "\r\n", [0, 1]],
  ["(?R)^a$", "a\r\n", undefined],
  ["(?R)^a$", "a", [0, 1]],
  ["(?mR)\\Aa\\z", "a\r", undefined],
  ["(?mR)\\Aa\\z", "\ra", undefined],
  ["(?R).", "\n", undefined],
  ["(?sR).", "\n", [0, 1]],
  ["(?sR)(?-s).", "\r", undefined],
  ["(?R)(?-R).", "\r", [0, 1]],
  ["(?R:.).", "a\r", [0, 2]],
  ["(?:(?R).).", "a\r", [0, 2]],
  ["(?R)(?-R:.).", "\r\r", undefined],
  ["(?R)(?-R:.).", "\ra", [0, 2]],
  ["(?R)(?s:.).", "\ra", [0, 2]],
  ["(?R)(?s:.).", "a\r", undefined],
  ["(?mR:^a$)", "a\r", [0, 1]],
  ["(?m)(?R:^a)$(?:\\r)", "a\r", undefined],
  ["(?mR)(?-R:^a)$", "a\r", [0, 1]],
  ["(?mR)^猫$", "😀\r\n猫\r", [4, 5]],
] as const) test(`Rust regex CRLF ${source} on ${JSON.stringify(text)}`, async () => {
  const pattern = new Pattern(source, true, false, "rust-regex");
  const match = await pattern.find(text, { step() {}, checkpoint() {}, maxBufferBytes: 65536 });
  assert.deepEqual(match && [match.start, match.end], expected);
  if (expected) assert.equal(match?.groups[0], text.slice(...expected));
});

for (const [source, positions] of [
  ["(?mR)^", [0, 2, 2]],
  ["(?mR)$", [0, 2, 2]],
] as const) test(`Rust regex ${source} never anchors inside CRLF when resuming`, async () => {
  const pattern = new Pattern(source, true, false, "rust-regex");
  for (const [from, expected] of positions.entries()) {
    const match = await pattern.find("\r\n", { step() {}, checkpoint() {}, maxBufferBytes: 65536 }, from);
    assert.deepEqual(match && [match.start, match.end], [expected, expected]);
  }
});

test("yq still rejects the Rust CRLF flag", () => {
  assert.throws(() => new Pattern("(?R).", true, false, "yq"), /Unknown group flag/u);
});
