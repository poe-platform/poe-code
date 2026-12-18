import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createBaseCommand } from "./base.js";

// Recorded from coreutils v9.11 basenc.c: do_decode fills 5600 input bytes;
// base64url_decode_ctx_wrapper rejects + or / before decoding that block.
const fixtures: readonly [string, string, string, number][] = [
  ["Zg==+", "-d", "", 1], ["Zg==/", "-d", "", 1],
  ["Zg==+", "-di", "f", 0], ["Zg==/", "-di", "f", 0],
  ["-w==", "-d", "\xfb", 0], ["_w==", "-d", "\xff", 0],
  ["Zg=", "-d", "f", 1], ["Zh==", "-d", "f", 1],
  ["Zg==!", "-d", "f", 1], ["Zg==\r", "-d", "f", 1],
  ["Zh==+", "-d", "", 1], ["Zh==/", "-di", "f", 1],
  ["Zg=\n=", "-d", "f", 0], ["Zg=\n=+", "-d", "", 1],
];

async function decode(input: string, args: string[], split: number) {
  const inputBytes = new TextEncoder().encode(input);
  const output: number[] = [];
  let stderr = "";
  const result = await createBaseCommand("basenc", Infinity).execute({
    command: "basenc", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: (async function* () {
      yield inputBytes.subarray(0, split);
      yield inputBytes.subarray(split);
    })(),
    stdout: { async write(bytes) { output.push(...bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { output: Buffer.from(output).toString("latin1"), stderr, exitCode: result.exitCode };
}

for (const [input, option, output, exitCode] of fixtures) {
  test(`Base64url ${option} ${JSON.stringify(input)} is independent of source splits`, async () => {
    for (let split = 0; split <= input.length; split++) {
      assert.deepEqual(await decode(input, ["--base64url", option], split), {
        output, exitCode, stderr: exitCode ? "basenc: invalid input\n" : "",
      }, `split at ${split}`);
    }
  });
}

for (const forbidden of ["+", "/"]) {
  for (const [label, prefix, expected] of [
    ["before boundary", "Zg==".repeat(1399), ""],
    ["at boundary", "Zg==".repeat(1400), "f".repeat(1400)],
    ["following block", "Zg==".repeat(1401), "f".repeat(1400)],
    ["LF counts toward boundary", "Zg==" + "\n".repeat(5596), "f"],
    ["LF before boundary", "Zg==" + "\n".repeat(5595), ""],
  ]) {
    test(`Base64url ${label} rejects ${forbidden} only in its logical block`, async () => {
      const input = prefix + forbidden;
      for (const split of [1, 4, 5599, 5600, 5601, input.length]) {
        assert.deepEqual(await decode(input, ["--base64url", "-d"], split), {
          output: expected, exitCode: 1, stderr: "basenc: invalid input\n",
        }, `split at ${split}`);
      }
    });
  }
}

test("Base64url -i removes garbage and LF before counting the input block", async () => {
  // Filtering leaves 5596 valid bytes before the malformed padded quantum.
  const prefix = "Zg==".repeat(1399);
  for (const garbage of ["\n", "+", "/", "!", "\r"]) {
    const input = prefix + garbage.repeat(8) + "Zh==Zg==";
    for (const split of [4, 5599, 5600, input.length]) {
      assert.deepEqual(await decode(input, ["--base64url", "-di"], split), {
        output: "f".repeat(1400), exitCode: 1, stderr: "basenc: invalid input\n",
      });
    }
  }
});

test("ordinary Base64 still publishes its valid prefix before an invalid symbol", async () => {
  for (const input of ["Zg==!", "Zg==-", "Zg==_"]) {
    assert.deepEqual(await decode(input, ["--base64", "-d"], 4), {
      output: "f", exitCode: 1, stderr: "basenc: invalid input\n",
    });
  }
});
