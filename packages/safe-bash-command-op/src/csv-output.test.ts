import assert from "node:assert/strict";
import { test } from "node:test";
import { createOpTextCodec, renderOpOutput } from "./index.js";

test("selected fields retain CSV bytes across encodings and secret visibility", () => {
  const cases = [
    ["", ""],
    ["plain", "plain"],
    [",plain", '",plain"'],
    ["plain,", '"plain,"'],
    ['"plain', '"""plain"'],
    ['plain"', '"plain"""'],
    ["\rplain", '"\rplain"'],
    ["plain\r", '"plain\r"'],
    ["\nplain", '"\nplain"'],
    ["plain\n", '"plain\n"'],
    ['a,"b"\r\nc', '"a,""b""\r\nc"'],
    ["a\0b", "a\0b"],
    ["日本語中文", "日本語中文"],
    ["café Ω 😀 日本語中文", "café Ω 😀 日本語中文"],
    ["\ud800", "\ud800"],
    ["\udc00", "\udc00"],
    ['\ud800,"\udc00', '"\ud800,""\udc00"'],
  ] as const;
  for (const encoding of [undefined, "shift_jis", "gbk"]) {
    const codec = createOpTextCodec(encoding);
    for (const reveal of [false, true]) {
      for (const [value, csv] of cases) {
        const result = { fields: [
          { id: "username", type: "STRING", value },
          { id: "password", type: "CONCEALED", value },
        ] };
        const render = () => renderOpOutput(result, {
          resource: "item", action: "get", args: ["target"],
          flags: { fields: "username,password", ...(encoding === undefined ? {} : { encoding }), reveal },
        });
        const secret = reveal ? csv : "(use 'op item get --reveal' to reveal)";
        let expected: Uint8Array;
        try {
          expected = codec.encode(`${csv},${secret}\n`);
        } catch (error) {
          assert.ok(error instanceof Error);
          assert.throws(render, { name: error.name, message: error.message });
          continue;
        }
        assert.deepEqual(render(), expected, JSON.stringify({ value, encoding, reveal }));
        assert.equal(result.fields[1]!.value, value);
      }
    }
  }
});

test("selected-field CSV rendering does not allocate an array of characters", (context) => {
  const from = context.mock.method(Array, "from");
  const value = "x".repeat(4096);
  const output = renderOpOutput({ fields: [{ id: "username", value }] }, {
    resource: "item", action: "get", args: ["target"], flags: { fields: "username" },
  });
  const stringArrays = from.mock.calls.filter(call => typeof call.arguments[0] === "string").length;
  from.mock.restore();
  assert.deepEqual(output, new TextEncoder().encode(`${value}\n`));
  assert.equal(stringArrays, 0);
});
