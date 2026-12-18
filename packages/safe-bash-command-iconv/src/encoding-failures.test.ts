import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.js";

// Recorded GNU iconv (glibc 2.39) results, including malformed shift sequences.
const fixtures = [
  ["GB18030", "4181", 1, "41", "iconv: incomplete character or shift sequence at end of buffer\n"],
  ["GB18030", "418130", 1, "41", "iconv: incomplete character or shift sequence at end of buffer\n"],
  ["GB18030", "41813081", 1, "41", "iconv: incomplete character or shift sequence at end of buffer\n"],
  ["GB18030", "4181302041", 1, "41", "iconv: illegal input sequence at position 1\n"],
  ["GB18030", "41ff42", 1, "41", "iconv: illegal input sequence at position 1\n"],
  ["GB18030", "4180358130", 1, "41", "iconv: illegal input sequence at position 1\n"],
  ["GB18030", "4181308130", 0, "41c280", ""],
  ["GB18030", "4180", 1, "41", "iconv: illegal input sequence at position 1\n"],
  ["GBK", "4181", 1, "41", "iconv: incomplete character or shift sequence at end of buffer\n"],
  ["GBK", "41812042", 1, "41", "iconv: illegal input sequence at position 1\n"],
  ["GBK", "41ff42", 1, "41", "iconv: illegal input sequence at position 1\n"],
  ["BIG5", "4181", 1, "41", "iconv: illegal input sequence at position 1\n"],
  ["BIG5", "4180", 0, "41c280", ""],
  ["BIG5", "41a440ff", 1, "41e4b880", "iconv: illegal input sequence at position 3\n"],
  ["EUC-KR", "4181", 0, "41c281", ""],
  ["EUC-KR", "41a1", 1, "41", "iconv: incomplete character or shift sequence at end of buffer\n"],
  ["EUC-KR", "41b0a1ff", 1, "41eab080", "iconv: incomplete character or shift sequence at end of buffer\n"],
  ["CP1251", "419842", 1, "41", "iconv: illegal input sequence at position 1\n"],
  ["ISO-8859-3", "41a542", 1, "41", "iconv: illegal input sequence at position 1\n"],
  ["UTF-7", "412b", 1, "41", "iconv: incomplete character or shift sequence at end of buffer\n"],
  ["UTF-7", "412b41412d", 1, "41", "iconv: illegal input sequence at position 4\n"],
  ["UTF-7", "412b3241412d", 1, "41", "iconv: illegal input sequence at position 5\n"],
  ["UTF-7", "412b41414521", 0, "410121", ""],
  ["UTF-7", "412b414145", 0, "4101", ""],
  ["UTF-7", "412b4141422d", 1, "4100", "iconv: illegal input sequence at position 5\n"],
  ["UTF-7", "412b41412d42", 1, "41", "iconv: illegal input sequence at position 4\n"],
  ["UTF-7", "412b41412d2b4143452d", 1, "41", "iconv: illegal input sequence at position 4\n"],
  ["ISO-2022-JP", "411b", 1, "41", "iconv: incomplete character or shift sequence at end of buffer\n"],
  ["ISO-2022-JP", "411b24", 1, "41", "iconv: incomplete character or shift sequence at end of buffer\n"],
  ["ISO-2022-JP", "411b244224", 1, "41", "iconv: incomplete character or shift sequence at end of buffer\n"],
  ["ISO-2022-JP", "411b244241ff", 1, "41", "iconv: illegal input sequence at position 4\n"],
  ["ISO-2022-JP", "411b2849", 0, "411b2849", ""],
  ["ISO-2022-JP", "411b24420a", 0, "410a", ""],
] as const;
for (const [from, hex, exitCode, stdoutHex, diagnostic] of fixtures) {
  test(`${from} preserves reference status and prefix for ${hex}`, async () => {
    const input = Buffer.from(hex, "hex");
    const expected = { exitCode, stdoutHex, stderrHex: Buffer.from(diagnostic).toString("hex") };
    assert.deepEqual(await run(["-f", from, "-t", "UTF-8"], input), expected);
    assert.deepEqual(await run(["-f", from, "-t", "UTF-8"], undefined, {}, {
      stdin: { async *[Symbol.asyncIterator]() { for (const byte of input) yield Uint8Array.of(byte); } },
    }), expected);
  });
}
