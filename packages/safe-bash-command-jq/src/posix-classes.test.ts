import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./test-helpers.js";

for (const [name, character] of [
  ["alpha", "é"], ["alpha", "Ω"], ["alpha", "中"],
  ["lower", "é"], ["upper", "Ω"], ["digit", "１"], ["alnum", "１"],
  ["space", "\u2003"], ["blank", "\u2003"], ["punct", "。"],
  ["cntrl", "\u0085"], ["graph", "😀"], ["print", "\u00a0"], ["xdigit", "F"],
] as const) for (const locale of ["C", "C.UTF-8"]) for (const chunkSize of [1, 65536]) {
  test(`jq Unicode ${name}: ${JSON.stringify(character)}, ${locale}, chunks ${chunkSize}`, async () => {
    const input = new TextEncoder().encode(JSON.stringify(character));
    const pattern = JSON.stringify(`^[[:${name}:]]$`);
    const negative = JSON.stringify(`^[^[:${name}:]]$`);
    let reserved = 0;
    const result = await run(["-c", `{
      test: test(${pattern}), negative: test(${negative}),
      match: [match(${pattern}) | {offset, length, string}], scan: [scan(${pattern})],
      negativeMatch: [match(${negative})], negativeScan: [scan(${negative})]
    }`], (async function* () {
      for (let offset = 0; offset < input.length; offset += chunkSize) yield input.subarray(offset, offset + chunkSize);
    })(), {}, {
      env: { LC_ALL: locale },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    });
    try {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), {
        test: true, negative: false, match: [{ offset: 0, length: 1, string: character }],
        scan: [character], negativeMatch: [], negativeScan: [],
      });
      assert.equal(reserved, 0);
    } finally { await result.context.fs.destroy(); }
  });
}

test("jq preserves Unicode shorthands and explicit ASCII ranges", async () => {
  const result = await run(["-nc", '[("é" | test("\\\\w"), test("[a-z]")), ("１" | test("\\\\d"), test("[0-9]")), ("\u2003" | test("\\\\s"))]']);
  try {
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "[true,false,true,false,true]\n");
  } finally { await result.context.fs.destroy(); }
});
