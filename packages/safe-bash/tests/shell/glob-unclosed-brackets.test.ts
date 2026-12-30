import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

const literals = ["[", "[a", "[!", "[^", "a[", "a[bc", "[[:alpha:"];

for (const option of ["", "nullglob", "failglob"]) for (const globstar of [false, true]) {
  const options = `shopt -u nullglob failglob globstar; ${option ? `shopt -s ${option};` : ""} ${globstar ? "shopt -s globstar;" : ""}`;

  for (const present of [false, true]) test(`unclosed brackets stay literal without enumeration: ${option || "default"}, globstar=${globstar}, present=${present}`, async context => {
    const { fs, shell } = setup({ cwd: "/work" });
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/work");
    for (const name of present ? [...literals, "ordinary"] : []) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
    const opens = context.mock.method(fs, "opendir");
    const reads = context.mock.method(fs, "readdir");
    for (const words of [literals, literals.map(word => `'${word}'`), literals.map(word => word.replaceAll("[", "\\["))]) {
      const result = await shell.exec(`${options} args ${words.join(" ")}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), literals);
      assert.equal(opens.mock.callCount(), 0);
      assert.equal(reads.mock.callCount(), 0);
    }
    const escaped = await shell.exec(`${options} args '[a]' \\[a] [a\\] [a/]`);
    assert.equal(escaped.exitCode, 0, escaped.stderr);
    assert.equal(escaped.stderr, "");
    assert.deepEqual(JSON.parse(escaped.stdout), ["[a]", "[a]", "[a]", "[a/]"]);
    assert.equal(opens.mock.callCount(), 0);
    assert.equal(reads.mock.callCount(), 0);
  });

  test(`active wildcards beside unclosed brackets: ${option || "default"}, globstar=${globstar}`, async context => {
    const { fs, shell } = setup({ cwd: "/work" });
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/work");
    for (const name of ["[a", "[ab", "a", "b", "]"]) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
    const cases: [string, string[]][] = [
      ["[*", ["[a", "[ab"]], ["[?", ["[a"]], ["*[a", ["[a"]], ["?[a", []],
      ["\\[*", ["[a", "[ab"]], ["\\[?", ["[a"]],
      ["[ab]", ["a", "b"]], ["[[:alpha:]]", ["a", "b"]], ["[]]", ["]"]],
      ["[]", []], ["[!]", []], ["[z]", []],
    ];
    for (const [pattern, matches] of cases) {
      const result = await shell.exec(`${options} args ${pattern}`);
      if (!matches.length && option === "failglob") {
        assert.equal(result.exitCode, 1, pattern);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /no match:/u);
      } else {
        assert.equal(result.exitCode, 0, `${pattern}: ${result.stderr}`);
        assert.equal(result.stderr, "");
        assert.deepEqual(JSON.parse(result.stdout), matches.length || option === "nullglob" ? matches : [pattern], pattern);
      }
    }
    const extended = await shell.exec(`${options} shopt -s extglob\nargs @('[a'|'[ab')`);
    assert.equal(extended.exitCode, 0, extended.stderr);
    assert.deepEqual(JSON.parse(extended.stdout), ["[a", "[ab"]);
  });
}

for (const prefix of ["d*", "**"]) test(`unclosed bracket suffixes do not enumerate matched directories: ${prefix}`, async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work/dir", { recursive: true });
  await writeFuseFile(fs, "/work/dir/[", new Uint8Array());
  const opens = context.mock.method(fs, "opendir");
  const reads = context.mock.method(fs, "readdir");
  const result = await shell.exec(`shopt -s globstar nullglob; args ${prefix}/[ ${prefix}/[a`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), ["dir/["]);
  assert.equal(opens.mock.callCount(), prefix === "**" ? 2 : 1);
  assert.equal(reads.mock.callCount(), opens.mock.callCount());
});
