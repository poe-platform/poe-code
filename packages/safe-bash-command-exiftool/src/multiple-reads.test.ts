import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import recorded from "./fixtures/multiple-reads.json" with { type: "json" };

const files = new Map(Object.entries(recorded.files).map(([name, hex]) => [name, Buffer.from(hex, "hex")]));

async function invoke(args: readonly string[], options?: ExiftoolCommandOptions, names = [...files.keys()]) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", bytesRead = 0;
  try {
    for (const [index, bytes] of [...files.values()].entries()) await writeFuseFile(fs, "/" + names[index], bytes);
    const read = fs.read.bind(fs);
    fs.read = async (...args) => { const bytes = await read(...args); bytesRead += bytes.length; return bytes; };
    const run = createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    let exitCode: number | undefined, error: unknown;
    try { ({ exitCode } = await run); } catch (reason) { error = reason; }
    const consumed = bytesRead;
    for (const [index, bytes] of [...files.values()].entries()) assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + names[index])), bytes);
    return { exitCode, stdout, stderr, error, bytesRead: consumed };
  } finally { await fs.destroy(); }
}

for (const { name, args, exitCode, stdout, stderr } of recorded.cases) {
  test(`multiple JPEG reads match recorded ${recorded.reference}: ${name}`, async () => {
    const result = await invoke(args);
    assert.equal(result.error, undefined);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode, stdout, stderr });
    // CSV needs stderr, so the string-only shortcut must defer to execute.
    assert.equal(evalSyncExiftool(undefined, args, file => files.get(file)), name === "twoCSV" ? undefined : stdout);
  });
}

test("quiet multi-file reads suppress headings and the count in both paths", async () => {
  const args = ["-q", "-s3", "-ISO", "other.jpg", "image.jpg"];
  const result = await invoke(args);
  assert.equal(result.error, undefined);
  assert.equal(result.stdout, "200\n100\n");
  assert.equal(result.stderr, "");
  assert.equal(evalSyncExiftool(undefined, args, file => files.get(file)), result.stdout);
});

test("headings and the read count consume exact cumulative UTF-8 output bytes", async () => {
  const names = ["café.jpg", "水.jpg"];
  const args = ["-s3", "-ISO", ...names];
  const lines = ["======== café.jpg\n", "100\n", "======== 水.jpg\n", "200\n", "    2 image files read\n"];
  let prefix = "";
  for (const line of lines) {
    const limit = Buffer.byteLength(prefix + line);
    const result = await invoke(args, { limits: { maxOutputBytes: limit - 1 } }, names);
    assert.match(String(result.error), /output.*exceeded/);
    assert.equal(result.stdout, prefix);
    assert.equal(result.stderr, "");
    prefix += line;
  }
  const result = await invoke(args, { limits: { maxOutputBytes: Buffer.byteLength(prefix) } }, names);
  assert.equal(result.error, undefined);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, prefix);
});

test("multiple reads retain cumulative input, work and memory limits", async () => {
  const args = ["-ISO", "image.jpg", "other.jpg"];
  const bytes = [...files.values()].reduce((sum, file) => sum + file.length, 0);
  const full = await invoke(args, { limits: { maxInputBytes: bytes } });
  assert.equal(full.error, undefined);
  assert.equal(full.bytesRead, bytes);
  const bounded = await invoke(args, { limits: { maxInputBytes: bytes - 1 } });
  assert.match(String(bounded.error), /input.*exceeded/);
  assert.equal(bounded.bytesRead, files.get("image.jpg")!.length);
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxDecodedBytes: 1 }]) {
    const result = await invoke(args, { limits });
    assert.match(String(result.error), /budget exceeded/);
    assert.equal(result.bytesRead, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  }
});

test("diagnostics share the output quota with headings and the successful read count", async () => {
  const args = ["-s3", "-ISO", "image.jpg", "missing水.jpg"];
  const normal = await invoke(args);
  assert.equal(normal.error, undefined);
  assert.equal(normal.exitCode, 1);
  assert.equal(normal.stdout, "======== image.jpg\n100\n    1 image files read\n");
  assert.equal(normal.stderr, "Error: File not found - missing水.jpg\n");
  const size = Buffer.byteLength(normal.stdout + normal.stderr);
  const exact = await invoke(args, { limits: { maxOutputBytes: size } });
  assert.equal(exact.error, undefined);
  assert.equal(exact.stdout, normal.stdout);
  assert.equal(exact.stderr, normal.stderr);
  const short = await invoke(args, { limits: { maxOutputBytes: size - 1 } });
  assert.match(String(short.error), /output.*exceeded/);
  assert.equal(short.stdout, "======== image.jpg\n100\n");
  assert.equal(short.stderr, normal.stderr);
});
