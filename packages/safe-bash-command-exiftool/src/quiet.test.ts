import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectPng } from "./png.js";

// ExifTool 13.59: -q suppresses informational output; repeated -q also
// suppresses warnings, but neither metadata output nor errors.
const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b744558745469746c650048656c6c6fcdcfc0cf0000000a74455874417574686f72004164619d950bf40000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex");
async function invoke(args: readonly string[], options?: ExiftoolCommandOptions, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", png);
  await writeFuseFile(fs, "/b.png", png);
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, fs };
}

test("quiet writes retain edits and backups while suppressing summaries", async () => {
  for (const flags of [[], ["-q"], ["-quiet"], ["-q", "-q"]]) {
    const result = await invoke([...flags, "-Title=New", "a.png"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, flags.length ? "" : "    1 image files updated\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(result.fs, "/a.png_original")), png);
    const edited = await readFuseFile(result.fs, "/a.png");
    assert.equal(inspectPng(edited, { signal: new AbortController().signal }).tags.find(tag => tag.name === "Title")?.value, "New");
  }
});

test("quiet CSV keeps metadata but suppresses the multi-file read count", async () => {
  const normal = await invoke(["-csv", "-Title", "a.png", "b.png"]);
  assert.equal(normal.stderr, "    2 image files read\n");
  const quiet = await invoke(["-q", "-csv", "-Title", "a.png", "b.png"]);
  assert.equal(quiet.exitCode, 0, quiet.stderr);
  assert.equal(quiet.stdout, normal.stdout);
  assert.equal(quiet.stderr, "");
});

test("one quiet keeps warnings and two quiets suppress warnings without losing valid edits", async () => {
  for (const flags of [["-q"], ["-quiet", "-q"]]) {
    const result = await invoke([...flags, "-Orientation=invalid", "-Title=New", "a.png"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, flags.length === 1 ? "Warning: Can't convert IFD0:Orientation (not in PrintConv)\n" : "");
    assert.equal(inspectPng(await readFuseFile(result.fs, "/a.png"), { signal: new AbortController().signal }).tags.find(tag => tag.name === "Title")?.value, "New");
  }
});

test("quiet warning-only invocations preserve failure status and leave files unchanged", async () => {
  for (const assignment of ["-Orientation=invalid", "-Title+=invalid"]) {
    const result = await invoke(["-q", "-q", assignment, "a.png"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(result.fs, "/a.png")), png);
  }
});

test("quiet never suppresses missing-file or option errors", async () => {
  for (const args of [["missing.png"], ["-unsupported", "a.png"]]) {
    const result = await invoke(["-q", "-q", ...args]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^Error:/);
    assert.ok(result.stderr.includes(args[0] === "missing.png" ? "File not found - missing.png" : "-unsupported"), result.stderr);
    assert.equal(result.stdout, "");
  }
});

test("quiet SDK and synchronous writes preserve the same policy", async () => {
  const { args } = createExiftoolArguments({ files: ["a.png"], quiet: 2, assignments: [{ name: "Title", operation: "set", value: "New" }] }, { signal: new AbortController().signal });
  const result = await invoke(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  const files = new Map<string, Uint8Array>([["a.png", png]]);
  assert.equal(evalSyncExiftool(undefined, args, path => files.get(path), (path, bytes) => { files.set(path, bytes); return true; }), "");
  assert.deepEqual(Buffer.from(files.get("a.png_original")!), png);
  assert.deepEqual(files.get("a.png"), await readFuseFile(result.fs, "/a.png"));
});

test("quiet skips summary allocation but retains data output budgets and cancellation", async () => {
  const args = ["-q", "-q", "-Title=New", "a.png"];
  const normal = await invoke(args);
  // PNG construction and publication each charge the edited bytes; the backup is charged once.
  const writtenBytes = png.length + 2 * (await readFuseFile(normal.fs, "/a.png")).length;
  assert.equal((await invoke(args, { limits: { maxOutputBytes: writtenBytes } })).exitCode, 0);
  await assert.rejects(invoke(args.slice(2), { limits: { maxOutputBytes: writtenBytes } }), /budget exceeded/);
  for (const limits of [{ maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(args, { limits }), /(?:budget|bytes) exceeded/);
  }
  const reason = new Error("cancel quiet write");
  await assert.rejects(invoke(args, undefined, AbortSignal.abort(reason)), error => error === reason);
});


test("quiet text reads keep selected values in both execution paths", async () => {
  const args = ["-q", "-q", "-s3", "-Title", "a.png"];
  const result = await invoke(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Hello\n");
  assert.equal(result.stderr, "");
  assert.equal(evalSyncExiftool(undefined, args, () => png), result.stdout);
});

test("suppressed warnings consume no output budget and SDK quiet levels are bounded", async () => {
  const result = await invoke(["-q", "-q", "-Orientation=invalid", "a.png"], { limits: { maxOutputBytes: 0 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "");
  assert.throws(() => createExiftoolArguments({ files: ["a.png"], quiet: 3 as 2 }, { signal: new AbortController().signal }), /quiet level/);
});
