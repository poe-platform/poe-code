import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import reference from "./fixtures/long-text.json" with { type: "json" };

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

test("plain long text matches recorded ExifTool 13.59 output", async () => {
  for (const { args, ...expected } of reference.cases) {
    const call = await invocation(args);
    assert.deepEqual(await call.run(), expected, args.join(" "));
    if (expected.exitCode === 0) assert.equal(evalSyncExiftool(undefined, args, file => files.get(file)), expected.stdout, args.join(" "));
  }
});

test("SDK long text and case-insensitive alias match CLI", async () => {
  const expected = reference.cases[1]!;
  const { args } = createExiftoolArguments({ files: ["image.jpg"], tags: ["ISO", "Artist"], long: true }, { signal: new AbortController().signal });
  for (const input of [args, ["-ISO", "-Artist", "-LONG", "image.jpg"]]) {
    assert.deepEqual(await (await invocation(input)).run(), { exitCode: expected.exitCode, stdout: expected.stdout, stderr: expected.stderr });
  }
});

test("long text output budgets count labels, indentation, file headings and UTF-8 diagnostics", async () => {
  for (const record of [reference.cases[1]!, reference.cases.at(-3)!, reference.cases.at(-1)!]) {
    const bytes = Buffer.byteLength(record.stdout + record.stderr);
    const exact = await invocation(record.args, { limits: { maxOutputBytes: bytes } });
    assert.deepEqual(await exact.run(), { exitCode: record.exitCode, stdout: record.stdout, stderr: record.stderr });
    const short = await invocation(record.args, { limits: { maxOutputBytes: bytes - 1 } });
    await assert.rejects(short.run(), /output budget exceeded/);
    assert.ok(Buffer.byteLength(short.stdout + short.stderr) < bytes);
  }
});

test("long text preserves input, work and retained-data budgets and cancellation", async () => {
  const args = ["-l", "-ISO", "image.jpg", "other.jpg"];
  for (const limits of [{ maxInputBytes: 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    const call = await invocation(args, { limits });
    await assert.rejects(call.run(), /(?:budget|bytes) exceeded/);
    assert.equal(call.stdout, "");
    assert.equal(call.stderr, "");
  }
  const reason = new Error("cancel long text");
  const call = await invocation(args, undefined, AbortSignal.abort(reason));
  await assert.rejects(call.run(), error => error === reason);
});
