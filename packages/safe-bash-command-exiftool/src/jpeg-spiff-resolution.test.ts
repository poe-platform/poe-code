import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources, type ResourceLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import recording from "./fixtures/jpeg-spiff-resolution.json" with { type: "json" };

const signal = new AbortController().signal;
async function run(args: readonly string[], files = recording.files, limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", acquired = 0;
  try {
    for (const [name, hex] of Object.entries(files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
    const read = fs.read.bind(fs);
    fs.read = async (...args) => {
      const bytes = await read(...args);
      acquired += bytes.length;
      return bytes;
    };
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args,
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { result: { ...result, stdout, stderr }, acquired };
  } finally {
    for (const [name, hex] of Object.entries(files)) assert.deepEqual(await readFuseFile(fs, "/" + name), new Uint8Array(Buffer.from(hex, "hex")));
    await fs.destroy();
  }
}

for (const row of recording.cases) test("SPIFF resolution matches recorded " + row.name, async () => {
  assert.deepEqual((await run(row.args)).result, { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
});

test("SPIFF resolution selection is independent of segment order and preserves unsigned SDK values", () => {
  const input = Buffer.from(recording.files["input.jpg"], "hex");
  // Move APP8 past JFIF and EXIF, keeping the same metadata and pixel stream.
  const reordered = Buffer.concat([input.subarray(0, 2), input.subarray(38, 328), input.subarray(2, 38), input.subarray(328)]);
  for (const bytes of [input, reordered]) {
    const offset = bytes.indexOf("SPIFF\0") + 23;
    bytes.writeUInt32BE(0x80000001, offset + 1);
    bytes.writeUInt32BE(0xffffffff, offset + 5);
    for (const [unit, label] of [[0, "None"], [1, "inches"], [2, "cm"], [255, "Unknown (255)"]] as const) {
      bytes[offset] = unit;
      for (const numeric of [false, true]) {
        const { args } = createExiftoolArguments({ files: ["-"], tags: ["ResolutionUnit", "XResolution", "YResolution"], format: "json", numeric }, { signal });
        assert.deepEqual(JSON.parse(evalSyncExiftool(bytes, args)!), [{ SourceFile: "-", ResolutionUnit: numeric ? unit : label, XResolution: 0xffffffff, YResolution: 0x80000001 }]);
      }
    }
  }
});

test("SPIFF resolution shares metadata and output budgets", async () => {
  const input = Buffer.from(recording.files["input.jpg"], "hex");
  const resources = new Resources({ signal });
  inspectJpeg(input, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  const args = ["-s3", "-ResolutionUnit", "-XResolution", "-YResolution", "input.jpg"];
  const output = "inches\n144\n72\n";
  assert.deepEqual((await run(args, recording.files, { maxOutputBytes: output.length })).result, { exitCode: 0, stdout: output, stderr: "" });
  await assert.rejects(run(args, recording.files, { maxOutputBytes: output.length - 1 }), /output budget/);
});

test("SPIFF resolution acquisition skips the pixel stream", async () => {
  const original = Buffer.from(recording.files["input.jpg"], "hex");
  const input = Buffer.alloc(1024 * 1024);
  const scan = original.indexOf(Buffer.from([255, 218]));
  input.set(original.subarray(0, scan));
  input.set([255, 218, 0, 2], scan);
  input.set([255, 217], input.length - 2);
  const { result, acquired } = await run(["-s3", "-ResolutionUnit", "-XResolution", "-YResolution", "input.jpg"],
    { "input.jpg": input.toString("hex") }, { maxRetainedBytes: 100_000, maxWork: 100_000 });
  assert.deepEqual(result, { exitCode: 0, stdout: "inches\n144\n72\n", stderr: "" });
  assert.ok(acquired < 1024, "metadata acquisition must skip image pixels");
});
