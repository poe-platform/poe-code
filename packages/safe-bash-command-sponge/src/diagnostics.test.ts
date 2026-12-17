import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createSpongeCommand } from "./index.js";

function fixture(args: string[] = ["output"]) {
  const backing = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  const context = {
    command: "sponge", args, cwd: "/", env: {}, fs: { ...backing },
    stdin: toByteSource("NEW"), signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  } satisfies CommandContext;
  return { context, backing, stdout: () => stdout, stderr: () => stderr };
}

// Recorded C-locale diagnostics from moreutils 0.69 sponge.c perror calls.
for (const [target, reason] of [["dir", "Is a directory"], ["missing/file", "No such file or directory"], ["output/child", "Not a directory"]] as const) {
  test(`sponge reports upstream output-open diagnostic for ${target}`, async () => {
    const run = fixture([target]);
    await mkdirFusePath(run.backing, "/dir");
    await writeFuseFile(run.backing, "/output", new TextEncoder().encode("OLD"));
    assert.equal((await createSpongeCommand().execute(run.context)).exitCode, 1);
    assert.equal(run.stderr(), `error opening output file: ${reason}\n`);
    assert.equal(run.stdout(), "");
    assert.equal(new TextDecoder().decode(await readFuseFile(run.backing, "/output")), "OLD");
  });
}

for (const [failure, reason] of [
  [new FsError("EIO", { path: "/private", syscall: "read" }), "Input/output error"],
  [Object.assign(new Error("private adapter detail"), { code: "EACCES" }), "Permission denied"],
  [new Error("private adapter detail"), "Input/output error"],
] as const) {
  test(`sponge converts stdin ${failure.name} to an exit result`, async () => {
    const run = fixture();
    await writeFuseFile(run.backing, "/output", new TextEncoder().encode("OLD"));
    const context = { ...run.context, stdin: { async *[Symbol.asyncIterator]() { yield new Uint8Array([1]); throw failure; } } };
    assert.equal((await createSpongeCommand().execute(context)).exitCode, 1);
    assert.equal(run.stderr(), `failed to read from stdin: ${reason}\n`);
    assert.equal(run.stdout(), "");
    assert.equal(new TextDecoder().decode(await readFuseFile(run.backing, "/output")), "OLD");
  });
}

for (const failure of [new FsError("EPIPE"), Object.assign(new Error("sink failed"), { code: "EPIPE" })]) {
  test(`sponge converts stdout ${failure.name} to an output-write diagnostic`, async () => {
    const run = fixture([]);
    const context = { ...run.context, stdout: { async write() { throw failure; } } };
    assert.equal((await createSpongeCommand().execute(context)).exitCode, 1);
    assert.equal(run.stderr(), "error writing buffer to output file: Broken pipe\n");
  });
}

test("sponge reports destination write failures after opening the output", async () => {
  const run = fixture();
  delete run.context.fs.publish;
  run.context.fs.write = async () => { throw new FsError("ENOSPC"); };
  assert.equal((await createSpongeCommand().execute(run.context)).exitCode, 1);
  assert.equal(run.stderr(), "error writing buffer to output file: No space left on device\n");
  assert.equal(run.stdout(), "");
});

test("sponge preserves public limit diagnostics", async () => {
  const run = fixture();
  assert.equal((await createSpongeCommand({ maxBufferedBytes: 2 }).execute(run.context)).exitCode, 1);
  assert.equal(run.stderr(), "sponge: input exceeds maximum buffered size of 2 bytes\n");
});

for (const args of [[], ["output"]]) {
  test(`sponge identifies a spill replay read failure with args ${args.join(" ")}`, async () => {
    const run = fixture(args);
    await writeFuseFile(run.backing, "/output", new TextEncoder().encode("OLD"));
    run.context.fs.read = async () => { throw new FsError("EIO"); };
    const result = await createSpongeCommand().execute({ ...run.context,
      memoryBudget: { reserve() { return () => {}; } },
      stdin: toByteSource(new Uint8Array(40000)),
    });
    assert.equal(result.exitCode, 1);
    assert.equal(run.stderr(), "read file: Input/output error\n");
    assert.equal(run.stdout(), "");
    assert.equal(new TextDecoder().decode(await readFuseFile(run.backing, "/output")), "OLD");
  });
}
