import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import reference from "./fixtures/user-param.json" with { type: "json" };

const files = new Map(Object.entries(reference.files).map(([name, hex]) => [name, Buffer.from(hex, "hex")]));
async function invocation(args: readonly string[], options?: ExiftoolCommandOptions, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, bytes] of files) await writeFuseFile(fs, "/" + name, bytes);
  let stdout = "", stderr = "";
  return {
    get stdout() { return stdout; },
    get stderr() { return stderr; },
    async run() {
      try {
        const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        return { ...result, stdout, stderr };
      } finally {
        for (const [name, bytes] of files) assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), bytes);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [...files.keys()].sort());
        await fs.destroy();
      }
    },
  };
}

test("literal user parameters and the default value match recorded ExifTool 13.59", async () => {
  for (const { name, args, ...expected } of reference.cases) {
    assert.deepEqual(await (await invocation(args)).run(), expected, name);
    assert.equal(evalSyncExiftool(undefined, args, file => files.get(file)), expected.stdout, name);
  }
});

test("user parameters remain literal, case insensitive and invocation local", async () => {
  const args = ["-p", "${Name}|$FLAG|$Empty|$FileName", "-USERPARAM", "name=old", "-userParam", "NAME=$FileName=literal", "-userParam", "Flag", "-userParam", "Empty=", "image.jpg"];
  assert.deepEqual(await (await invocation(args)).run(), { exitCode: 0, stdout: "$FileName=literal|1||image.jpg\n", stderr: "" });
  for (const template of ["$Name", "${Name;system('bad')}"]) {
    const result = await (await invocation(["-p", template, "image.jpg"])).run();
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
  }
});

test("user parameter expansion retains work, decoded, memory, output and cancellation limits", async () => {
  const args = ["-userParam", "Name=" + "é".repeat(2048), "-p", "$Name".repeat(64), "image.jpg"];
  for (const limits of [{ maxInputBytes: 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1000 }]) {
    const call = await invocation(args, { limits });
    await assert.rejects(call.run(), /(?:budget|bytes) exceeded/);
    assert.equal(call.stdout, "");
    assert.equal(call.stderr, "");
  }
  const reason = new Error("cancel parameters");
  await assert.rejects((await invocation(args, undefined, AbortSignal.abort(reason))).run(), error => error === reason);
});

test("SDK exposes literal user parameter assignments and defaults", async () => {
  const { args } = createExiftoolArguments({ files: ["image.jpg"], userParams: ["Name=Hello", "Flag"], template: "$Name $Flag" }, { signal: new AbortController().signal });
  assert.deepEqual(await (await invocation(args)).run(), { exitCode: 0, stdout: "Hello 1\n", stderr: "" });
});

test("parameter output budgets count UTF-8 expansion cumulatively across operands", async () => {
  const args = ["-userParam", "Name=é😀", "-p", "$Name$Name", "image.jpg", "image.jpg"];
  const expected = await (await invocation(args)).run();
  assert.equal(expected.exitCode, 0);
  const bytes = Buffer.byteLength(expected.stdout + expected.stderr);
  assert.deepEqual(await (await invocation(args, { limits: { maxOutputBytes: bytes } })).run(), expected);
  const short = await invocation(args, { limits: { maxOutputBytes: bytes - 1 } });
  await assert.rejects(short.run(), /output budget exceeded/);
  assert.equal(short.stdout, "é😀é😀\n");
});

test("parameter values cannot become argument-file directives and missing values fail", async () => {
  const base = reference.cases.find(value => value.name === "base")!;
  assert.deepEqual(await (await invocation(["-userParam", "-@", ...base.args])).run(), { exitCode: base.exitCode, stdout: base.stdout, stderr: base.stderr });
  const result = await (await invocation(["image.jpg", "-userParam"])).run();
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Missing argument for -userParam/);
});
