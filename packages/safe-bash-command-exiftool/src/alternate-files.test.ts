import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import recorded from "./fixtures/alternate-files.json" with { type: "json" };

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
        stdin: (async function* () { yield assert.fail("alternate files must not consume stdin"); })(),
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

test("alternate-file SDK options preserve both files and selector order", async () => {
  const { args } = createExiftoolArguments({
    files: ["image.jpg"], file1: "other.jpg", file2: "%f.jpg", groupFamily: 8, duplicates: true,
    tags: ["ISO", "File1:ISO", "File2:ISO", "Artist", "File1:Artist"],
  }, { signal });
  const result = await invoke(args);
  assert.equal(result.error, undefined);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, recorded.cases.find(entry => entry.name === "both")!.stdout);
});

test("alternate reads share the primary input budget and admit each file before reading", async () => {
  const primary = files.get("image.jpg")!.length;
  const total = primary + files.get("other.jpg")!.length;
  const args = recorded.cases[0]!.args;
  const exact = await invoke(args, { limits: { maxInputBytes: total } });
  assert.equal(exact.error, undefined);
  assert.equal(exact.bytesRead, total);
  const bounded = await invoke(args, { limits: { maxInputBytes: total - 1 } });
  assert.match(String(bounded.error), /input budget exceeded/);
  assert.equal(bounded.bytesRead, primary);
  assert.equal(bounded.stdout, "");
  const sameFile = await invoke(recorded.cases[1]!.args, { limits: { maxInputBytes: primary * 2 - 1 } });
  assert.match(String(sameFile.error), /input budget exceeded/);
  assert.equal(sameFile.bytesRead, primary);
  const fileCount = await invoke(args, { limits: { maxFiles: 1 } });
  assert.equal(fileCount.exitCode, 1);
  assert.match(fileCount.stderr, /file count exceeded/);
  assert.equal(fileCount.bytesRead, 0);
  for (const limit of ["maxWork", "maxRetainedBytes", "maxDecodedBytes"] as const) {
    const result = await invoke(args, { limits: { [limit]: 1 } });
    assert.match(String(result.error), /budget exceeded/);
    assert.equal(result.bytesRead, 0);
  }
  const reason = new Error("cancel alternate extraction");
  assert.equal((await invoke(args, undefined, undefined, AbortSignal.abort(reason))).error, reason);
});

test("family 8 output charges exact UTF-8 bytes including headings and diagnostics", async () => {
  const names = ["café水.jpg", "other.jpg"];
  const args = ["-file1", "other.jpg", "-G8", "-a", "-File1:Artist", "-ISO", names[0]!, names[0]!];
  const row = "[File1]         Artist                          : Green\n[]              ISO                             : 100\n";
  const stdout = ("======== café水.jpg\n" + row).repeat(2) + "    2 image files read\n";
  const exact = await invoke(args, { limits: { maxOutputBytes: Buffer.byteLength(stdout) } }, names);
  assert.equal(exact.error, undefined);
  assert.equal(exact.stdout, stdout);
  const bounded = await invoke(args, { limits: { maxOutputBytes: Buffer.byteLength(stdout) - 1 } }, names);
  assert.match(String(bounded.error), /output budget exceeded/);
  const missingArgs = ["-file1", "other.jpg", "-G8", "-ISO", "absent水.jpg"];
  const stderr = "Error: File not found - absent水.jpg\n";
  const diagnostic = await invoke(missingArgs, { limits: { maxOutputBytes: Buffer.byteLength(stderr) } });
  assert.equal(diagnostic.error, undefined);
  assert.equal(diagnostic.exitCode, 1);
  assert.equal(diagnostic.stderr, stderr);
  assert.equal(diagnostic.bytesRead, 0);
  const refused = await invoke(missingArgs, { limits: { maxOutputBytes: Buffer.byteLength(stderr) - 1 } });
  assert.match(String(refused.error), /output budget exceeded/);
  assert.equal(refused.stderr, "");
});

test("alternate files reject unsupported writes, modes, repeated sources and stdin before reading", async () => {
  for (const args of [
    ["-file1"], ["-file2", "-", "image.jpg"],
    ["-file1", "other.jpg", "-file1", "image.jpg", "image.jpg"],
    ["-file1", "other.jpg", "-Artist=Changed", "image.jpg"],
    ["-file2", "other.jpg", "-o", "new.jpg", "image.jpg"],
    ["-file1", "other.jpg", "-j", "image.jpg"],
    ["-G8", "-csv", "image.jpg"],
  ]) {
    const result = await invoke(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.bytesRead, 0);
  }
});

for (const { name, args, exitCode, stdout, stderr } of recorded.cases) {
  test(`${recorded.reference}: ${name}`, async () => {
    const result = await invoke(args);
    assert.equal(result.error, undefined);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode, stdout, stderr });
    const alternate = args.includes("other.jpg") ? files.get("other.jpg")!.length : 0;
    const formatted = args.includes("%f.jpg") ? files.get("image.jpg")!.length : 0;
    assert.equal(result.bytesRead, files.get("image.jpg")!.length + alternate + formatted);
  });
}
