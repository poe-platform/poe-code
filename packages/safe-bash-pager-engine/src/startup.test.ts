import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createPagerCommand, evalSyncLess } from "./index.js";

// less(1), OPTIONS +cmd: + applies to the first file; ++ applies to every
// file. In this noninteractive pager, G selects the last line (no screen).
for (const [args, stdout, stderr = "", exitCode = 0] of [
  [["+G"], "tail\nfirst\nmatch\nlast"],
  [["++G"], "tail\nlast"],
  [["+2"], "match\ntail\nfirst\nmatch\nlast"],
  [["++2"], "match\ntail\nmatch\nlast"],
  [["+/match"], "match\ntail\nfirst\nmatch\nlast"],
  [["++/match"], "match\ntail\nmatch\nlast"],
  [["+/last"], "skip\nmatch\ntail\nfirst\nmatch\nlast", "less: Pattern not found\n", 1],
  [["++/missing"], "skip\nmatch\ntail\nfirst\nmatch\nlast", "less: Pattern not found\nless: Pattern not found\n", 1],
  [["-N", "++2"], "     2  match\n     3  tail\n     2  match\n     3  last"],
  [["-N"], "     1  skip\n     2  match\n     3  tail\n     1  first\n     2  match\n     3  last"],
] satisfies [string[], string, string?, number?][]) {
  test(`startup selection preserves file boundaries: ${args.join(" ")}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const inputs = { "/a": "skip\nmatch\ntail\n", "/b": "first\nmatch\nlast" };
    for (const [file, text] of Object.entries(inputs)) await writeFuseFile(fs, file, new TextEncoder().encode(text));
    let output = "", errors = "";
    const result = await createPagerCommand("less").execute({
      command: "less", args: [...args, "/a", "/b"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ stdout: output, stderr: errors, exitCode: result.exitCode }, { stdout, stderr, exitCode });
    for (const [file, text] of Object.entries(inputs)) assert.equal(new TextDecoder().decode(await readFuseFile(fs, file)), text);
    const sync = evalSyncLess(undefined, [...args, "/a", "/b"], file => new TextEncoder().encode(inputs[file as keyof typeof inputs]));
    assert.equal(sync, args.some(arg => arg.includes("/")) ? undefined : stdout);
  });
}

test("sync formatting keeps unterminated files and blank runs separate", () => {
  const files: Record<string, string> = { a: "one", b: "two\n\n", c: "\n\nthree\n", empty: "" };
  const read = (file: string) => new TextEncoder().encode(files[file]);
  assert.equal(evalSyncLess(undefined, ["-N", "a", "b"], read), "     1  one     1  two\n     2  \n");
  assert.equal(evalSyncLess(undefined, ["-s", "b", "c"], read), "two\n\n\nthree\n");
  assert.equal(evalSyncLess(undefined, ["++G", "empty", "a", "a"], read), "oneone");
});
