import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectDjvu } from "./djvu.js";
import { Resources } from "./resources.js";

const signal = new AbortController().signal;
function chunk(type: string, payload: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(8 + payload.length + (payload.length % 2));
  bytes.set(new TextEncoder().encode(type));
  new DataView(bytes.buffer).setUint32(4, payload.length);
  bytes.set(payload, 8);
  return bytes;
}
function djvu(width = 3, height = 3, leading: Uint8Array = new Uint8Array(0), trailing: Uint8Array = new Uint8Array(0)): Uint8Array {
  const info = new Uint8Array([0, 0, 0, 0, 26, 0, 72, 0, 22, 1]);
  const view = new DataView(info.buffer);
  view.setUint16(0, width);
  view.setUint16(2, height);
  const bytes = new Uint8Array(34 + leading.length + trailing.length);
  bytes.set(new TextEncoder().encode("AT&TFORM"));
  new DataView(bytes.buffer).setUint32(8, bytes.length - 12);
  bytes.set(new TextEncoder().encode("DJVU"), 12);
  bytes.set(leading, 16);
  bytes.set(chunk("INFO", info), 16 + leading.length);
  bytes.set(trailing, 34 + leading.length);
  return bytes;
}
async function invoke(bytes: Uint8Array, args: readonly string[], options?: ExiftoolCommandOptions, executionSignal = signal, file = "chart.djvu") {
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
    return { ...result, stdout, stderr };
  } finally {
    for (const cleanup of cleanups) await cleanup();
    assert.deepEqual(await readFuseFile(fs, "/" + file), new Uint8Array(bytes));
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  }
}

// Independently authored INFO + BGjp image; selected values recorded with ExifTool 13.59.
const chart = Buffer.from("QVQmVEZPUk0AAAGkREpWVUlORk8AAAAKAAMAAxoASAAWAUJHanAAAAGG/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAADAAMDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABwQAAICAgMAAAAAAAAAAAAAAAEDAgQABRESIf/EABUBAQEAAAAAAAAAAAAAAAAAAAYH/8QAHxEBAQABAwUBAAAAAAAAAAAAAQIDBAYRAAUHEiEV/9oADAMBAAIRAxEAPwA/29Cona3EqT1guwyERyfAJEDC2n8obs7DH5mg1jOHEsyM47SReD2uapA+ArwAHAB1fts+MNp737FoNyd80Zk1eqwYcuWyrxl5LxRV36Y6iBqlqvWTlVfq9f/Z", "base64");

test("DjVu INFO dimensions and identity match the native reference", async () => {
  assert.deepEqual(await invoke(chart, ["-j", "-ImageWidth", "-ImageHeight"]), {
    exitCode: 0, stdout: '[{\n  "SourceFile": "chart.djvu",\n  "ImageWidth": 3,\n  "ImageHeight": 3\n}]\n', stderr: "",
  });
  assert.deepEqual(await invoke(chart, ["-s", "-ImageWidth", "-ImageHeight"]), {
    exitCode: 0, stdout: "ImageWidth                      : 3\nImageHeight                     : 3\n", stderr: "",
  });
  const identity = await invoke(chart, ["-j", "-FileType", "-FileTypeExtension", "-MIMEType"], undefined, signal, "renamed.bin");
  assert.equal(identity.exitCode, 0, identity.stderr);
  assert.deepEqual(JSON.parse(identity.stdout), [{ SourceFile: "renamed.bin", FileType: "DJVU", FileTypeExtension: "djvu", MIMEType: "image/vnd.djvu" }]);
});

test("DjVu reads big-endian dimensions through CLI and SDK, skipping padded chunks", async () => {
  const bytes = djvu(513, 1027, chunk("ANTa", new TextEncoder().encode("ignored")));
  const args = createExiftoolArguments({ files: ["chart.djvu"], tags: ["ImageHeight", "ImageWidth"], style: "values" }, { signal }).args;
  assert.deepEqual(await invoke(bytes, args.slice(0, -1)), { exitCode: 0, stdout: "1027\n513\n", stderr: "" });
  assert.equal((await invoke(djvu(65535, 1), ["-s3", "-ImageSize"])).stdout, "65535x1\n");
  assert.equal((await invoke(bytes, ["-e", "-s3", "-ImageSize"])).stdout, "");
});

