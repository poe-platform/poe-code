import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, readBytes, toByteSource, writeText } from "safe-bash-contracts";
import { createZmoreCommand } from "./index.js";

for (const pager of ["cat -n", "", undefined]) test(`zmore honors PAGER=${pager}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const compressed = gzipSync("hello\n");
  await writeFuseFile(fs, "/a.gz", compressed);
  let stdout = "", stderr = "", calls = 0;
  const result = await createZmoreCommand().execute({
    command: "zmore", args: ["a.gz"], fs, cwd: "/", env: pager === undefined ? {} : { PAGER: pager },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke(command, args, options) {
      calls++;
      assert.equal(command, "cat");
      assert.deepEqual(args, ["-n"]);
      assert.equal(options?.externalInvocation, true);
      let input = "";
      for await (const bytes of readBytes(options!.stdin!)) input += new TextDecoder().decode(bytes);
      assert.equal(input, "hello\n");
      await writeText(options!.stdout!, "     1\thello\n");
      return { exitCode: 7 };
    },
  });
  assert.deepEqual({ ...result, stdout, stderr, calls }, pager
    ? { exitCode: 7, stdout: "     1\thello\n", stderr: "", calls: 1 }
    : { exitCode: 0, stdout: "hello\n", stderr: "", calls: 0 });
  assert.deepEqual(await readFuseFile(fs, "/a.gz"), new Uint8Array(compressed));
});

for (const maxDecodedBytes of [12, 7, 5]) test(`custom pager retains cumulative decoded budget ${maxDecodedBytes}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/a.gz", gzipSync("hello\n"));
  let stdout = "", stderr = "";
  const result = await createZmoreCommand({ maxDecodedBytes }).execute({
    command: "zmore", args: ["a.gz", "a.gz"], fs, cwd: "/", env: { PAGER: "cat" },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke(_command, _args, options) {
      for await (const bytes of readBytes(options!.stdin!)) await options!.stdout!.write(bytes);
      return { exitCode: 0 };
    },
  });
  if (maxDecodedBytes === 12) {
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stderr: "",
      stdout: "::::::::::::::\na.gz\n::::::::::::::\nhello\n".repeat(2) });
  } else {
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /decompression decoded byte limit exceeded/);
    assert.equal(stdout, "::::::::::::::\na.gz\n::::::::::::::\n" +
      (maxDecodedBytes === 7 ? "hello\n::::::::::::::\na.gz\n::::::::::::::\n" : ""));
  }
});

for (const [files, expected] of [
  [["a.gz", "b.gz"], "::::::::::::::\na.gz\n::::::::::::::\nfirst\n::::::::::::::\nb.gz\n::::::::::::::\nsecond"],
  [["b.gz", "a.gz"], "::::::::::::::\nb.gz\n::::::::::::::\nsecond::::::::::::::\na.gz\n::::::::::::::\nfirst\n"],
  [["empty.gz", "plain"], "::::::::::::::\nempty.gz\n::::::::::::::\n::::::::::::::\nplain\n::::::::::::::\nplain\n"],
  [["a.gz"], "first\n"],
  [[], "stdin\n"],
] satisfies [string[], string][]) test(`one custom pager receives the complete stream: ${files.join(" ")}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const originals = { "a.gz": gzipSync("first\n"), "b.gz": gzipSync("second"),
    "empty.gz": gzipSync(""), plain: Buffer.from("plain\n") };
  for (const [file, bytes] of Object.entries(originals)) await writeFuseFile(fs, `/${file}`, bytes);
  const inputs: string[] = [];
  let stdout = "";
  const result = await createZmoreCommand().execute({
    command: "zmore", args: files, fs, cwd: "/", env: { PAGER: "cat -n" },
    stdin: toByteSource("stdin\n"), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() { assert.fail("Unexpected stderr"); } },
    async invoke(command, args, options) {
      assert.equal(command, "cat");
      assert.deepEqual(args, ["-n"]);
      let input = "";
      for await (const bytes of readBytes(options!.stdin!)) input += new TextDecoder().decode(bytes);
      inputs.push(input);
      await writeText(options!.stdout!, "pager completed\n");
      return { exitCode: 7 };
    },
  });
  assert.deepEqual(inputs, [expected]);
  assert.equal(stdout, "pager completed\n");
  assert.equal(result.exitCode, 7);
  for (const [file, bytes] of Object.entries(originals)) {
    assert.deepEqual(await readFuseFile(fs, `/${file}`), new Uint8Array(bytes));
  }
});

test("custom pager stops reading the combined stream when it exits early", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let closed = false, calls = 0;
  const result = await createZmoreCommand().execute({
    command: "zmore", args: ["-", "later.gz"], fs, cwd: "/", env: { PAGER: "cat" },
    signal: new AbortController().signal,
    stdin: (async function* () {
      try { yield gzipSync("prefix\n"); assert.fail("Read beyond the pager's demand"); }
      finally { closed = true; }
    })(),
    stdout: { async write() { assert.fail("Output bypassed the pager"); } },
    stderr: { async write() { assert.fail("Unexpected stderr"); } },
    async invoke(_command, _args, options) {
      calls++;
      let input = "";
      for await (const bytes of readBytes(options!.stdin!)) {
        input += new TextDecoder().decode(bytes);
        if (input.endsWith("prefix\n")) break;
      }
      assert.equal(input, "::::::::::::::\n-\n::::::::::::::\nprefix\n");
      return { exitCode: 7 };
    },
  });
  assert.equal(result.exitCode, 7);
  assert.equal(calls, 1);
  assert.equal(closed, true);
});

for (const complete of [false, true]) test(`custom pager retains cumulative compressed input budget: ${complete}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const compressed = gzipSync("hello\n");
  await writeFuseFile(fs, "/a.gz", compressed);
  const maxBytes = compressed.length * 2 - (complete ? 0 : 1);
  const limit = new FsError("EFBIG");
  let stdout = "";
  const pending = createZmoreCommand().execute({
    command: "zmore", args: ["a.gz", "a.gz"], fs, cwd: "/", env: { PAGER: "cat" },
    stdin: toByteSource(""), signal: new AbortController().signal,
    inputBudget: { maxBytes, check(total) { if (total > maxBytes) throw limit; } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() {} },
    async invoke(_command, _args, options) {
      for await (const bytes of readBytes(options!.stdin!)) await options!.stdout!.write(bytes);
      return { exitCode: 7 };
    },
  });
  if (complete) assert.equal((await pending).exitCode, 7);
  else await assert.rejects(async () => pending, error => error === limit);
  assert.equal(stdout, "::::::::::::::\na.gz\n::::::::::::::\nhello\n" +
    "::::::::::::::\na.gz\n::::::::::::::\n" + (complete ? "hello\n" : ""));
  assert.deepEqual(await readFuseFile(fs, "/a.gz"), new Uint8Array(compressed));
});
