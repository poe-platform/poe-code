import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createCsplitCommand } from "./index.js";

// Recorded GNU coreutils 9.7 results: ordinary EOF is a numeric range error.
for (const fixture of [
  { args: ["-", "1"], input: "", stdout: "0\n", files: ["in", "unrelated"] },
  { args: ["in", "1"], input: "", stdout: "0\n", files: ["in", "unrelated"] },
  { args: ["-k", "-", "1"], input: "", stdout: "0\n", files: ["in", "unrelated", "xx00"] },
  { args: ["-z", "-", "1"], input: "", stdout: "", files: ["in", "unrelated"] },
  { args: ["-s", "-", "1"], input: "", stdout: "", files: ["in", "unrelated"] },
  { args: ["-", "%z%+1", "2"], input: "a\nz\n", stdout: "0\n", files: ["in", "unrelated"] },
  { args: ["-k", "-", "%z%+1", "2"], input: "a\nz\n", stdout: "0\n", files: ["in", "unrelated", "xx00"] },
]) {
  test(`numeric EOF counts and cleans owned outputs: ${fixture.args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in", new Uint8Array());
    await writeFuseFile(fs, "/unrelated", new TextEncoder().encode("untouched"));
    let stdout = "", stderr = "";
    const result = await createCsplitCommand().execute({
      command: "csplit", args: fixture.args, cwd: "/", env: { LC_ALL: "C" }, fs,
      stdin: toByteSource(fixture.input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
      exitCode: 1, stdout: fixture.stdout,
      stderr: `csplit: '${fixture.args.at(-1)}': line number out of range\n`,
    });
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), fixture.files);
    for (const name of fixture.files) {
      assert.deepEqual(await readFuseFile(fs, `/${name}`), new TextEncoder().encode(name === "unrelated" ? "untouched" : ""));
    }
  });
}

for (const alias of [false, true]) {
  test(`numeric split refuses to overwrite its input (hard link=${alias})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new TextEncoder().encode("keep me\n");
    await writeFuseFile(fs, "/xx00", input);
    if (alias) await linkFusePath(fs, "/xx00", "/in");
    let stdout = "", stderr = "";
    const result = await createCsplitCommand().execute({
      command: "csplit", args: [alias ? "in" : "xx00", "1"], cwd: "/", env: { LC_ALL: "C" }, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "");
    assert.equal(stderr, "csplit: output would overwrite the input file\n");
    assert.deepEqual(await readFuseFile(fs, "/xx00"), input);
    if (alias) assert.deepEqual(await readFuseFile(fs, "/in"), input);
  });
}
