import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand, evalSyncRg } from "./index.js";

for (const pattern of [String.raw`\Afoo\z`, String.raw`\q`, String.raw`[\q]`]) {
  test(`sync rg declines ${pattern} before reading files`, () => {
    assert.equal(evalSyncRg(undefined, [pattern, "/input"], () => {
      assert.fail("fallback must not read the input");
    }), undefined);
  });
}

test("sync rg retains ordinary regex and fixed backslash matching", () => {
  assert.equal(evalSyncRg(new TextEncoder().encode("foo\nAfooz\n"), ["^foo$"]), "foo\n");
  assert.equal(evalSyncRg(new TextEncoder().encode("\\q\nq\n"), ["-F", String.raw`\q`]), "\\q\n");
});

for (const [args, input, expected, status] of [
  [[String.raw`\Afoo\z`, "-"], "foo\nAfooz\n", "foo\n", 0],
  [[String.raw`\Afoo\z`, "-"], "Afooz\n", "", 1],
  [["-U", String.raw`\Afoo\z`, "-"], "foo\n", "", 1],
  [[String.raw`\q`, "-"], "q\n", "", 2],
  [[String.raw`[\q]`, "-"], "q\n", "", 2],
  [[String.raw`\bfoo\b`, "-"], "foo\nfoobar\n", "foo\n", 0],
] as const) {
  test(`rg command escape semantics: ${args.join(" ")} on ${JSON.stringify(input)}`, async () => {
    const values = createCommandArguments([...args]);
    let stdout = "", stderr = "";
    const result = await createRgCommand().execute({
      command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, status, stderr);
    assert.equal(stdout, expected);
    if (status === 2) assert.match(stderr, /escape/u);
    else assert.equal(stderr, "");
  });
}
