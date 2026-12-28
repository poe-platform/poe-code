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

// First displayed lines recorded with Less 590 (-X -j1 -PsTOP=%lt) on
// two 100-line files, then :n. Emit each selected remainder without a screen.
for (const [args, first, second, search] of [
  [["++20", "-p", "ERROR"], 20, 20, false],
  [["++/ERROR", "+20"], 40, 40, true],
  [["++20", "+/ERROR"], 20, 20, false],
  [["++20", "+10"], 20, 20, false],
  [["-p", "ERROR", "++20"], 20, 20, false],
  [["+20", "++/ERROR"], 40, 40, true],
  [["+/ERROR", "++20"], 20, 20, false],
  [["+10", "++20"], 20, 20, false],
  [["-p", "ERROR"], 40, 1, true],
  [["+/ERROR"], 40, 1, true],
  [["++/ERROR"], 40, 40, true],
  [["+20", "-p", "ERROR"], 40, 1, true],
  [["-p", "ERROR", "+20"], 20, 1, false],
  [["+20", "+/ERROR"], 40, 1, true],
  [["+/ERROR", "+20"], 20, 1, false],
  // Repeated ++ replaces only the persistent command, including its kind.
  [["++20", "++10", "+/ERROR"], 10, 10, false],
  [["++20", "++/ERROR", "+10"], 40, 40, true],
  [["++/ERROR", "++20", "+10"], 20, 20, false],
  [["++1", "+20"], 1, 1, false],
  [["++20", "--pattern=ERROR"], 20, 20, false],
] satisfies [string[], number, number, boolean][]) {
  const inputs = Object.fromEntries(["A", "B"].map(file => [file,
    Array.from({ length: 100 }, (_, index) =>
      `${file}${String(index + 1).padStart(3, "0")} ${index === 39 ? "ERROR" : "line"}\n`),
  ]));
  const expected = inputs.A!.slice(first - 1).join("") + inputs.B!.slice(second - 1).join("");
  const read = (file: string) => new TextEncoder().encode(inputs[file]!.join(""));

  test(`less mixed startup scopes: ${args.join(" ")}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const file of ["A", "B"]) await writeFuseFile(fs, `/${file}`, read(file));
    let stdout = "", stderr = "";
    const result = await createPagerCommand("less").execute({
      command: "less", args: [...args, "A", "B"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, "");
    assert.equal(stdout, expected);
  });

  test(`less sync mixed startup scopes: ${args.join(" ")}`, () => {
    assert.equal(evalSyncLess(undefined, [...args, "A", "B"], read), search ? undefined : expected);
  });
}
