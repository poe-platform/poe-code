import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createCommandArguments } from "safe-bash-contracts/command";
import { parseArguments } from "./arguments.js";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { exiftoolLimits } from "./resources.js";
import { fixture } from "../tests/fixtures.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAC3RFWHRUaXRsZQBIZWxsb83PwM8AAAARdEVYdERlc2NyaXB0aW9uAFdvcmxkC2fZ1QAAAAxJREFUeJxj+M/AAAADAQEAyf6S7wAAAABJRU5ErkJggg==", "base64");

async function invoke(args: string[], fs = createMemoryFuseFileSystem(), options?: ExiftoolCommandOptions, signal = new AbortController().signal) {
  const carrier = createCommandArguments(args);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args: carrier.args, argumentValues: carrier, fs, signal, cwd: "/", env: {},
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
      stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); },
    });
    return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally { for (const cleanup of cleanups) await cleanup(); }
}

test("lowercase -x consumes a selector, uppercase -X selects XML, and -- ends option parsing", () => {
  const exclusion = parseArguments(["-x", "Title", "a.png"], exiftoolLimits);
  assert.equal(exclusion.xml, false);
  assert.deepEqual(exclusion.files, ["a.png"]);
  assert.equal(parseArguments(["-X", "-Title", "a.png"], exiftoolLimits).xml, true);
  assert.deepEqual(parseArguments(["--", "-x", "Title", "-X"], exiftoolLimits).files, ["-x", "Title", "-X"]);
  assert.throws(() => parseArguments(["a.png", "-x"], exiftoolLimits), /Missing argument for -x/);
});

test("exclusions omit Title, preserve Description and read only the image once", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", png);
  const read = fs.read.bind(fs);
  let bytesRead = 0;
  fs.read = async (...args) => { const bytes = await read(...args); bytesRead += bytes.length; return bytes; };
  const result = await invoke(["-x", "Title", "a.png"], fs, { limits: { maxInputBytes: png.length } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(!result.stdout.includes("Title"));
  assert.ok(result.stdout.includes("Description                     : World\n"));
  assert.equal(bytesRead, png.length);
  const reads: string[] = [];
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-Title", "-Description", "-x", "tItLe", "a.png"], file => { reads.push(file); return png; }), "World\n");
  assert.deepEqual(reads, ["a.png"]);
});

test("exclusions preserve XML and duplicate selection and do not return missing placeholders", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", png);
  const xml = await invoke(["-X", "-Title", "a.png"], fs);
  assert.equal(xml.exitCode, 0, xml.stderr);
  assert.ok(xml.stdout.startsWith("<?xml"));
  assert.ok(xml.stdout.includes("<PNG:Title>Hello</PNG:Title>"));
  for (const [flags, expected] of [
    [["-s3"], "World\n"],
    [["-f", "-s3"], "World\n"],
    [["-T"], "World\n"],
    [["-csv"], "SourceFile,Description\na.png,World\n"],
    [["-j", "-f"], '[{\n  "SourceFile": "a.png",\n  "Description": "World"\n}]\n'],
  ] as const) {
    const result = await invoke([...flags, "-Title", "-Description", "-x", "title", "-exclude", "TITLE", "a.png"], fs);
    assert.deepEqual(result, { exitCode: 0, stdout: expected, stderr: "" });
  }
  const empty = await invoke(["-f", "-s3", "-Title", "-x", "Title", "a.png"], fs);
  assert.deepEqual(empty, { exitCode: 0, stdout: "", stderr: "" });
  await writeFuseFile(fs, "/duplicates.png", fixture("first", "second"));
  const duplicates = await invoke(["-a", "-s3", "-Title", "-x", "Description", "duplicates.png"], fs);
  assert.deepEqual(duplicates, { exitCode: 0, stdout: "first\nsecond\n", stderr: "" });
});

test("missing or option-shaped exclusions do not acquire files or expand argument files", async () => {
  const fs = createMemoryFuseFileSystem();
  fs.lookup = async () => { assert.fail("selector arguments must not access files"); };
  for (const args of [["a.png", "-x"], ["-x", "-@", "Title", "a.png"], ["-x", "--", "a.png"], ["-x", "", "a.png"]]) {
    const result = await invoke(args, fs);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Missing argument for -x|Invalid exclusion/);
  }
});

test("exclusions remain within argument, work, retained and cancellation limits", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", png);
  const args = ["-x", "Title", "a.png"];
  const count = await invoke(args, fs, { limits: { maxArguments: 2 } });
  assert.equal(count.exitCode, 1);
  assert.match(count.stderr, /argument count exceeded/);
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }]) {
    await assert.rejects(invoke(args, fs, { limits }), /budget exceeded/);
  }
  await assert.rejects(invoke(args, fs, undefined, AbortSignal.abort(new Error("cancelled"))), /cancelled/);
});


test("typed SDK excludes tags while keeping option-looking filenames literal", async () => {
  const carrier = createExiftoolArguments({ files: ["-X"], tags: ["Title", "Description"], excludedTags: ["Title"], style: "values" }, { signal: new AbortController().signal });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/-X", png);
  const result = await invoke([...carrier.args], fs);
  assert.deepEqual(result, { exitCode: 0, stdout: "World\n", stderr: "" });
});


test("argument files preserve exclusions and literal lowercase and uppercase operands", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/-x", png);
  await writeFuseFile(fs, "/-X", png);
  await writeFuseFile(fs, "/args", new TextEncoder().encode("-s3\n-x\nTitle\n-Description\n--\n-x\n-X\n"));
  const result = await invoke(["-@", "args"], fs);
  assert.deepEqual(result, { exitCode: 0, stdout: "======== -x\nWorld\n======== -X\nWorld\n    2 image files read\n", stderr: "" });
});

test("tag copying excludes Title while copying Description and preserves the backup", async () => {
  const fs = createMemoryFuseFileSystem();
  const target = fixture("original");
  await writeFuseFile(fs, "/source.png", png);
  await writeFuseFile(fs, "/target.png", target);
  const result = await invoke(["-tagsFromFile", "source.png", "-x", "Title", "target.png"], fs);
  assert.deepEqual(result, { exitCode: 0, stdout: "    1 image files updated\n", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/target.png_original"), target);
  assert.deepEqual(await invoke(["-s3", "-Title", "-Description", "target.png"], fs), { exitCode: 0, stdout: "original\nWorld\n", stderr: "" });
});
