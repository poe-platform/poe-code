import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { linkFusePath, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { parseArguments } from "./arguments.js";
import { createExiftoolArguments } from "./sdk.js";
import { Resources } from "./resources.js";
import { inspectPng } from "./png.js";

// ExifTool 13.59: -P/-preserve retain FileModifyDate on writes; -p is a template.
const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b744558745469746c650048656c6c6fcdcfc0cf0000000a74455874417574686f72004164619d950bf40000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex");
const mtimeNs = 1600000000123456789n;
async function invoke(args: readonly string[], options?: ExiftoolCommandOptions, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", png);
  await setattrFusePath(fs, "/a.png", { mtimeNs });
  await linkFusePath(fs, "/a.png", "/alias.png");
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, fs };
}

test("preserve flags never consume the next assignment or operand", () => {
  const limits = new Resources({ signal: new AbortController().signal }).limits;
  for (const flag of ["-P", "-preserve", "-PRESERVE"]) {
    const invocation = parseArguments([flag, "-Title=New", "a.png"], limits);
    assert.deepEqual(invocation.assignments, [{ name: "Title", operation: "set", value: "New" }]);
    assert.deepEqual(invocation.files, ["a.png"]);
    assert.equal(invocation.template, undefined);
    assert.deepEqual(parseArguments([flag, "a.png"], limits).files, ["a.png"]);
  }
});

test("preserved edits retain exact mtime across backup, replacement and in-place writes", async () => {
  for (const flags of [["-P"], ["-preserve", "-overwrite_original"], ["-P", "-overwrite_original_in_place"]]) {
    const result = await invoke([...flags, "-Title=New", "a.png"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "    1 image files updated\n");
    assert.equal(result.stderr, "");
    assert.equal((await statFusePath(result.fs, "/a.png")).mtimeNs, mtimeNs);
    const edited = await readFuseFile(result.fs, "/a.png");
    assert.equal(inspectPng(edited, { signal: new AbortController().signal }).tags.find(tag => tag.name === "Title")?.value, "New");
    assert.deepEqual(await readFuseFile(result.fs, "/alias.png"), flags.includes("-overwrite_original_in_place") ? edited : new Uint8Array(png));
    if (flags.length === 1) assert.deepEqual(await readFuseFile(result.fs, "/a.png_original"), new Uint8Array(png));
  }
  const normal = await invoke(["-Title=New", "a.png"]);
  assert.equal(normal.exitCode, 0, normal.stderr);
  assert.notEqual((await statFusePath(normal.fs, "/a.png")).mtimeNs, mtimeNs);
});

test("preserve applies to output files and the SDK uses the same write path", async () => {
  const { args } = createExiftoolArguments({ files: ["a.png"], preserve: true, destination: "new.png", assignments: [{ name: "Title", operation: "set", value: "New" }] }, { signal: new AbortController().signal });
  const result = await invoke(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(result.fs, "/new.png")).mtimeNs, mtimeNs);
  assert.deepEqual(await readFuseFile(result.fs, "/a.png"), new Uint8Array(png));
});

test("lowercase print templates stay literal and preserve writes bypass the byte-only shortcut", async () => {
  const args = ["-p", "-Title=New", "a.png"];
  const result = await invoke(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "-Title=New\n");
  assert.deepEqual(await readFuseFile(result.fs, "/a.png"), new Uint8Array(png));
  assert.equal(evalSyncExiftool(undefined, args, () => png), result.stdout);
  assert.equal(evalSyncExiftool(undefined, ["-P", "-Title=New", "a.png"], () => png, () => assert.fail("timestamp writes need the VFS")), undefined);
});

test("preserve keeps argument and resource limits and cancellation", async () => {
  const args = ["-P", "-Title=New", "a.png"];
  const limited = await invoke(args, { limits: { maxArguments: 2 } });
  assert.equal(limited.exitCode, 1);
  assert.match(limited.stderr, /argument count exceeded/);
  for (const limits of [{ maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(args, { limits }), /(?:budget|bytes) exceeded/);
  }
  const reason = new Error("cancel preserved edit");
  await assert.rejects(invoke(args, undefined, AbortSignal.abort(reason)), error => error === reason);
});
