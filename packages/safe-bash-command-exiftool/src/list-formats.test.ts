import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";

async function invoke(args: readonly string[], options?: ExiftoolCommandOptions, signal = new AbortController().signal, write?: (bytes: Uint8Array) => Promise<void>) {
  const fs = new Proxy(createMemoryFuseFileSystem(), { get() { assert.fail("Listing formats must not access the filesystem"); } });
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: { [Symbol.asyncIterator]() { assert.fail("Listing formats must not consume stdin"); } },
    stdout: { async write(bytes) { await write?.(bytes); stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// ExifTool 13.59 documents -listf as operand-free and -l as file descriptions.
// This package advertises its admitted readers, not the full upstream catalog.
test("listf lists admitted extensions without acquiring files or stdin", async () => {
  const result = await invoke(["-listf"], { limits: { maxInputBytes: 0, maxFiles: 0 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.split("\n")[0], "Supported file extensions:");
  assert.deepEqual(result.stdout.slice(result.stdout.indexOf("\n") + 1).trim().split(/\s+/).sort(),
    ["BMP", "DOCX", "EPUB", "GIF", "JP2", "JPEG", "JPEG2000", "JPG", "ODP", "ODS", "ODT", "PBM", "PCX", "PDF", "PGM", "PNG", "PPM", "PPTX", "TIF", "TIFF", "WEBP", "XLSX", "XMP"]);
  assert.equal(evalSyncExiftool(undefined, ["-listf"], () => assert.fail("Unexpected synchronous read")), result.stdout);
  assert.deepEqual(await invoke(["-listf", "missing.png", "-"]), result);
});

test("listf long descriptions agree across CLI and SDK", async () => {
  const result = await invoke(["-listf", "-l"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /PNG +Portable Network Graphics/);
  assert.match(result.stdout, /JPEG +Joint Photographic Experts Group/);
  assert.match(result.stdout, /PDF +Portable Document Format/);
  assert.equal(evalSyncExiftool(undefined, ["-listf", "-l"]), result.stdout);
  const { args } = createExiftoolArguments({ files: [], listFormats: true, long: true }, { signal: new AbortController().signal });
  assert.deepEqual(await invoke(args), result);
  assert.deepEqual(await invoke(["-long", "-LISTF"]), result);
});

test("listf retains argument, memory, work, output and cancellation limits", async () => {
  for (const limits of [{ maxWork: 200 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 400 }, { maxOutputBytes: 100 }]) {
    await assert.rejects(invoke(["-listf"], { limits }), /budget exceeded/);
  }
  const count = await invoke(["-listf"], { limits: { maxArguments: 0 } });
  assert.equal(count.exitCode, 1);
  assert.match(count.stderr, /argument count exceeded/);
  const reason = new Error("cancel listing");
  await assert.rejects(invoke(["-listf"], undefined, AbortSignal.abort(reason)), error => error === reason);
  const controller = new AbortController();
  let writes = 0;
  await assert.rejects(invoke(["-listf"], undefined, controller.signal, async () => {
    if (++writes === 2) controller.abort(reason);
  }), error => error === reason);
  assert.equal(writes, 2);
});

test("listf waits for output backpressure", async () => {
  let release!: () => void, entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const firstWrite = new Promise<void>(resolve => { entered = resolve; });
  let writes = 0;
  const pending = invoke(["-listf"], undefined, undefined, async () => {
    if (++writes === 1) { entered(); await blocked; }
  });
  await firstWrite;
  await Promise.resolve();
  assert.equal(writes, 1);
  release();
  assert.equal((await pending).exitCode, 0);
  assert.ok(writes > 1);
});

test("listing does not broaden other list modes or file-free extraction", async () => {
  for (const args of [[], ["-l"], ["-list"], ["-listr"], ["-listwf"], ["-listf", "-Title=changed"]]) {
    assert.equal((await invoke(args)).exitCode, 1);
  }
});
