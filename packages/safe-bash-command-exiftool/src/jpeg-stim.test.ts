import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import cases from "./fixtures/jpeg-stim.json" with { type: "json" };
import { createExiftoolArguments, createExiftoolCommand, evalSyncExiftool } from "./index.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources, ResourceLimitError } from "./resources.js";

const signal = new AbortController().signal;
const input = Buffer.from(cases[0]!.files["frame.jpg"], "hex");

// JPEG inputs and exact output bytes recorded with ExifTool 13.59.
for (const recorded of cases) {
  test(`Stim ${recorded.name} matches recorded ExifTool output`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const bytes = Buffer.from(recorded.files["frame.jpg"], "hex");
      await writeFuseFile(fs, "/frame.jpg", bytes);
      const stdout: Buffer[] = [], stderr: Buffer[] = [];
      const result = await createExiftoolCommand({ limits: {} }).execute({ command: "exiftool", args: recorded.args,
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout.push(Buffer.from(chunk)); } },
        stderr: { async write(chunk) { stderr.push(Buffer.from(chunk)); } },
      });
      assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString("hex"), stderr: Buffer.concat(stderr).toString("hex") },
        { exitCode: recorded.exitCode, stdout: recorded.stdout, stderr: recorded.stderr });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/frame.jpg")), bytes);
    } finally { await fs.destroy(); }
  });
}

test("Stim SDK selection supports display, numeric, raw and family 1 output", () => {
  for (const value of [0, 1, 2]) {
    const bytes = Buffer.from(input);
    bytes.writeUInt16BE(value, bytes.indexOf("Stim") + 24);
    for (const numeric of [false, true]) {
      const carrier = createExiftoolArguments({ files: ["frame.jpg"], tags: ["Stim:ImageArrangement"], format: "json", numeric }, { signal });
      assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, carrier.args, () => bytes)!),
        [{ SourceFile: "frame.jpg", ImageArrangement: numeric ? value : ["Parallel View Alignment", "Cross View Alignment"][value] ?? `Unknown (${value})` }]);
    }
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, ["-j", "-G1", "-ImageArrangement#", "frame.jpg"], () => bytes)!),
      [{ SourceFile: "frame.jpg", "Stim:ImageArrangement": value }]);
  }
});

test("Stim requires its APP3 signature and keeps TIFF tag namespaces separate", () => {
  for (const variant of ["marker", "signature", "padding", "tag", "exifPointer"] as const) {
    const bytes = Buffer.from(input), start = bytes.indexOf("Stim");
    if (variant === "marker") bytes[start - 3] = 0xe2;
    else if (variant === "signature") bytes[start] = 0;
    else if (variant === "padding") bytes[start + 4] = 1;
    else if (variant === "tag") bytes.writeUInt16BE(0x0100, start + 16);
    else {
      bytes.writeUInt16BE(0x8769, start + 16);
      bytes.writeUInt16BE(4, start + 18);
      bytes.writeUInt32BE(8, start + 24);
    }
    const tags = inspectJpeg(bytes, { signal }).tags;
    assert.equal(tags.some(tag => tag.name === "ImageArrangement"), false);
    assert.deepEqual(tags.filter(tag => tag.name === "ImageWidth").map(tag => tag.value), ["8"]);
  }
});

test("Stim validates TIFF offsets and lengths inside the APP3 segment", () => {
  for (const variant of ["header", "directory", "count", "value", "child"] as const) {
    const bytes = Buffer.from(input), start = bytes.indexOf("Stim") + 6;
    if (variant === "header") bytes[start] = 0;
    else if (variant === "directory") bytes.writeUInt32BE(0xffffffff, start + 4);
    else if (variant === "count") bytes.writeUInt16BE(0xffff, start + 8);
    else {
      bytes.writeUInt32BE(3, start + 14);
      bytes.writeUInt32BE(0xffffffff, start + 18);
      if (variant === "child") bytes.writeUInt16BE(0x8769, start + 10);
    }
    assert.throws(() => inspectJpeg(bytes, { signal }), error => error instanceof Error && error.message.includes("EXIF"));
  }
});

test("Stim retains work, memory and cancellation limits", () => {
  const baseline = new Resources({ signal });
  inspectJpeg(input, baseline);
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"], ["decoded", "maxDecodedBytes"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: baseline.usage[kind] - 1 }), ResourceLimitError);
  }
  const controller = new AbortController(), reason = new Error("cancel Stim");
  const resources = new Resources({ signal: controller.signal }), admit = resources.admit.bind(resources);
  resources.admit = (kind, amount) => {
    if (resources.usage.work >= baseline.usage.work - 1) controller.abort(reason);
    admit(kind, amount);
  };
  assert.throws(() => inspectJpeg(input, resources), error => error === reason);
});

test("Stim admits command output before publication", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/frame.jpg", input);
    const stdout: Uint8Array[] = [];
    await assert.rejects(async () => await createExiftoolCommand({ limits: { maxOutputBytes: 1 } }).execute({ command: "exiftool",
      args: ["-j", "-ImageArrangement", "frame.jpg"], fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write() {} },
    }), error => error instanceof Error && error.message.includes("output") && error.message.includes("exceeded"));
    assert.deepEqual(stdout, []);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/frame.jpg")), input);
  } finally { await fs.destroy(); }
});
