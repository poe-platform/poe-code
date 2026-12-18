import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createCommandArguments } from "safe-bash-contracts/command";
import { parseArguments } from "./arguments.js";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { renderPresentation } from "./presentation.js";
import { Resources, exiftoolLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import { fixture } from "../tests/fixtures.js";

const signal = new AbortController().signal;
async function invoke(args: readonly string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, options?: ExiftoolCommandOptions, executionSignal = signal) {
  const carrier = createCommandArguments(args);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args: carrier.args, argumentValues: carrier, fs, signal: executionSignal, cwd: "/", env: {},
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
      stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); },
    });
    return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally { for (const cleanup of cleanups) await cleanup(); }
}

// ExifTool 13.59 argument format uses raw punctuation and the ordinary text
// control-character policy, not shell quoting or JSON escaping.
for (const [value, expected] of [
  ["Hello", "Hello"],
  ['a=b, "quoted" \\ # &<>', 'a=b, "quoted" \\ # &<>'],
  ["a\n-b\t\0c  ", "a.-b.c"],
] as const) {
  test("argument output preserves scalar spelling: " + JSON.stringify(value), async () => {
    const fs = createMemoryFuseFileSystem();
    const input = fixture(value);
    await writeFuseFile(fs, "/a.png", input);
    const result = await invoke(["-args", "-Title", "a.png"], fs);
    assert.deepEqual(result, { exitCode: 0, stdout: "-Title=" + expected + "\n", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/a.png"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["a.png"]);
  });
}

test("argument format alias, SDK, sync path and neighboring text extraction agree", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = fixture("Hello");
  await writeFuseFile(fs, "/a.png", input);
  for (const flag of ["-argFormat", "-ARGFORMAT"]) {
    assert.deepEqual(await invoke([flag, "-Title", "a.png"], fs), { exitCode: 0, stdout: "-Title=Hello\n", stderr: "" });
  }
  const sdk = createExiftoolArguments({ files: ["a.png"], format: "args", tags: ["Title"] }, { signal });
  assert.deepEqual(sdk.args, ["-args", "-Title", "--", "a.png"]);
  assert.equal((await invoke(sdk.args, fs)).stdout, "-Title=Hello\n");
  assert.equal(evalSyncExiftool(input, ["-args", "-Title", "-"]), "-Title=Hello\n");
  assert.deepEqual(await invoke(["-s3", "-Title", "a.png"], fs), { exitCode: 0, stdout: "Hello\n", stderr: "" });
});

test("argument output supports admitted groups, numeric selectors, duplicates and exclusions", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", fixture("first", "second"));
  assert.equal((await invoke(["-args", "-G1", "-a", "-Title#", "a.png"], fs)).stdout, "-PNG:Title#=first\n-PNG:Title#=second\n");
  assert.equal((await invoke(["-args", "-Title", "-x", "Title", "a.png"], fs)).stdout, "");
  assert.equal((await invoke(["-args", "-f", "-MissingTag", "a.png"], fs)).stdout, "-MissingTag=-\n");
  for (const extra of [["-j"], ["-csv"], ["-b"], ["-X"], ["-T"], ["-p", "$Title"], ["-Title=new"], ["-o", "b.png"]]) {
    assert.throws(() => parseArguments(["-args", ...extra, "a.png"], exiftoolLimits), /Conflicting|require extraction/);
  }
});

test("argument rendering reserves cumulative scans, storage and UTF-8 output before formatting values", () => {
  const invocation = parseArguments(["-args", "-Title", "a.png"], exiftoolLimits);
  const tags = [{ name: "Title", group: "PNG", rawName: "Title", chunkType: "tEXt", instance: 0, index: 0, offset: 0, raw: new Uint8Array(), value: "水😀" }];
  const successful = new Resources({ signal });
  assert.equal(renderPresentation("a.png", tags, invocation, successful), "-Title=水😀\n");
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["output", "maxOutputBytes"]] as const) {
    assert.ok(successful.usage[kind] > 0);
    const bounded = new Resources({ signal, [limit]: successful.usage[kind] });
    bounded.admit(kind, 1);
    assert.throws(() => renderPresentation("a.png", tags, invocation, bounded), /budget exceeded/);
  }
  const controller = new AbortController();
  const cancelled = new Resources({ signal: controller.signal });
  const reason = new Error("cancel argument rendering");
  controller.abort(reason);
  assert.throws(() => renderPresentation("a.png", tags, invocation, cancelled), error => error === reason);
});

test("argument extraction preserves finite command bounds and cancellation reasons", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = fixture("Hello");
  await writeFuseFile(fs, "/a.png", input);
  for (const limit of ["maxWork", "maxDecodedBytes", "maxRetainedBytes", "maxOutputBytes"] as const) {
    await assert.rejects(invoke(["-args", "-Title", "a.png"], fs, { limits: { [limit]: 1 } }), /budget exceeded/);
  }
  const reason = new Error("cancel argument extraction");
  await assert.rejects(invoke(["-args", "-Title", "a.png"], fs, undefined, AbortSignal.abort(reason)), error => error === reason);
  assert.deepEqual(await readFuseFile(fs, "/a.png"), input);
});
