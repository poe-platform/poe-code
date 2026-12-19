import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectBmp } from "./bmp.js";
import { Resources } from "./resources.js";

// Windows V3 BITMAPINFOHEADER. Pixel rows are deliberately absent.
function bitmap(height = 12): Uint8Array {
  const bytes = new Uint8Array(54);
  const view = new DataView(bytes.buffer);
  bytes.set([66, 77]);
  view.setUint32(2, 630, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, 16, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(34, 576, true);
  return bytes;
}

async function invoke(bytes: Uint8Array, args: readonly string[], options?: ExiftoolCommandOptions, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.bmp", bytes);
  let stdout = "", stderr = "";
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args: [...args, "image.bmp"], fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); },
    });
    assert.deepEqual(await readFuseFile(fs, "/image.bmp"), bytes);
    return { ...result, stdout, stderr };
  } finally { for (const cleanup of cleanups) await cleanup(); }
}

for (const height of [12, -12]) {
  test(`BMP height ${height}: header dimensions preserve selector order and JSON numbers`, async () => {
    const bytes = bitmap(height);
    assert.deepEqual(await invoke(bytes, ["-s", "-ImageWidth", "-ImageHeight"]), {
      exitCode: 0, stdout: "ImageWidth                      : 16\nImageHeight                     : 12\n", stderr: "",
    });
    assert.deepEqual(await invoke(bytes, ["-s3", "-ImageHeight", "-ImageWidth"]), {
      exitCode: 0, stdout: "12\n16\n", stderr: "",
    });
    const { args } = createExiftoolArguments({ files: ["image.bmp"], tags: ["ImageHeight", "ImageWidth"], format: "json" }, { signal: new AbortController().signal });
    const result = await invoke(bytes, args.slice(0, -1));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "image.bmp", ImageHeight: 12, ImageWidth: 16 }]);
  });
}

test("BMP rejects truncated and unsupported DIB headers", async () => {
  for (const length of [2, 18, 26, 53]) {
    const result = await invoke(bitmap().subarray(0, length), ["-j"]);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(JSON.parse(result.stdout), []);
    assert.match(result.stderr, /BMP header/);
  }
  const bytes = bitmap();
  new DataView(bytes.buffer).setUint32(14, 12, true);
  const result = await invoke(bytes, ["-s3", "-ImageWidth"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /BMP DIB header/);
});

test("BMP extraction preserves resource limits and cancellation", async () => {
  const bytes = bitmap();
  const args = ["-s3", "-ImageWidth", "-ImageHeight"];
  assert.equal((await invoke(bytes, args, { limits: { maxInputBytes: bytes.length } })).stdout, "16\n12\n");
  for (const limits of [{ maxInputBytes: bytes.length - 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(bytes, args, { limits }), /exceeded/);
  }
  await assert.rejects(invoke(bytes, args, undefined, AbortSignal.abort(new Error("cancelled"))), /cancelled/);
});

test("BMP metadata remains read-only", async () => {
  for (const assignment of ["-ImageWidth=20", "-Title=Changed", "-all="]) {
    const result = await invoke(bitmap(), [assignment]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /writer not yet supported/);
  }
});

test("BMP header parsing has fixed cost and respects subarray offsets", () => {
  const header = bitmap();
  const padded = new Uint8Array(640);
  padded.set(header, 10);
  const usages = [header, padded.subarray(10)].map(bytes => {
    const resources = new Resources({ signal: new AbortController().signal });
    const tags = inspectBmp(bytes, resources, false);
    assert.deepEqual(tags.map(tag => [tag.name, tag.value]), [
      ["ImageWidth", "16"], ["ImageHeight", "12"], ["FileType", "BMP"], ["MIMEType", "image/bmp"],
    ]);
    return resources.usage;
  });
  assert.deepEqual(usages[0], usages[1]);
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"]] as const) {
    assert.throws(() => inspectBmp(header, new Resources({ signal: new AbortController().signal, [limit]: usages[0]![kind] - 1 }), false), /budget exceeded/);
  }
});
