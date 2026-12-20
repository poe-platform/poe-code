import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";
import cases from "./inplace-dash-cases.json" with { type: "json" };

// Recorded GNU sed 4.9 results under LC_ALL=C. All files are in memory.
for (const entry of cases) {
  test(`sed in-place dash operand: ${entry.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/input", Buffer.from("a\nb\n"));
    if (entry.dash !== null) await writeFuseFile(fs, "/-", Buffer.from("a literal\n"));
    const values = createCommandArguments(entry.args);
    let stdout = "", stderr = "", readStdin = false;
    const result = await createSedCommand().execute({
      command: "sed", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" }, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { readStdin = true; yield Buffer.from("a\nb\n"); } },
      stdout: { async write(chunk) { stdout += Buffer.from(chunk).toString("hex"); } },
      stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
    });
    assert.equal(result.exitCode, entry.code, stderr);
    assert.equal(stdout, entry.stdout);
    assert.equal(stderr, entry.stderr);
    assert.equal(readStdin, false);
    assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), entry.input);
    if (entry.dash !== null) assert.equal(Buffer.from(await readFuseFile(fs, "/-")).toString(), entry.dash);
    else assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  });
}

for (const operand of ["-", "./-"]) {
  test(`sed without in-place distinguishes stdin from the literal ${operand} file`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/-", Buffer.from("a literal\n"));
    let stdout = "";
    const result = await createSedCommand().execute({
      command: "sed", args: ["s/a/z/", operand], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource("a stdin\n"),
      stdout: { async write(chunk) { stdout += Buffer.from(chunk).toString(); } },
      stderr: { async write(chunk) { assert.fail(Buffer.from(chunk).toString()); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stdout, operand === "-" ? "z stdin\n" : "z literal\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/-")).toString(), "a literal\n");
  });
}

for (const maxBufferBytes of [10, 1024]) {
  test(`sed in-place dash preserves backups and buffer limit ${maxBufferBytes}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/-", Buffer.from("a literal\n"));
    await writeFuseFile(fs, "/-.bak", Buffer.from("previous\n"));
    let stderr = "";
    const result = await createSedCommand({ maxBufferBytes }).execute({
      command: "sed", args: ["-i.bak", "s/a/longer/", "-"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
    });
    if (maxBufferBytes === 10) {
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, /text buffer limit exceeded/);
      assert.equal(Buffer.from(await readFuseFile(fs, "/-")).toString(), "a literal\n");
      assert.equal(Buffer.from(await readFuseFile(fs, "/-.bak")).toString(), "previous\n");
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/-")).toString(), "longer literal\n");
      assert.equal(Buffer.from(await readFuseFile(fs, "/-.bak")).toString(), "a literal\n");
    }
  });
}
