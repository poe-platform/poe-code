import assert from "node:assert/strict";
import { test } from "node:test";
import { files, run } from "./test-helpers.js";

// Recorded GNU coreutils split 9.12 verbose messages, with LC_ALL=C.
for (const [prefix, quoted] of [
  ["x", "'xaa'"],
  ["part $ ", "'part $ aa'"],
  ["it's-", '"it\'s-aa"'],
]) {
  test(`verbose filter quotes filename ${JSON.stringify(prefix)} without the command`, async () => {
    const result = await run(["--verbose", "-b2", "--filter=cat", "-", prefix!], "ab", {}, {
      async invoke(command, args, options) {
        assert.equal(command, "sh");
        assert.deepEqual(args, ["-c", "cat"]);
        assert.equal(options!.env!.FILE, `${prefix}aa`);
        for await (const chunk of options!.stdin!) await options!.stdout!.write(chunk);
        return { exitCode: 0 };
      },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `executing with FILE=${quoted}\nab`);
    assert.equal(result.stderr, "");
    assert.deepEqual(await files(result.fs), {});
  });
}

test("verbose file output still quotes the filename and writes the piece", async () => {
  const result = await run(["--verbose", "-b2", "-", "part $ "], "ab");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "creating file 'part $ aa'\n");
  assert.equal(result.stderr, "");
  assert.deepEqual(await files(result.fs), { "part $ aa": "6162" });
});

test("round-robin filters use the same quoted verbose message", async () => {
  const pieces: string[] = [];
  const result = await run(["--verbose", "-nr/2", "--filter=cat", "-", "part $ "], "a\nb\n", {}, {
    async invoke(_command, _args, options) {
      pieces.push(options!.env!.FILE!);
      for await (const chunk of options!.stdin!) assert.equal(chunk.length, 2);
      return { exitCode: 0 };
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "executing with FILE='part $ aa'\nexecuting with FILE='part $ ab'\n");
  assert.equal(result.stderr, "");
  assert.deepEqual(pieces, ["part $ aa", "part $ ab"]);
  assert.deepEqual(await files(result.fs), {});
});
