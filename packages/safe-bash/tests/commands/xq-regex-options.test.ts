import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createXqCommand } from "../../src/commands/xq/index.js";

// jq 1.7 documents x as ignoring whitespace/comments, except escaped whitespace
// and character classes. Inline options apply within their enclosing group.
for (const [filter, input, expected] of [
  ['.root | test("(?x:a b)")', "ab", "true\n"],
  ['.root | test("(?ix:a b)")', "AB", "true\n"],
  ['.root | test("(?i:ab)")', "AB", "true\n"],
  ['.root | test("(?x:a b) c")', "abc", "false\n"],
  ['.root | test("a(?-x: b ) c"; "x")', "a b c", "true\n"],
  ['.root | capture("(?<value>a(?-x: b ) c)"; "x") | .value', "a b c", '"a b c"\n'],
  ['.root | scan("a(?-x: b ) c"; "x")', "a b c", '"a b c"\n'],
  ['.root | sub("a(?-x: b ) c"; "ok"; "x")', "a b c", '"ok"\n'],
  ['.root | splits("a(?-x: b ) c"; "x")', "La b cR", '"L"\n"R"\n'],
] as const) test(`xq regex options: ${filter}`, async () => {
  let stdout = "", stderr = "";
  const result = await createXqCommand().execute({
    command: "xq", args: [filter], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(`<root>${input}</root>`),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
});

test("xq scoped regex options work through shell pipelines", async () => {
  const { Shell } = await import("../../src/shell/index.js");
  const { xqCommands } = await import("../../src/commands/xq/index.js");
  const { printfCommands } = await import("../../src/commands/printf/index.js");
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(xqCommands()).use(printfCommands());
  try {
    for (const [filter, input] of [
      ['test("(?x:a b)")', "ab"],
      ['test("a(?-x: b ) c"; "x")', "a b c"],
    ]) {
      const result = await shell.exec(`printf '<root>${input}</root>' | xq '.root | ${filter}'`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "true\n");
      assert.equal(result.stderr, "");
    }
  } finally { await shell.dispose(); }
});
