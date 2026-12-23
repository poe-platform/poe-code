import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";

const recorded = JSON.parse(await readFile(new URL("./fixtures/jpeg-fast.json", import.meta.url), "utf8"));
const files = Object.entries(recorded.files as Record<string, string>).map(([name, hex]) => [name, new Uint8Array(Buffer.from(hex, "hex"))] as const);
const signal = new AbortController().signal;

async function invoke(args: readonly string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, options?: ExiftoolCommandOptions, executionSignal = signal) {
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal: executionSignal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("JPEG fast modes match recorded EXIF ISO output without changing any input", async () => {
  for (const row of recorded.cases) {
    const fs = createMemoryFuseFileSystem();
    for (const [name, bytes] of files) await writeFuseFile(fs, "/" + name, bytes);
    assert.deepEqual(await invoke(row.args, fs), row.expected);
    assert.equal(evalSyncExiftool(undefined, row.args, name => files.find(([file]) => file === name)?.[1]), row.expected.stdout);
    for (const [name, bytes] of files) assert.deepEqual(await readFuseFile(fs, "/" + name), bytes);
    assert.equal((await readFuseDirectory(fs, "/")).length, files.length);
  }
});

test("SDK JPEG fast levels preserve EXIF ISO across multiple files", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [name, bytes] of files) await writeFuseFile(fs, "/" + name, bytes);
  for (const fast of [1, 2] as const) {
    const { args } = createExiftoolArguments({ files: ["image.jpg", "other.jpg"], tags: ["ISO"], style: "values", quiet: 1, fast }, { signal });
    assert.deepEqual(await invoke(args, fs), { exitCode: 0, stdout: "100\n200\n", stderr: "" });
  }
});

test("JPEG fast modes retain work, memory and output limits before publication", async () => {
  for (const row of recorded.cases) {
    const fs = createMemoryFuseFileSystem();
    for (const [name, bytes] of files) await writeFuseFile(fs, "/" + name, bytes);
    for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
      let published = false;
      await assert.rejects(async () => createExiftoolCommand({ limits }).execute({ command: "exiftool", args: row.args, fs, cwd: "/", env: {}, signal,
        stdin: (async function* () {})(),
        stdout: { async write() { published = true; } }, stderr: { async write() { published = true; } },
      }), /budget exceeded|output bytes exceeded/);
      assert.equal(published, false);
    }
    for (const [name, bytes] of files) assert.deepEqual(await readFuseFile(fs, "/" + name), bytes);
  }
});

test("JPEG fast modes honor cancellation between files", async () => {
  for (const row of recorded.cases) {
    const fs = createMemoryFuseFileSystem();
    for (const [name, bytes] of files) await writeFuseFile(fs, "/" + name, bytes);
    const controller = new AbortController(), reason = new Error("cancel between JPEG files");
    const lookup = fs.lookup.bind(fs);
    fs.lookup = async (...args) => { assert.notEqual(args[1], "other.jpg"); return lookup(...args); };
    let stdout = "";
    await assert.rejects(async () => createExiftoolCommand().execute({ command: "exiftool", args: ["-q", ...row.args, "other.jpg"], fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); controller.abort(reason); } },
      stderr: { async write() {} },
    }), error => error === reason);
    assert.equal(stdout, "100\n");
  }
});
