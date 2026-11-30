import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const [name, expression, input, limits, diagnostic] of [
  ["compilation", `sub("${"b".repeat(200)}"; "x")`, "a", {maxLoopIterations: 100}, /maxSteps/u],
  ["captures", 'sub("(?P<x>a)"; "$x")', "aaaaaaaaaaaa", {maxLoopIterations: 100}, /maxSteps/u],
  ["failed search", 'sub("(?P<x>a+)+b"; "x")', "aaaaaaaaaaaa", {maxLoopIterations: 1000}, /maxSteps/u],
  ["expansion", `sub("a"; "${"x".repeat(256)}")`, "aaaaaaaaaaaa", {maxLoopIterations: 2000}, /maxSteps/u],
  ["output growth", `sub("a"; "${"é".repeat(64)}")`, "a".repeat(64), {maxMemoryBytes: 4096}, /maxMemoryBytes/u],
  ["regex storage", `sub("${"b".repeat(200)}"; "x")`, "a", {maxMemoryBytes: 4096}, /maxMemoryBytes/u],
]) test(`Rust yq sub bounds ${name}`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const result = await shell.exec(`yq '${expression}'`, {stdin: input, limits});
    assert.notEqual(result.exitCode, 0, name + ": " + result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, diagnostic);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust yq sub preserves ordinary replacements and jq semantics", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [expression, input, expected] of [
      ['sub("(?P<x>a)"; "$x")', "aaaaaaaaaaaa", "aaaaaaaaaaaa"],
      ['sub("(?P<x>a+)+b"; "x")', "aaaa", "aaaa"],
      ['sub("a*"; "x")', "aab", "xbx"],
      ['sub(""; "-")', "é😀", "-é-😀-"],
      ['sub("(a)(b)"; "${2}${1}-$0-$$")', "ab", "ba-ab-$"],
      ['sub("z"; "x")', "abc", "abc"],
    ]) {
      const result = await shell.exec(`yq '${expression}'`, {stdin: input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected + "\n", ""], expression);
    }
    for (const [name, expected] of [["sub", "xba"], ["gsub", "xbx"]]) {
      const result = await shell.exec(`jq -nr '"aba" | ${name}("a"; "x")'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected + "\n", ""]);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
