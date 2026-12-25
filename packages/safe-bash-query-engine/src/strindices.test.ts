import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";

// Recorded jq 1.8.2 output; no reference process runs in tests.
for (const [filter, expected] of [
  [
    "\"ababa\" | _strindices(\"ba\")",
    "[1,3]\n"
  ],
  [
    "\"ééa\" | _strindices(\"é\")",
    "[0,1]\n"
  ],
  [
    "\"😀😀😀\" | _strindices(\"😀😀\")",
    "[0,1]\n"
  ],
  [
    "\"éééé\" | _strindices(\"é\")",
    "[0,3]\n"
  ],
  [
    "\"a\\u0000a\" | _strindices(\"\\u0000\")",
    "[1]\n"
  ],
  [
    "\"abc\" | [_strindices(\"\"), _strindices(\"x\"), _strindices(\"abcd\")]",
    "[[],[],[]]\n"
  ],
  [
    "\"\" | _strindices(\"\")",
    "[]\n"
  ],
  [
    "123 | try _strindices(\"a\") catch .",
    "\"number (123) cannot be searched, as it is not a string\"\n"
  ],
  [
    "\"abc\" | try _strindices(123) catch .",
    "\"number (123) is not a string\"\n"
  ],
  [
    "[null, true, [], {}] | map(try _strindices(\"a\") catch .)",
    "[\"null (null) cannot be searched, as it is not a string\",\"boolean (true) cannot be searched, as it is not a string\",\"array ([]) cannot be searched, as it is not a string\",\"object ({}) cannot be searched, as it is not a string\"]\n"
  ],
  [
    "\"abc\" | [_strindices((\"a\", \"bc\"))]",
    "[[0],[1]]\n"
  ],
  [
    "\"abc\" | [null,true,[],{}][] as $needle | try _strindices($needle) catch .",
    "\"null (null) is not a string\"\n\"boolean (true) is not a string\"\n\"array ([]) is not a string\"\n\"object ({}) is not a string\"\n"
  ],
  [
    "\"ababa\" | _strindices(.[1:3])",
    "[1,3]\n"
  ],
  [
    "123 | [_strindices(empty)]",
    "[]\n"
  ],
  [
    "123 | try _strindices(error(\"argument error\")) catch .",
    "\"argument error\"\n"
  ],
  [
    "\"abc\" | [indices(\"b\"), _strindices(\"b\")]",
    "[[1],[1]]\n"
  ],
  [
    "builtins | map(select(startswith(\"_strindices\")))",
    "[]\n"
  ]
] as const) {
  test(`_strindices: ${filter}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      let output = "";
      for await (const value of session.run(null)) {
        output += await session.ownedWork.stringifyJson(value, { pretty: false, maxBytes: 1000, limitName: "maxValueBytes" }) + "\n";
      }
      assert.equal(output, expected);
    } finally { await session.close(); }
  });
}
