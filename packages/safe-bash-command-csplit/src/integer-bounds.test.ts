import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createBoundedRegexProvider } from "safe-bash-regex-engine/execution/bounded-provider";
import { RegexExecutor, withRegexSession } from "safe-bash-regex-engine/execution/portable";
import { createCsplitCommand } from "./index.js";
import { Budget, settings } from "./internal.js";
import { Matcher, preparePatterns } from "./patterns.js";

function context(args: string[]): CommandContext {
  return {
    command: "csplit", args, cwd: "/", env: { LC_ALL: "C" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource("a\nb\nc\nd\ne\n"),
    stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal,
  };
}

for (const value of ["9223372036854775808", "18446744073709551615"]) {
  for (const repeat of [false, true]) {
    for (const keep of [false, true]) {
      test(`csplit rejects ${repeat ? "repeat" : "line"} ${value} before I/O (keep=${keep})`, async () => {
        const patterns = repeat ? ["2", `{${value}}`] : [value];
        const invocation = context([...(keep ? ["-k"] : []), "-", ...patterns]);
        let creates = 0, writes = 0, reads = 0, stderr = "";
        const create = invocation.fs.create!.bind(invocation.fs);
        const write = invocation.fs.write!.bind(invocation.fs);
        invocation.fs.create = async (...args) => { creates++; return create(...args); };
        invocation.fs.write = async (...args) => { writes++; return write(...args); };
        const result = await createCsplitCommand().execute({
          ...invocation,
          stdin: (async function* () { reads++; yield Buffer.from("a\nb\n"); })(),
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 1);
        assert.deepEqual({ creates, writes, reads }, { creates: 0, writes: 0, reads: 0 });
        assert.ok(stderr.includes(repeat ? "integer required between '{' and '}'" : "invalid pattern"), stderr);
      });
    }
  }
}

test("csplit prepares INTMAX_MAX line and repeat operands without running them", async () => {
  const invocation = context([]);
  const executor = new RegexExecutor(createBoundedRegexProvider());
  await withRegexSession(invocation, executor, async session => {
    const matcher = new Matcher(session, new Budget(invocation, settings({})));
    const patterns = await preparePatterns(["9223372036854775807", "{9223372036854775807}"], matcher);
    assert.equal(patterns.length, 1);
    assert.equal(patterns[0]!.line, 9_223_372_036_854_775_807n);
    assert.equal(patterns[0]!.repeat, 9_223_372_036_854_775_807n);
    return { exitCode: 0 };
  });
});

for (const repeat of [false, true]) {
  test(`csplit retains small valid ${repeat ? "repeated" : "numeric"} splits`, async () => {
    const invocation = context(["-", "2", ...(repeat ? ["{1}"] : [])]);
    assert.equal((await createCsplitCommand().execute(invocation)).exitCode, 0);
    const pieces = repeat ? ["a\n", "b\nc\n", "d\ne\n"] : ["a\n", "b\nc\nd\ne\n"];
    for (const [index, piece] of pieces.entries()) {
      assert.deepEqual(await readFuseFile(invocation.fs, `/xx0${index}`), new Uint8Array(Buffer.from(piece)));
    }
  });
}
