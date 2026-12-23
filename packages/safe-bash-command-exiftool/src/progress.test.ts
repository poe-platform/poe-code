import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import reference from "./fixtures/progress.json" with { type: "json" };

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
      }
    },
  };
}

test("progress headings match recorded ExifTool 13.59 output including repeated operands", async () => {
  for (const { args, ...expected } of reference.cases) {
    assert.deepEqual(await (await invocation(args)).run(), expected);
    assert.equal(evalSyncExiftool(undefined, args, file => files.get(file)), expected.stdout);
  }
});

test("progress charges headings, summaries and UTF-8 diagnostics against the output limit", async () => {
  for (const args of [reference.cases[1]!.args, ["-progress", "-ISO", "missing-é.jpg", "image.jpg"]]) {
    const expected = await (await invocation(args)).run();
    const bytes = Buffer.byteLength(expected.stdout + expected.stderr);
    assert.deepEqual(await (await invocation(args, { limits: { maxOutputBytes: bytes } })).run(), expected);
    const short = await invocation(args, { limits: { maxOutputBytes: bytes - 1 } });
    await assert.rejects(short.run(), /output budget exceeded/);
    assert.ok(Buffer.byteLength(short.stdout + short.stderr) < bytes);
  }
});

test("progress retains input, work, memory and cancellation limits without modifying files", async () => {
  const args = reference.cases[0]!.args;
  for (const limits of [{ maxInputBytes: 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    const call = await invocation(args, { limits });
    await assert.rejects(call.run(), /(?:budget|bytes) exceeded/);
    assert.equal(call.stdout, "");
    assert.equal(call.stderr, "");
  }
  const reason = new Error("cancel progress");
  await assert.rejects((await invocation(args, undefined, AbortSignal.abort(reason))).run(), error => error === reason);
});

test("SDK progress and case-insensitive CLI option preserve operand order", async () => {
  const { args } = createExiftoolArguments({ files: ["other.jpg", "image.jpg"], tags: ["ISO", "Artist"], progress: true }, { signal: new AbortController().signal });
  const { args: ignoredArgs, ...expected } = reference.cases[0]!;
  for (const input of [args, ["-PROGRESS", "other.jpg", "-ISO", "-Artist", "image.jpg"]]) {
    assert.deepEqual(await (await invocation(input)).run(), expected);
  }
});

test("progress numbers operand positions after a missing file and charges repeated reads", async () => {
  const missing = await (await invocation(["-progress", "-ISO", "missing-é.jpg", "image.jpg"])).run();
  assert.equal(missing.exitCode, 1);
  assert.ok(missing.stdout.startsWith("======== image.jpg [2/2]\n"));
  assert.equal(missing.stderr, "Error: File not found - missing-é.jpg\n");
  const args = reference.cases[1]!.args;
  const bytes = files.get("other.jpg")!.length * 2 + files.get("image.jpg")!.length;
  assert.equal((await (await invocation(args, { limits: { maxInputBytes: bytes } })).run()).exitCode, 0);
  const short = await invocation(args, { limits: { maxInputBytes: bytes - 1 } });
  await assert.rejects(short.run(), /input budget exceeded/);
  assert.ok(short.stdout.includes("[2/3]"));
  assert.ok(!short.stdout.includes("[3/3]"));
});
