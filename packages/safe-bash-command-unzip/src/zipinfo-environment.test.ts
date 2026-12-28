import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext, type FuseFileHandle, type FuseFileSystem } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { DEFAULT_ARCHIVE_LIMITS } from "safe-bash-io-engine/commands/archive/internal";
import { createUnzipCommand } from "./index.js";
import { parseArguments } from "./unzip/arguments.js";
import reference from "./fixtures/zipinfo-environment.json" with { type: "json" };

for (const fixture of reference.cases) for (const width of [1, 7, 65536]) {
  test(`ZipInfo environment ${JSON.stringify(fixture.env)} ${fixture.args.join(" ")} at ${width}-byte reads`, async () => {
    const fs = createMemoryFuseFileSystem();
    const archive = Buffer.from(reference.archive, "base64");
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/sample.zip", archive);
    let stdout = "", stderr = "", reserved = 0;
    const handles = new Set<FuseFileHandle>();
    const limited: FuseFileSystem = { ...fs,
      async open(...args) {
        const handle = await fs.open(...args);
        assert.ok(!handles.has(handle));
        handles.add(handle);
        return handle;
      },
      async release(ino, handle, options) {
        assert.ok(handles.delete(handle));
        return fs.release(ino, handle, options);
      },
      read(ino, handle, offset, length, options) {
        return fs.read(ino, handle, offset, Math.min(width, length), options);
      },
    };
    const argumentValues = createCommandArguments(fixture.args);
    const context: CommandContext = {
      command: "unzip", args: argumentValues.args, argumentValues, fs: limited, cwd: "/work", env: fixture.env,
      signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { throw new Error("listing must not read stdin"); } },
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        let released = false;
        return () => { assert.equal(released, false); released = true; reserved -= bytes; };
      } },
    };
    try {
      const result = await createUnzipCommand().execute(context);
      assert.equal(reserved, 0);
      assert.equal(handles.size, 0);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/sample.zip")), archive);
      assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["sample.zip"]);
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: reference.outputs[fixture.output], stderr: "" });
    } finally {
      await fs.destroy();
    }
  });
}

test("environment expansion preserves raw password argument indices", () => {
  for (const args of [
    ["-Z", "-P", shellValueFromBytes(Uint8Array.of(255)), "sample.zip"],
    [shellValueFromBytes(Uint8Array.of(45, 90, 80, 255)), "sample.zip"],
  ]) {
    const argumentValues = createCommandArguments(args);
    assert.throws(() => parseArguments({ args: argumentValues.args, argumentValues, env: { ZIPINFO: "-1" } }, DEFAULT_ARCHIVE_LIMITS),
      /zipinfo mode cannot be combined with extraction or test options/);
  }
  const argumentValues = createCommandArguments(["-P", shellValueFromBytes(Uint8Array.of(255)), "sample.zip"]);
  const parsed = parseArguments({ args: argumentValues.args, argumentValues, env: { UNZIP: "-q", ZIPINFO: "-1" } }, DEFAULT_ARCHIVE_LIMITS);
  assert.ok("password" in parsed);
  assert.deepEqual(parsed.password, Uint8Array.of(255));
});

test("ZipInfo environment defaults obey argument validation and byte limits", () => {
  for (const env of [{ ZIPINFO: "-1\0" }, { ZIPINFOOPT: "-1\0" }]) {
    assert.throws(() => parseArguments({ args: ["-Z", "sample.zip"], env }, DEFAULT_ARCHIVE_LIMITS), /invalid environment argument text/);
  }
  for (const env of [{ ZIPINFO: "-1" }, { ZIPINFOOPT: "-1" }]) {
    assert.throws(() => parseArguments({ args: ["-Z", "sample.zip"], env }, { ...DEFAULT_ARCHIVE_LIMITS, maxArgumentBytes: 13 }), /argument byte limit exceeded/);
  }
});