test("DjVu INFO family values preserve stored version, resolution, gamma and orientation", async () => {
  const args = ["-j", "-DjVuVersion", "-SpatialResolution", "-Gamma", "-Orientation"];
  const result = await invoke(chart, args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "chart.djvu", DjVuVersion: 0.26, SpatialResolution: 72, Gamma: 2.2, Orientation: "Horizontal (normal)" }]);
  const bytes = djvu();
  bytes.set([7, 1, 44, 1, 15, 0xe5], 28);
  assert.equal((await invoke(bytes, ["-s3", "-DjVu:DjVuVersion", "-SpatialResolution", "-Gamma", "-Orientation"])).stdout, "1.7\n300\n1.5\nRotate 90 CW\n");
  assert.equal((await invoke(bytes, ["-n", "-s3", "-Orientation"])).stdout, "5\n");
});

test("DjVu rejects truncated and out-of-bounds headers without partial tags", async () => {
  const badLength = djvu();
  new DataView(badLength.buffer).setUint32(20, 0xffffffff);
  const shortInfo = djvu();
  new DataView(shortInfo.buffer).setUint32(20, 4);
  const outsideForm = djvu();
  new DataView(outsideForm.buffer).setUint32(8, 4);
  const multi = djvu();
  multi[15] = 77;
  for (const bytes of [chart.subarray(0, 15), chart.subarray(0, 33), badLength, shortInfo, outsideForm, multi, djvu(0, 3), djvu(3, 0)]) {
    const result = await invoke(bytes, ["-j", "-ImageWidth", "-ImageHeight"]);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(JSON.parse(result.stdout), []);
    assert.match(result.stderr, /DjVu/);
  }
});

test("DjVu preserves resource limits, cancellation and read-only behavior", async () => {
  const args = ["-s3", "-ImageWidth", "-ImageHeight"];
  assert.equal((await invoke(chart, args, { limits: { maxInputBytes: chart.length } })).stdout, "3\n3\n");
  for (const limits of [{ maxInputBytes: chart.length - 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(chart, args, { limits }), /exceeded/);
  }
  await assert.rejects(invoke(chart, args, undefined, AbortSignal.abort(new Error("cancelled"))), /cancelled/);
  for (const assignment of ["-ImageWidth=20", "-Title=Changed", "-all="]) {
    const result = await invoke(chart, [assignment]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /writer not yet supported/);
  }
});

test("DjVu parsing skips image bodies and enforces its own admission boundaries", () => {
  const usages = [djvu(), chart, djvu(3, 3, new Uint8Array(0), chunk("BG44", new Uint8Array(4096)))].map(bytes => {
    const resources = new Resources({ signal });
    assert.equal(inspectDjvu(bytes, resources, true).find(tag => tag.name === "ImageWidth")?.value, "3");
    return resources.usage;
  });
  assert.deepEqual(usages[0], usages[1]);
  assert.deepEqual(usages[0], usages[2]);
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"]] as const) {
    assert.throws(() => inspectDjvu(chart, new Resources({ signal, [limit]: usages[0]![kind] - 1 }), true), /budget exceeded/);
  }
  const controller = new AbortController();
  let checkpoints = 0;
  const resources = new Resources({ signal: controller.signal }, () => {
    if (++checkpoints === 4) controller.abort(new Error("cancelled during header inspection"));
  });
  assert.throws(() => inspectDjvu(chart, resources, true), /cancelled during header inspection/);
});

test("DjVu bounds chunk scanning by FORM and keeps the first INFO", async () => {
  const empty = djvu().slice(0, 16);
  new DataView(empty.buffer).setUint32(8, 4);
  const shortChunk = djvu().slice(0, 20);
  new DataView(shortChunk.buffer).setUint32(8, 8);
  const missingPad = djvu(3, 3, chunk("JUNK", new Uint8Array(1))).slice(0, 25);
  new DataView(missingPad.buffer).setUint32(8, 13);
  const invalidSignature = djvu();
  invalidSignature[4] = 0;
  for (const bytes of [empty, shortChunk, missingPad, invalidSignature]) {
    const result = await invoke(bytes, ["-j", "-ImageWidth"]);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(JSON.parse(result.stdout), []);
  }
  const secondInfo = djvu(99, 100).subarray(16);
  assert.equal((await invoke(djvu(3, 3, new Uint8Array(0), secondInfo), ["-s3", "-ImageWidth"])).stdout, "3\n");
});
