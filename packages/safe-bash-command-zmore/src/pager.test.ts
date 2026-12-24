import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readBytes, toByteSource, writeText } from "safe-bash-contracts";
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
    : { exitCode: 0, stdout: "::::::::::::::\na.gz\n::::::::::::::\nhello\n", stderr: "", calls: 0 });
  assert.deepEqual(await readFuseFile(fs, "/a.gz"), new Uint8Array(compressed));
});

for (const maxDecodedBytes of [12, 5]) test(`custom pager retains cumulative decoded budget ${maxDecodedBytes}`, async t => {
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
    assert.ok(!stdout.includes("hello"));
  }
});
