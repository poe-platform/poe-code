import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";

const recorded = JSON.parse(await readFile(new URL("./fixtures/xmp-selection.json", import.meta.url), "utf8"));
const fixture = JSON.parse(await readFile(new URL("./fixtures/xmp-contact.json", import.meta.url), "utf8"));
const input = new Uint8Array(Buffer.from(fixture.inputHex, "hex"));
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

for (const row of recorded.cases) test(`JPEG XMP selection matches recorded ${row.name} without modifying input`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  const result = await invoke(row.args, fs);
  assert.equal(result.exitCode, row.expected.exitCode, result.stderr);
  assert.equal(result.stderr, row.expected.stderr);
  assert.deepEqual(JSON.parse(result.stdout), JSON.parse(row.expected.stdout));
  assert.deepEqual(await readFuseFile(fs, "/xmp.jpg"), input);
  await assert.rejects(readFuseFile(fs, "/xmp.jpg_original"));
});

test("structured XMP selectors share SDK and synchronous JSON rendering", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  const args = createExiftoolArguments({ files: ["xmp.jpg"], format: "json", struct: true, tags: ["XMP:all"] }, { signal }).args;
  const result = await invoke(args, fs);
  assert.equal(result.exitCode, 0, result.stderr);
  const expected = recorded.cases.find((row: { name: string }) => row.name === "rawCreator").expected.stdout;
  assert.deepEqual(JSON.parse(result.stdout), JSON.parse(expected));
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => input)!), JSON.parse(expected));
});

test("XMP selection enforces budgets before publication and cancels between files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  const args = ["-j", "-struct", "-XMP:all", "xmp.jpg"];
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(args, fs, { limits }), /budget exceeded|output bytes exceeded/);
  }
  const controller = new AbortController(), reason = new Error("cancel between XMP files");
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { const result = await read(...args); controller.abort(reason); return result; };
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => { assert.notEqual(args[1], "second.jpg"); return lookup(...args); };
  await assert.rejects(invoke([...args, "second.jpg"], fs, undefined, controller.signal), error => error === reason);
});

test("XMP packet extraction remains explicit and group exclusions retain list values", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  const result = await invoke(["-j", "-XMP:all", "-x", "XMP:Creator*", "xmp.jpg"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "xmp.jpg", XMPToolkit: "Image::ExifTool 13.59", Subject: ["Sky", "Sea"] }]);
  const packet = await invoke(["-b", "-XMP", "xmp.jpg"], fs);
  assert.equal(packet.exitCode, 0, packet.stderr);
  assert.ok(packet.stdout.includes("<Iptc4xmpCore:CreatorContactInfo"));
});
