import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand, evalSyncRg } from "./index.js";

for (const [args, input, expected, exitCode] of [
  [["-bo", String.raw`\d+`], "x١٢ 12\n", "1:١٢\n6:12\n", 0],
  [["-o", String.raw`\D+`], "١x٢\n", "x\n", 0],
  [["-o", String.raw`[\s]+`], "a\u0085\u2003b\n", "\u0085\u2003\n", 0],
  [["-o", String.raw`\S+`], "a\u0085b\n", "a\nb\n", 0],
  [["-o", String.raw`(?-u:\d+)`], "١٢\n", "", 1],
  [["-o", String.raw`(?-u:\d+)\d+`], "١٢ 1١\n", "1١\n", 0],
  [["-o", "[a-z&&[^aeiou]]+"], "abc def\n", "bc\nd\nf\n", 0],
  [["-o", "[a[b]]+"], "abc\n", "ab\n", 0],
  [["-o", "[a-z--aeiou]+"], "abc\n", "bc\n", 0],
  [["-o", "(?U)a+"], "aaa\n", "a\na\na\n", 0],
  [["-o", "(?x) a # comment\n b+"], "abbb\n", "abbb\n", 0],
  [["-o", "(?R)^a$"], "a\r\nb\r\n", "a\n", 0],
  [["-Po", "(?>a|ab)c"], "abc ac\n", "ac\n", 0],
  [["-o", String.raw`\w+`], "é١\n", "é١\n", 0],
] as const) {
  test(`rg Rust syntax: ${args.join(" ")}`, async () => {
    const values = createCommandArguments([...args, "-"]);
    let stdout = "", stderr = "";
    const result = await createRgCommand().execute({
      command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, { stdout: expected, stderr: "", exitCode });
  });
}

for (const pattern of [String.raw`\d`, "[a[b]]", "[a-z--aeiou]", "[a-c~~b-d]", "[a-z&&[^aeiou]]"]) {
  test(`sync rg defers Rust classes before reading input: ${pattern}`, () => {
    assert.equal(evalSyncRg(undefined, [pattern, "/input"], () => {
      assert.fail("fallback must not read input");
    }), undefined);
  });
}

test("sync rg retains simple ASCII classes", () => {
  assert.equal(evalSyncRg(new TextEncoder().encode("a1\nb\n"), ["[0-9]"]), "a1\n");
});
