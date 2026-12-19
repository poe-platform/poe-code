import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectGif } from "./gif.js";
import { Resources } from "./resources.js";

const signal = new AbortController().signal;
// Single-frame GIF87a and animated GIF89a, each with a 16 x 12 logical screen.
const fixtures = [
  "47494638376110000c00810000f7dc1906dc2d1e32bed71e192c0000000010000c0000083d0007081c283080c183060912448850e14086071d16841840e2008a15256214c0b1234700204382f4e851a448921d4d8644f951250096025cbe64293320003b",
  "47494638396110000c00810000f7dc1906dc2d1e32bed71e1921ff0b4e45545343415045322e30030100000021f904000a0000002c0000000010000c0000083d0007081c283080c183060912448850e14086071d16841840e2008a15256214c0b1234700204382f4e851a448921d4d8644f951250096025cbe642933200021f904010a0004002c0000000010000c0081f7dc1906dc2d1e32bed71e19083d0003081c287080c183060912448850e14086071d1684384062008a15256204c0b1234701204382f4e851a448921d4d8644f951a50096005cbe64293320003b",
].map(hex => new Uint8Array(Buffer.from(hex, "hex")));

async function invoke(bytes: Uint8Array, args: readonly string[], options?: ExiftoolCommandOptions, executionSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.gif", bytes);
  let stdout = "", stderr = "";
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args: [...args, "image.gif"], fs, cwd: "/", env: {}, signal: executionSignal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); },
    });
    assert.deepEqual(await readFuseFile(fs, "/image.gif"), bytes);
    return { ...result, stdout, stderr };
  } finally { for (const cleanup of cleanups) await cleanup(); }
}

for (const [index, bytes] of fixtures.entries()) {
  test(`GIF ${index}: filtered dimensions preserve selector order and JSON numbers`, async () => {
    assert.deepEqual(await invoke(bytes, ["-s", "-ImageWidth", "-ImageHeight"]), {
      exitCode: 0, stdout: "ImageWidth                      : 16\nImageHeight                     : 12\n", stderr: "",
    });
    assert.deepEqual(await invoke(bytes, ["-s3", "-ImageHeight", "-ImageWidth"]), {
      exitCode: 0, stdout: "12\n16\n", stderr: "",
    });
    const args = createExiftoolArguments({ files: ["image.gif"], tags: ["ImageHeight", "ImageWidth"], format: "json" }, { signal }).args;
    const result = await invoke(bytes, args.slice(0, -1));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "image.gif", ImageHeight: 12, ImageWidth: 16 }]);
  });
}

test("GIF reads only logical-screen metadata, with little-endian dimensions", async () => {
  const header = fixtures[1]!.slice(0, 13);
  header.set([1, 2, 3, 4], 6);
  const result = await invoke(header, ["-j", "-ImageWidth", "-ImageHeight", "-FileType", "-MIMEType"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "image.gif", ImageWidth: 513, ImageHeight: 1027, FileType: "GIF", MIMEType: "image/gif" }]);
  for (const length of [6, 9, 12]) {
    const invalid = await invoke(header.subarray(0, length), ["-j"]);
    assert.equal(invalid.exitCode, 1);
    assert.deepEqual(JSON.parse(invalid.stdout), []);
    assert.match(invalid.stderr, /GIF header/);
  }
  header[4] = 48;
  assert.equal((await invoke(header, ["-j"])).exitCode, 1);
});

test("GIF extraction preserves input, work, memory, output limits and cancellation", async () => {
  const bytes = fixtures[0]!;
  const args = ["-s3", "-ImageWidth", "-ImageHeight"];
  assert.equal((await invoke(bytes, args, { limits: { maxInputBytes: bytes.length } })).stdout, "16\n12\n");
  for (const limits of [{ maxInputBytes: bytes.length - 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(bytes, args, { limits }), /exceeded/);
  }
  await assert.rejects(invoke(bytes, args, undefined, AbortSignal.abort(new Error("cancelled"))), /cancelled/);
});

test("GIF metadata remains read-only", async () => {
  for (const assignment of ["-ImageWidth=20", "-Title=Changed", "-all="]) {
    const result = await invoke(fixtures[0]!, [assignment]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /writer not yet supported/);
  }
});

test("GIF header parsing has fixed cost regardless of frame data", () => {
  const usages = fixtures.map(bytes => {
    const resources = new Resources({ signal });
    inspectGif(bytes, resources, true);
    return resources.usage;
  });
  assert.deepEqual(usages[0], usages[1]);
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"]] as const) {
    assert.throws(() => inspectGif(fixtures[0]!, new Resources({ signal, [limit]: usages[0]![kind] - 1 }), true), /budget exceeded/);
  }
  assert.equal(inspectGif(fixtures[0]!, new Resources({ signal }), false).some(tag => tag.name === "ImageSize"), false);
});
