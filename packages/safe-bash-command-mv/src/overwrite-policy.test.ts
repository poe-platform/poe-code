import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { fixture, run } from "./test-helpers.js";

for (const [option, policy] of [
  ["--no-clob", "n"], ["--no-c", "n"], ["--no-clobber", "n"],
  ["--inter", "i"], ["--i", "i"], ["--interactive", "i"],
  ["--forc", "f"], ["--f", "f"], ["--force", "f"],
] as const) {
  for (const args of [[option], ["-f", option], ["-i", option], ["-n", option], [option, "-fin"], [option, "-nif"]]) {
    for (const answer of ["y\n", "n\n"]) test(`mv ${args.join(" ")} with ${answer.trim()} uses the last overwrite policy`, async t => {
      const fs = await fixture({ src: "new", dst: "old" });
      t.after(() => fs.destroy());
      const last = args.at(-1) === "-fin" ? "n" : args.at(-1) === "-nif" ? "f" : policy;
      const interactive = last === "i";
      const moved = last === "f" || interactive && answer === "y\n";
      let reads = 0;
      const stdin = (async function* () { reads++; yield Buffer.from(answer); })();
      const result = await run("mv", [...args, "src", "dst"], { fs, stdin });
      assert.equal(result.exitCode, interactive && !moved ? 1 : 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, interactive ? "mv: overwrite 'dst'? " : "");
      assert.equal(reads, interactive ? 1 : 0);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/dst")).toString(), moved ? "new" : "old");
      if (moved) await assert.rejects(statFusePath(fs, "/work/src"), { code: "ENOENT" });
      else assert.equal(Buffer.from(await readFuseFile(fs, "/work/src")).toString(), "new");
    });
  }
}

for (const args of [
  ["--suff", "--force"], ["--suffix=--force"], ["-S", "-f"], ["-Sf"],
  ["--suff", "--backup"], ["--suffix", "--backup"],
]) test(`mv treats ${args.join(" ")} as a suffix, not an overwrite policy`, async t => {
  const fs = await fixture({ src: "new", dst: "old" });
  t.after(() => fs.destroy());
  const result = await run("mv", ["-i", ...args, "src", "dst"], { fs, stdin: "n\n" });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stderr, "mv: overwrite 'dst'? ");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/src")).toString(), "new");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/dst")).toString(), "old");
});

for (const args of [["--target-d", "--force"], ["--target-directory=--force"], ["-t", "--force"], ["-t--force"]]) {
  test(`mv treats ${args.join(" ")} as a directory, not an overwrite policy`, async t => {
    const fs = await fixture({ src: "new", "--force/src": "old" });
    t.after(() => fs.destroy());
    const result = await run("mv", ["-i", ...args, "src"], { fs, stdin: "n\n" });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stderr, "mv: overwrite '--force/src'? ");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/src")).toString(), "new");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/--force/src")).toString(), "old");
  });
}

test("mv does not parse overwrite options after --", async t => {
  const fs = await fixture({ "--force": "new", dst: "old" });
  t.after(() => fs.destroy());
  const result = await run("mv", ["-i", "--", "--force", "dst"], { fs, stdin: "n\n" });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stderr, "mv: overwrite 'dst'? ");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/--force")).toString(), "new");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/dst")).toString(), "old");
});
