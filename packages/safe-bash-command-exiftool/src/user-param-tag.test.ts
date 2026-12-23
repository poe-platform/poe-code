import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { parseArguments } from "./arguments.js";
import { Resources, exiftoolLimits } from "./resources.js";
import { systemTags } from "./system-tags.js";
import reference from "./fixtures/user-param-tag.json" with { type: "json" };

async function invocation(args: readonly string[], options?: ExiftoolCommandOptions) {
  const fs = createMemoryFuseFileSystem();
  const original = Buffer.from(reference.files["image.jpg"], "hex");
  await writeFuseFile(fs, "/image.jpg", original);
  let stdout = "", stderr = "";
  return {
    get stdout() { return stdout; },
    get stderr() { return stderr; },
    async run() {
      try {
        const result = await createExiftoolCommand(options).execute({
          command: "exiftool", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        return { ...result, stdout, stderr };
      } finally {
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), original);
        assert.equal((await readFuseDirectory(fs, "/")).length, 1);
        await fs.destroy();
      }
    },
  };
}

const expected = { exitCode: reference.exitCode, stdout: reference.stdout, stderr: reference.stderr };
test("hash-suffixed user parameter matches recorded ExifTool 13.59 extraction", async () => {
  assert.deepEqual(await (await invocation(reference.args)).run(), expected);
  assert.equal(evalSyncExiftool(undefined, reference.args, () => Buffer.from(reference.files["image.jpg"], "hex")), reference.stdout);
});

test("user parameter selectors ignore case and argument order and SDK matches CLI", async () => {
  const { args } = createExiftoolArguments({ files: ["image.jpg"], userParams: ["Name#=Blue"], tags: ["Name"], style: "values" }, { signal: new AbortController().signal });
  for (const input of [args, ["-name", "-USERPARAM", "Name#=Blue", "-s3", "image.jpg"]]) {
    assert.deepEqual(await (await invocation(input)).run(), expected);
  }
});

test("user parameters are invocation-local and keep literal values", async () => {
  assert.deepEqual(await (await invocation(["-userParam", "Name#=Blue=Sky", "-s3", "-Name", "image.jpg"])).run(), { ...expected, stdout: "Blue=Sky\n" });
  const absent = await (await invocation(["-s3", "-Name", "image.jpg"])).run();
  assert.equal(absent.exitCode, 1);
  assert.equal(absent.stdout, "");
});

test("user parameter extraction admits output before emitting bytes", async () => {
  assert.deepEqual(await (await invocation(reference.args, { limits: { maxOutputBytes: 5 } })).run(), expected);
  const call = await invocation(reference.args, { limits: { maxOutputBytes: 4 } });
  await assert.rejects(call.run(), /output budget exceeded/);
  assert.equal(call.stdout, "");
  assert.equal(call.stderr, "");
});

test("user parameters preserve work and retained-memory admission", async () => {
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxDecodedBytes: 1 }]) {
    const call = await invocation(reference.args, { limits });
    await assert.rejects(call.run(), /budget exceeded/);
    assert.equal(call.stdout, "");
    assert.equal(call.stderr, "");
  }
});

test("parameter tag defaults, replacement and exclusions use invocation-local names", async () => {
  for (const [parameters, stdout] of [
    [["Flag#"], "1\n"],
    [["Flag#=old", "FLAG#=new"], "new\n"],
    [["Flag#="], "\n"],
  ] as const) {
    const args = parameters.flatMap(value => ["-userParam", value]);
    assert.deepEqual(await (await invocation([...args, "-s3", "-Flag", "image.jpg"])).run(), { ...expected, stdout });
  }
  assert.deepEqual(await (await invocation(["-x", "Name", ...reference.args])).run(), { ...expected, stdout: "" });
});

test("large parameter tags admit work and memory before encoding values", t => {
  const parsed = parseArguments(["-userParam", "Name#=" + "é".repeat(8192), "-Name", "image.jpg"], exiftoolLimits);
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  for (const limits of [{ maxWork: 1000 }, { maxRetainedBytes: 4096 }]) {
    const resources = new Resources({ signal: new AbortController().signal, ...limits });
    assert.throws(() => systemTags("image.jpg", 10, [], parsed, resources), /budget exceeded/);
  }
  assert.equal(encode.mock.callCount(), 0);
});
