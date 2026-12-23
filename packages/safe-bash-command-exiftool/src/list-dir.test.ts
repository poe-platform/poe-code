import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import recorded from "./fixtures/list-dir.json" with { type: "json" };

const signal = new AbortController().signal;
async function setup(args: readonly string[] = recorded.args, options?: ExiftoolCommandOptions, executionSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/album", { recursive: true });
  for (const [name, hex] of Object.entries(recorded.files)) await writeFuseFile(fs, "/work/" + name, Buffer.from(hex, "hex"));
  let stdout = "", stderr = "";
  return { fs, get stdout() { return stdout; }, get stderr() { return stderr; },
    async run() {
      const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/work", env: {}, signal: executionSignal,
        stdin: { [Symbol.asyncIterator]() { throw new Error("Unexpected stdin read"); } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      return { ...result, stdout, stderr };
    },
  };
}

test("-list_dir matches the recorded directory FileName without reading children", async () => {
  const invocation = await setup(recorded.args, { limits: { maxInputBytes: 0 } });
  const open = invocation.fs.open.bind(invocation.fs);
  invocation.fs.open = async () => { throw new Error("Unexpected file read"); };
  const lookup = invocation.fs.lookup.bind(invocation.fs);
  invocation.fs.lookup = async (...args) => { assert.notEqual(args[1], "image.jpg"); return lookup(...args); };
  assert.deepEqual(await invocation.run(), recorded.expected);
  invocation.fs.open = open;
  invocation.fs.lookup = lookup;
  for (const [name, hex] of Object.entries(recorded.files)) assert.equal(Buffer.from(await readFuseFile(invocation.fs, "/work/" + name)).toString("hex"), hex);
});

test("directory operands resolve relative to cwd and never imply recursive traversal", async () => {
  for (const operand of ["album/", "/work/album", "./album", "album/../album"]) {
    const invocation = await setup(["-LIST_DIR", "-s3", "-FileName", operand]);
    assert.deepEqual(await invocation.run(), recorded.expected);
  }
  const files = await setup(["-list_dir", "-s3", "-FileName", "album/image.jpg"]);
  assert.deepEqual(await files.run(), { exitCode: 0, stdout: "image.jpg\n", stderr: "" });
  const missing = await setup(["-list_dir", "-s3", "-FileName", "missing"]);
  assert.deepEqual(await missing.run(), { exitCode: 1, stdout: "", stderr: "Error: File not found - missing\n" });
  const noFlag = await setup(["-s3", "-FileName", "album"]);
  assert.equal((await noFlag.run()).exitCode, 1);
});

test("directory listing rejects unsupported reads and writes before resolving operands", async () => {
  for (const args of [
    ["-list_dir", "album"], ["-list_dir", "-FileSize", "album"],
    ["-list_dir", "-FileName", "-"], ["-list_dir", "-FileName"],
    ...[["-Title=Changed"], ["-o", "copy"], ["-w", "txt"], ["-efile", "errors"],
      ["-srcfile", "%d%f.jpg"], ["-file1", "other.jpg"], ["-scanForXMP"], ["-htmlDump"], ["-plot"], ["-listg"],
      ["-diff", "other"], ["-p", "$FileSize"], ["-fileOrder", "ISO"], ["-listf"], ["-v"]]
      .map(flags => ["-list_dir", "-FileName", ...flags, "album"]),
  ]) {
    const invocation = await setup(args);
    invocation.fs.lookup = async () => { throw new Error("Unexpected operand lookup"); };
    const result = await invocation.run();
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /requires FileName extraction|No file specified/);
  }
});

test("directory listing keeps cumulative work, retained memory, output and cancellation limits", async () => {
  const args = ["-list_dir", "-q", "-s3", "-FileName", "album", "album"];
  const exact = await setup(args, { limits: { maxInputBytes: 0, maxOutputBytes: 12 } });
  assert.deepEqual(await exact.run(), { exitCode: 0, stdout: "album\nalbum\n", stderr: "" });
  const limited = await setup(args, { limits: { maxOutputBytes: 11 } });
  await assert.rejects(limited.run(), /output (budget|bytes) exceeded/);
  assert.equal(limited.stdout, "album\n");
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 5 }]) {
    const invocation = await setup(recorded.args, { limits });
    await assert.rejects(invocation.run(), /budget exceeded|output bytes exceeded/);
    assert.equal(invocation.stdout, "");
    assert.equal(invocation.stderr, "");
  }
  for (const limits of [{ maxFiles: 1 }, { maxArguments: 4 }]) {
    const invocation = await setup(args, { limits });
    assert.equal((await invocation.run()).exitCode, 1);
    assert.match(invocation.stderr, /count exceeded/);
  }
  const reason = new Error("cancel directory listing");
  const cancelled = await setup(recorded.args, undefined, AbortSignal.abort(reason));
  await assert.rejects(cancelled.run(), error => error === reason);
});

test("SDK lists directory names and the synchronous file-only shortcut defers to VFS execution", async () => {
  const args = createExiftoolArguments({ files: ["album"], tags: ["FileName"], listDirectory: true, style: "values" }, { signal }).args;
  assert.deepEqual(await (await setup(args)).run(), recorded.expected);
  assert.equal(evalSyncExiftool(undefined, args, () => { throw new Error("Unexpected synchronous read"); }), undefined);
  assert.throws(() => createExiftoolArguments({ files: ["album"], tags: ["FileSize"], listDirectory: true }, { signal }), /requires FileName extraction/);
});
