import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectPcx } from "./pcx.js";
import { Resources } from "./resources.js";

const signal = new AbortController().signal;
function header(left = 0, top = 0, right = 15, bottom = 11): Uint8Array {
  const bytes = new Uint8Array(128);
  bytes.set([10, 5, 1, 8]);
  const view = new DataView(bytes.buffer);
  for (const [index, value] of [left, top, right, bottom].entries()) view.setUint16(4 + index * 2, value, true);
  bytes[65] = 3;
  view.setUint16(66, 16, true);
  return bytes;
}
async function invoke(bytes: Uint8Array, args: readonly string[], options?: ExiftoolCommandOptions, executionSignal = signal, file = "image.pcx") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/" + file, bytes);
  let stdout = "", stderr = "";
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args: [...args, file], fs, cwd: "/", env: {}, signal: executionSignal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); },
    });
    assert.deepEqual(await readFuseFile(fs, "/" + file), bytes);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
    return { ...result, stdout, stderr };
  } finally { for (const cleanup of cleanups) await cleanup(); }
}

test("PCX dimensions use inclusive bounds and preserve selector order", async () => {
  for (const bytes of [header(), header(512, 1024, 527, 1035)]) {
    assert.deepEqual(await invoke(bytes, ["-s", "-ImageWidth", "-ImageHeight"]), {
      exitCode: 0, stdout: "ImageWidth                      : 16\nImageHeight                     : 12\n", stderr: "",
    });
    assert.deepEqual(await invoke(bytes, ["-s3", "-ImageHeight", "-ImageWidth"]), {
      exitCode: 0, stdout: "12\n16\n", stderr: "",
    });
  }
});

test("PCX header-only JSON and SDK reads retain numeric dimensions", async () => {
  const args = createExiftoolArguments({ files: ["image.pcx"], tags: ["ImageWidth", "ImageHeight"], format: "json" }, { signal }).args;
  const result = await invoke(header(256, 512, 768, 1538), args.slice(0, -1));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "image.pcx", ImageWidth: 513, ImageHeight: 1027 }]);
  assert.equal((await invoke(header(65535, 65535, 65535, 65535), ["-s3", "-ImageWidth", "-ImageHeight"])).stdout, "1\n1\n");
});

test("PCX rejects truncated headers and reversed bounds", async () => {
  for (const bytes of [header().subarray(0, 12), header().subarray(0, 127), header(16), header(0, 12)]) {
    const result = await invoke(bytes, ["-j", "-ImageWidth", "-ImageHeight"]);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(JSON.parse(result.stdout), []);
  }
});

test("PCX preserves acquisition, work, memory, output limits and cancellation", async () => {
  const bytes = header(), args = ["-s3", "-ImageWidth", "-ImageHeight"];
  assert.equal((await invoke(bytes, args, { limits: { maxInputBytes: bytes.length } })).stdout, "16\n12\n");
  for (const limits of [{ maxInputBytes: bytes.length - 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(bytes, args, { limits }), /exceeded/);
  }
  await assert.rejects(invoke(bytes, args, undefined, AbortSignal.abort(new Error("cancelled"))), /cancelled/);
});

test("PCX metadata remains read-only", async () => {
  for (const assignment of ["-ImageWidth=20", "-Title=Changed", "-all="]) {
    const result = await invoke(header(), [assignment]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /writer not yet supported/);
  }
});


test("PCX parsing ignores raster data and accounts for header metadata", () => {
  const bytes = header(), withRaster = new Uint8Array(1024);
  withRaster.set(bytes);
  const usages = [bytes, withRaster].map(input => {
    const resources = new Resources({ signal });
    const tags = inspectPcx(input, resources, true);
    assert.equal(tags.find(tag => tag.name === "ImageSize")?.value, "16x12");
    return resources.usage;
  });
  assert.deepEqual(usages[0], usages[1]);
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"]] as const) {
    assert.throws(() => inspectPcx(bytes, new Resources({ signal, [limit]: usages[0]![kind] - 1 }), true), /budget exceeded/);
  }
  assert.equal(inspectPcx(bytes, new Resources({ signal }), false).some(tag => tag.name === "ImageSize"), false);
  for (const [offset, value] of [[0, 0], [1, 1], [2, 2], [3, 3]]) {
    const invalid = bytes.slice();
    invalid[offset!] = value!;
    assert.throws(() => inspectPcx(invalid, new Resources({ signal }), true), /PCX header/);
  }
});


test("PCX detection preserves XMP sidecars beginning with a newline", async () => {
  const bytes = new TextEncoder().encode('\n<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description xmlns:d="http://purl.org/dc/elements/1.1/"><d:title><r:Alt><r:li xml:lang="x-default">Example</r:li></r:Alt></d:title></r:Description></r:RDF></x:xmpmeta>');
  assert.deepEqual(await invoke(bytes, ["-s3", "-Title"], undefined, signal, "image.xmp"), {
    exitCode: 0, stdout: "Example\n", stderr: "",
  });
});
