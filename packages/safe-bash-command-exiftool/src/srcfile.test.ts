import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import recorded from "./fixtures/srcfile.json" with { type: "json" };

const files = new Map(Object.entries(recorded.files).map(([name, hex]) => [name, Buffer.from(hex, "hex")]));
const signal = new AbortController().signal;

async function invoke(args: readonly string[], options?: ExiftoolCommandOptions, names = [...files.keys()], executionSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", bytesRead = 0;
  try {
    for (const [index, bytes] of [...files.values()].entries()) await writeFuseFile(fs, "/" + names[index], bytes);
    const read = fs.read.bind(fs);
    fs.read = async (...args) => { const bytes = await read(...args); bytesRead += bytes.length; return bytes; };
    let exitCode: number | undefined, error: unknown;
    try {
      ({ exitCode } = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal: executionSignal,
        stdin: (async function* () { yield assert.fail("srcfile must not consume stdin"); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      }));
    } catch (reason) { error = reason; }
    const readBytes = bytesRead;
    for (const [index, bytes] of [...files.values()].entries()) assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + names[index])), bytes);
    assert.equal((await readFuseDirectory(fs, "/")).length, names.length);
    return { exitCode, stdout, stderr, error, bytesRead: readBytes };
  } finally { await fs.destroy(); }
}

for (const { name, args, exitCode, stdout, stderr } of recorded.cases) {
  test(`${recorded.reference}: ${name}`, async () => {
    const result = await invoke(args);
    assert.equal(result.error, undefined);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode, stdout, stderr });
    const source = name === "srcfile" ? "other.jpg" : "image.jpg";
    assert.equal(result.bytesRead, files.get(source)!.length);
    const reads: string[] = [];
    assert.equal(evalSyncExiftool(undefined, args, file => { reads.push(file); return files.get(file); }), stdout);
    assert.deepEqual(reads, [source]);
  });
}

test("srcfile resolves from the operand without reading or requiring that operand", async () => {
  for (const operand of ["missing.raw", "-", "./image.raw"]) {
    const args = ["-srcfile", "other.jpg", "-ISO", "-Artist", operand];
    const result = await invoke(args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, recorded.cases[0]!.stdout);
    assert.equal(result.bytesRead, files.get("other.jpg")!.length);
  }
});

test("srcfile SDK shares literal and filename-format extraction", async () => {
  for (const sourceFile of ["other.jpg", "%f.jpg"]) {
    const { args } = createExiftoolArguments({ files: ["image.jpg"], sourceFile, tags: ["ISO", "Artist"] }, { signal });
    assert.equal((await invoke(args)).stdout, recorded.cases[sourceFile === "other.jpg" ? 0 : 1]!.stdout);
  }
});

test("srcfile charges selected input before reading and retains execution limits", async () => {
  const args = recorded.cases[0]!.args;
  const size = files.get("other.jpg")!.length;
  const exact = await invoke(args, { limits: { maxInputBytes: size } });
  assert.equal(exact.error, undefined);
  assert.equal(exact.bytesRead, size);
  const bounded = await invoke(args, { limits: { maxInputBytes: size - 1 } });
  assert.match(String(bounded.error), /input.*exceeded/);
  assert.equal(bounded.bytesRead, 0);
  for (const limit of ["maxWork", "maxRetainedBytes", "maxDecodedBytes"] as const) {
    const result = await invoke(args, { limits: { [limit]: 1 } });
    assert.match(String(result.error), /budget exceeded/);
    assert.equal(result.bytesRead, 0);
  }
  const reason = new Error("cancel source extraction");
  assert.equal((await invoke(args, undefined, undefined, AbortSignal.abort(reason))).error, reason);
});

test("srcfile headings and diagnostics name the selected source and charge exact UTF-8", async () => {
  const names = ["image.jpg", "café水.jpg"];
  const args = ["-srcfile", names[1]!, "-s3", "-ISO", "a.raw", "b.raw"];
  const stdout = "======== café水.jpg\n200\n======== café水.jpg\n200\n    2 image files read\n";
  const exact = await invoke(args, { limits: { maxOutputBytes: Buffer.byteLength(stdout) } }, names);
  assert.equal(exact.error, undefined);
  assert.equal(exact.stdout, stdout);
  assert.equal(exact.bytesRead, files.get("other.jpg")!.length * 2);
  const input = await invoke(args, { limits: { maxInputBytes: files.get("other.jpg")!.length * 2 - 1 } }, names);
  assert.match(String(input.error), /input.*exceeded/);
  assert.equal(input.bytesRead, files.get("other.jpg")!.length);
  assert.match(String((await invoke(args, { limits: { maxOutputBytes: Buffer.byteLength(stdout) - 1 } }, names)).error), /output.*exceeded/);
  const missingArgs = ["-srcfile", "absent水.jpg", "-ISO", "image.jpg"];
  const stderr = "Error: File not found - absent水.jpg\n";
  const missing = await invoke(missingArgs, { limits: { maxOutputBytes: Buffer.byteLength(stderr) } });
  assert.equal(missing.error, undefined);
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stderr, stderr);
  assert.equal(missing.bytesRead, 0);
  const diagnostic = await invoke(missingArgs, { limits: { maxOutputBytes: Buffer.byteLength(stderr) - 1 } });
  assert.match(String(diagnostic.error), /output.*exceeded/);
  assert.equal(diagnostic.stderr, "");
});

test("srcfile rejects missing values, stdin sources, repeated sources and writes before reading", async () => {
  for (const args of [
    ["-srcfile"], ["-srcfile", "-", "image.jpg"],
    ["-srcfile", "%f", "--", "-.raw"],
    ["-srcfile", "other.jpg", "-srcfile", "image.jpg", "image.jpg"],
    ["-srcfile", "other.jpg", "-Artist=Changed", "image.jpg"],
    ["-srcfile", "other.jpg", "-o", "new.jpg", "image.jpg"],
  ]) {
    const result = await invoke(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.bytesRead, 0);
  }
});
