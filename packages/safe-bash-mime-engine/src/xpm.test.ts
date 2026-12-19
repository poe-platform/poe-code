import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// 16 x 12 XPM fixture; expected output recorded with file 5.45.
const bytes = Buffer.from(`/* XPM */
static char *o42[] = {
/* columns rows colors chars-per-pixel */
"16 12 4 1 ",
"  c #D71E19",
". c #06DC2D",
"X c #F7DC19",
"o c #1E32BE",
/* pixels */
"        ........",
"        ........",
"        ........",
"        ........",
"        ........",
"        ........",
"ooooooooXXXXXXXX",
"ooooooooXXXXXXXX",
"ooooooooXXXXXXXX",
"ooooooooXXXXXXXX",
"ooooooooXXXXXXXX",
"ooooooooXXXXXXXX"
};
`);

test("XPM content reports the reference description, MIME and charset", () => {
  assert.deepEqual(classify(bytes, true), {
    description: "X pixmap image text, 16 x 12 x 4, 1 chars/pixel",
    mime: "image/x-xpixmap", encoding: "us-ascii",
  });
  assert.equal(sniffMimeType("/sample", bytes), "image/x-xpixmap");
  assert.equal(classify(bytes.subarray(0, 28), false).description, "X pixmap image text");
});

test("XPM requires its comment and array marker within the reference search windows", () => {
  for (const [text, expected] of [
    ["/* XPM */" + " ".repeat(1249) + "[]\n", true],
    ["/* XPM */" + " ".repeat(1250) + "[]\n", false],
    ["/* " + " ".repeat(203) + "/* XPM */ []\n", true],
    ["/* " + " ".repeat(204) + "/* XPM */ []\n", false],
    ["/* XPM */\nstatic char *sample[1];\n", false],
    ["/* XPM */\n", false], ["ordinary text\n", false],
  ] as const) {
    assert.equal(sniffMimeType("/sample.xpm", Buffer.from(text)) === "image/x-xpixmap", expected, text);
  }
  assert.notEqual(classify(bytes, true, { parameters: { encoding: 27 } }).mime, "image/x-xpixmap");
  assert.notEqual(classify(bytes, true, { parameters: { regex: 27 } }).mime, "image/x-xpixmap");
  assert.notEqual(classify(bytes, true, { exclude: new Set(["soft"]) }).mime, "image/x-xpixmap");
  assert.notEqual(classify(bytes, true, { parameters: { bytes: 27 } }).mime, "image/x-xpixmap");
  assert.equal(classify(bytes, true, { parameters: { bytes: 28 } }).mime, "image/x-xpixmap");
});
