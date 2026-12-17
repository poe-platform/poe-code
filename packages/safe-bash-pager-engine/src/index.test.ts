import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPagerCommand, settings } from "./index.js";

test("pager defaults to unlimited input with explicit quota validation", () => {
  assert.equal(settings().maxInputBytes, Infinity);
  assert.equal(settings({ limits: { maxInputBytes: 8 } }).maxInputBytes, 8);
  assert.throws(() => settings({ maxInputBytes: 0 }), RangeError);
  assert.equal(createPagerCommand("more").name, "more");
  assert.equal(createPagerCommand("less").name, "less");
});

// less(1): -i folds case only when the pattern has no uppercase letters;
// -I folds case even when uppercase letters occur in the pattern.
for (const flag of ["-i", "--ignore-case", "-I", "--IGNORE-CASE"]) {
  for (const search of ["alpha", "ALPHA", "Alpha", "[A]LPHA"]) {
    test(`less ${flag} searches ${search} with the documented case mode`, async () => {
      let stdout = "";
      let stderr = "";
      const result = await createPagerCommand("less").execute({
        command: "less",
        args: createCommandArguments([flag, `+/${search}`]).args,
        cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
        signal: new AbortController().signal,
        stdin: (async function* () { yield new TextEncoder().encode("skip\nalpha\nALPHA\nAlpha\nend\n"); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      const sensitive = (flag === "-i" || flag === "--ignore-case") && search !== "alpha";
      const expected = !sensitive ? "alpha\nALPHA\nAlpha\nend\n"
        : search === "Alpha" ? "Alpha\nend\n" : "ALPHA\nAlpha\nend\n";
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
    });
  }
}

test("pager forwards each supplied input chunk before requesting the next", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "";
  const files: string[] = [];
  try {
    const result = await createPagerCommand("less", {}, async function* (file) {
      files.push(file);
      yield new TextEncoder().encode(file + "\n");
      assert.equal(stdout, files.map(name => name + "\n").join(""));
    }).execute({
      command: "less", args: ["first", "second"], fs, cwd: "/", env: {},
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write() { assert.fail("Unexpected diagnostic"); } },
    });
    assert.deepEqual(result, { exitCode: 0 });
    assert.deepEqual(files, ["first", "second"]);
    assert.equal(stdout, "first\nsecond\n");
  } finally { await fs.destroy(); }
});
