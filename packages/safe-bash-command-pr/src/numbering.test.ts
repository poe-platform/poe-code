import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createPrCommand, evalSyncPr } from "./index.js";
import cases from "./numbering-cases.json" with { type: "json" };

// Recorded GNU coreutils 9.4 bytes with LC_ALL=C and TZ=UTC0.
for (const fixture of cases) {
  test(`pr numbering: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [path, contents] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, new TextEncoder().encode(contents));
    }
    const values = createCommandArguments(fixture.args);
    let stdout = "", stderr = "";
    const result = await createPrCommand().execute({
      command: "pr", args: values.args, argumentValues: values, cwd: "/",
      env: { LC_ALL: "C", TZ: "UTC0" }, fs,
      stdin: toByteSource(fixture.input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, {
      stdout: fixture.stdout, stderr: "", exitCode: 0,
    });
  });
  if (fixture.name.startsWith("int32-")) {
    test(`pr synchronous numbering: ${fixture.name}`, () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        assert.equal(evalSyncPr(new TextEncoder().encode(fixture.input), fixture.args, path => {
          const contents = (fixture.files as Record<string, string>)[path];
          return contents === undefined ? undefined : new TextEncoder().encode(contents);
        }), fixture.stdout);
      }
    });
  }
}

test("pr synchronous evaluator starts explicit numbering on the selected page", () => {
  const fixture = cases.find(fixture => fixture.name === "vertical-explicit")!;
  assert.equal(evalSyncPr(new TextEncoder().encode(fixture.input), fixture.args), fixture.stdout);
});

for (const start of ["2147483648", "-2147483649"]) {
  test(`pr rejects an out-of-range starting number: ${start}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const values = createCommandArguments(["-t", "-n:11", `-N${start}`]);
    let stdout = "", stderr = "";
    const result = await createPrCommand().execute({
      command: "pr", args: values.args, argumentValues: values, cwd: "/",
      env: { LC_ALL: "C" }, fs,
      stdin: toByteSource("a\n"), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, {
      stdout: "", exitCode: 1,
      stderr: `pr: '-N NUMBER' invalid starting line number: '${start}': Numerical result out of range\n`,
    });
    assert.equal(evalSyncPr(new TextEncoder().encode("a\n"), values.args), undefined);
  });
}
