import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createExpandCommand } from "./index.js";

async function expand(input: Uint8Array, env: Record<string, string> = { LC_ALL: "C.UTF-8" }, args: string[] = [], split = input.length) {
  const values = createCommandArguments(args);
  const output: number[] = [];
  let stderr = "";
  const result = await createExpandCommand().execute({
    command: "expand", args: values.args, argumentValues: values, cwd: "/", env,
    fs: createMemoryFuseFileSystem(),
    stdin: { async *[Symbol.asyncIterator]() {
      yield input.subarray(0, split);
      yield input.subarray(split);
    } },
    stdout: { async write(bytes) { output.push(...bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  return Uint8Array.from(output);
}

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
// Recorded GNU coreutils 9.11 expand.c / tests/expand/mb.sh semantics.
// These expectations intentionally differ from coreutils 9.5 byte counting.
for (const [text, spaces] of [
  ["é", 7], ["e\u0301", 7], ["\u3000", 6], ["\0", 8],
  ["abc", 5], ["\ufeff", 8], ["😀", 6], ["\u0001", 7],
  ["\u0301", 8], ["\r", 7], ["é\b", 8], ["\u3000\b", 7],
  ["\b\b", 8], ["é\n", 8],
] as const) {
  test(`expand uses display columns for ${JSON.stringify(text)} across every byte split`, async () => {
    const input = encode(text + "\tX");
    const expected = encode(text + " ".repeat(spaces) + "X");
    for (let split = 0; split <= input.length; split++) {
      assert.deepEqual(await expand(input, undefined, [], split), expected, `split ${split}`);
    }
  });
}

for (const bytes of [
  [0xff], [0xc0, 0xaf], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80],
  [0xe2, 0x82], [0xc3], [0xe2, 0xc3, 0xa9],
]) {
  test(`expand preserves malformed bytes ${bytes} and counts each invalid byte`, async () => {
    const width = bytes[0] === 0xe2 && bytes[1] === 0xc3 ? 2 : bytes.length;
    const input = Uint8Array.of(...bytes, 9, 88);
    const expected = Uint8Array.of(...bytes, ...Array<number>(8 - width).fill(32), 88);
    for (let split = 0; split <= input.length; split++) {
      assert.deepEqual(await expand(input, undefined, [], split), expected);
      assert.deepEqual(await expand(Uint8Array.from(bytes), undefined, [], Math.min(split, bytes.length)), Uint8Array.from(bytes));
    }
  });
}

test("expand selects the first nonempty LC_ALL, LC_CTYPE or LANG, defaulting to UTF-8", async () => {
  for (const [env, spaces] of [
    [{}, 7], [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8" }, 6],
    [{ LC_ALL: "POSIX", LANG: "C.UTF-8" }, 6],
    [{ LC_ALL: "", LC_CTYPE: "C", LANG: "C.UTF-8" }, 6],
    [{ LC_CTYPE: "en_US.utf8", LANG: "C" }, 7],
    [{ LC_ALL: "", LC_CTYPE: "", LANG: "C.UTF-8" }, 7],
  ] as const) {
    assert.deepEqual(await expand(encode("é\tX"), env), encode("é" + " ".repeat(spaces) + "X"));
    assert.deepEqual(await expand(Uint8Array.of(0, 9, 88), env), encode("\0        X"));
  }
});

test("expand uses display columns with explicit and repeating stops", async () => {
  for (const [tabs, expected] of [
    ["3,5", "é  界 X Y"], ["3,5,/4", "é  界   X   Y"],
    ["3,5,+4", "é  界    X   Y"], ["4", "é   界  X   Y"],
  ]) assert.deepEqual(await expand(encode("é\t界\tX\tY"), undefined, ["-t", tabs!]), encode(expected!));
});

test("expand preserves non-tab bytes while keeping initial-only classification unchanged", async () => {
  const input = encode(" \té\tX\n\tY");
  assert.deepEqual(await expand(input, undefined, ["-i"], 3), encode("        é\tX\n        Y"));
});
