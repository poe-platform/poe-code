import assert from "node:assert/strict";
import { test } from "node:test";
import { binary, classify } from "./classify.js";

// MIME values recorded with file 5.45, LC_ALL=C, TZ=UTC; descriptions are semantic.
for (const [name, hex, encoding, description] of [
  ["UTF-32LE", "fffe000068000000650000006c0000006c0000006f0000000a000000", "utf-32le", "Unicode text, UTF-32, little-endian"],
  ["UTF-32BE with supplementary Unicode", "0000feff000000630000006100000066000000e9000000200001f6000000000a", "utf-32be", "Unicode text, UTF-32, big-endian"],
  ["EBCDIC", "888593939640a69699938415", "ebcdic", "EBCDIC text"],
  ["international EBCDIC", "8381865115", "ebcdic", "International EBCDIC text"],
  ["UTF-16LE neighbor", "fffe680069000a00", "utf-16le", "Unicode text, UTF-16, little-endian"],
  ["UTF-8 neighbor", "636166c3a90a", "utf-8", "Unicode text, UTF-8"],
] as const) {
  test(`text encoding: ${name}`, () => {
    assert.deepEqual(classify(Buffer.from(hex, "hex"), true), { description, mime: "text/plain", encoding });
  });
}

for (const [text, mime, description] of [
  ["#include <stdio.h>\nint main(void) { return 0; }\n", "text/x-c", "C source"],
  ["int main(void) { return 0; }\n", "text/x-c", "C source"],
  ["struct example { int value; };\n", "text/x-c", "C source"],
  ["#include <iostream>\nusing namespace std;\nint main() {}\n", "text/x-c++", "C++ source"],
  ["namespace example { int value; }\n", "text/x-c++", "C++ source"],
  ["public class Hello { public static void main(String[] args) {} }\n", "text/x-java", "Java source"],
  ["#import <Foundation/Foundation.h>\n", "text/x-objective-c", "Objective-C source"],
  ['#!/usr/bin/perl\nprint "hello\\n";\n', "text/x-perl", "Perl script"],
  ['#!/usr/bin/env ruby\nputs "hello"\n', "text/x-ruby", "Ruby script"],
  ['#!/usr/bin/env node\nconsole.log("hello");\n', "application/javascript", "Node.js script"],
  ['<?php echo "hello";\n', "text/x-php", "PHP script"],
  ['<?php\necho "hello";\n', "text/x-php", "PHP script"],
  ['#!/usr/bin/php\n<?php echo "hello";\n', "text/x-php", "PHP script"],
  ['#!/usr/bin/lua\nprint("hello")\n', "text/x-lua", "Lua script"],
  ["#!/usr/bin/awk -f\n{print $1}\n", "text/x-awk", "awk script"],
  ["#!/usr/bin/tclsh\nputs hello\n", "text/x-tcl", "Tcl/Tk script"],
  ["#!/bin/sh\necho hello\n", "text/x-shellscript", "shell script"],
  ['#!/usr/bin/env python3\nprint("hello")\n', "text/x-script.python", "Python script"],
] as const) {
  test(`source recognition: ${description} (${text.split("\n")[0]})`, () => {
    assert.deepEqual(classify(Buffer.from(text), true), { description: `${description}, ASCII text`, mime, encoding: "us-ascii" });
    assert.deepEqual(classify(Buffer.from(text + "\0"), true), binary);
  });
}

test("source signatures require token boundaries and complete shebangs", () => {
  for (const text of ["#!/usr/bin/perlish\n", "#!/usr/bin/nodejs-custom\n", "#!/usr/bin/ruby", "#includeish <stdio.h>\n", "<?phpish hello\n", "ordinary text mentions #include <stdio.h>\n", "main(\n", "namespace example\n"]) {
    assert.equal(classify(Buffer.from(text), false).mime, "text/plain", text);
  }
});

test("UTF-32 validates scalar values, control bytes, byte offsets and capped code units", () => {
  for (const littleEndian of [true, false]) {
    const storage = Buffer.alloc(20, 255);
    const bytes = storage.subarray(3, 15);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint32(0, 0xfeff, littleEndian);
    view.setUint32(4, 0x61, littleEndian);
    view.setUint32(8, 0x1f600, littleEndian);
    const encoding = littleEndian ? "utf-32le" : "utf-32be";
    assert.equal(classify(bytes, true).encoding, encoding);
    for (const cut of [1, 2, 3]) {
      assert.equal(classify(bytes.subarray(0, -cut), false).encoding, encoding);
      assert.deepEqual(classify(bytes.subarray(0, -cut), true), binary);
    }
    for (const invalid of [0, 1, 0x7f, 0xd800, 0xdfff, 0x110000, 0xffffffff]) {
      view.setUint32(8, invalid, littleEndian);
      assert.deepEqual(classify(bytes, true), binary, invalid.toString(16));
    }
  }
});

test("EBCDIC fallback preserves binary controls and existing Latin-1 and Unicode", () => {
  for (const hex of ["88859393961500", "88859393961501", "e980", "e99f", "efbbbf888593939615"]) {
    assert.deepEqual(classify(Buffer.from(hex, "hex"), true), binary, hex);
  }
  assert.equal(classify(Buffer.from("636166e90a", "hex"), true).encoding, "iso-8859-1");
  assert.equal(classify(Buffer.from("hello\n"), true).encoding, "us-ascii");
});


test("decoded UTF-32 and EBCDIC retain source and structured text recognition", () => {
  assert.deepEqual(classify(Buffer.from("0000feff0000007b0000007d", "hex"), true), {
    description: "JSON text data", mime: "application/json", encoding: "utf-32be",
  });
  // IBM-037: #!/bin/sh followed by EBCDIC NEL, then echo hello and NEL.
  assert.deepEqual(classify(Buffer.from("7b5a6182899561a288158583889640888593939615", "hex"), true), {
    description: "shell script, EBCDIC text", mime: "text/x-shellscript", encoding: "ebcdic",
  });
});
