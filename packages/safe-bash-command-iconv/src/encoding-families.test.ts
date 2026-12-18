import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.js";

// Recorded GNU iconv (glibc 2.39) output. No native tools run in tests.
const fixtures = [
  ["GB18030", "d6d0cec49439fc36a2e3", "中文😀€"],
  ["GBK", "d6d0cec480", "中文€"],
  ["BIG5", "a4a4a4e5", "中文"],
  ["EUC-KR", "c7d1b1b9beee", "한국어"],
  ["KOI8-R", "f0d2c9d7c5d4", "Привет"],
  ["CP1251", "cff0e8e2e5f2", "Привет"],
  ["UTF-7", "412b5a65566e4c49716532443365414141722d5a", "A日本語😀+Z"],
  ["ISO-2022-JP", "411b2442467c4b5c386c1b284a5c7e5a1b2842", "A日本語¥‾Z"],
  ["ISO-8859-3", "a1", "Ħ"],
  ["ISO-8859-4", "c0", "Ā"],
  ["ISO-8859-5", "cf", "Я"],
  ["ISO-8859-6", "d9", "ع"],
  ["ISO-8859-7", "d9", "Ω"],
  ["ISO-8859-8", "e0", "א"],
  ["ISO-8859-9", "d0", "Ğ"],
  ["ISO-8859-10", "af", "Ŋ"],
  ["ISO-8859-11", "a1", "ก"],
  ["ISO-8859-13", "aa", "Ŗ"],
  ["ISO-8859-14", "d0", "Ŵ"],
  ["ISO-8859-16", "aa", "Ș"],
  ["ISO-8859-1", "e9", "é"],
  ["BIG5", "a451a4ca80", "十卅"],
  ["EUC-KR", "809fb0a1", "가"],
  ["GB18030", "813081308336c738aaa18431a43990308130e3329a35", "퟿￿𐀀􏿿"],
  ["UTF-7", "2b4148344158414168414349414977416b414355414a67417141447341504141394144344151414262414630415867426641474141657742384148304141412d", "~\\!\"#$%&*;<=>@[]^_`{|}\u0000"],
  ["UTF-7", "2b414f6b2d2d2b2d410a", "é-+A\n"],
  ["ISO-2022-JP", "1b284a5c7e1b28425c7e0a1b2442467c4b5c386c1b28420a1b2442467c4b5c386c1b2842", "¥‾\\~\n日本語\n日本語"],
] as const;

for (const [encoding, hex, text] of fixtures) {
  test(`${encoding} converts exact reference bytes in both directions and across chunks`, async () => {
    for (const [from, to, input, output] of [
      [encoding, "UTF-8", Buffer.from(hex, "hex"), Buffer.from(text).toString("hex")],
      ["UTF-8", encoding, Buffer.from(text), hex],
    ] as const) {
      const expected = { exitCode: 0, stdoutHex: output, stderrHex: "" };
      assert.deepEqual(await run(["-f", from, "-t", to], input), expected);
      for (let split = 1; split < input.length; split++) {
        assert.deepEqual(await run(["-f", from, "-t", to], undefined, {}, {
          stdin: { async *[Symbol.asyncIterator]() {
            yield input.subarray(0, split); yield input.subarray(split);
          } },
        }), expected, `split ${split}`);
      }
    }
  });
}

test("lists all supported encoding families", async () => {
  const result = await run(["--list"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderrHex, "");
  const names = Buffer.from(result.stdoutHex, "hex").toString().split("\n");
  for (const [name] of fixtures) assert.ok(names.includes(`${name}//`), name);
});
