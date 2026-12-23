import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources, type ResourceLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import recording from "./fixtures/jpeg-picture-info.json" with { type: "json" };

const signal = new AbortController().signal;
async function run(row: typeof recording.cases[number], limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(recording.files[row.file as keyof typeof recording.files], "hex");
  await writeFuseFile(fs, "/frame.jpg", input);
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand({ limits }).execute({
      command: "exiftool", args: row.args, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/frame.jpg"), new Uint8Array(input));
    await fs.destroy();
  }
}

for (const row of recording.cases) test("APP12 Picture Info matches recorded " + row.name, async () => {
  assert.deepEqual(await run(row), { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
});

function jpeg(text: string, marker = 0xec): Uint8Array {
  const payload = new TextEncoder().encode(text), length = payload.length + 2;
  return new Uint8Array([255, 216, 255, marker, length >> 8, length & 255, ...payload, 255, 217]);
}

test("Picture Info shutter aliases share exposure display and SDK numeric selection", () => {
  for (const [microseconds, display] of [[10000, "1/100"], [20000, "1/50"], [0, "0"], [300000, "0.3"], [1250000, "1.3"]] as const) {
    for (const key of ["Shutter", "shtr"]) {
      const input = jpeg(`[picture info]\r\n${key}=${microseconds}\r\n`);
      const carrier = createExiftoolArguments({ files: ["-"], format: "json", tags: ["PictureInfo:ExposureTime"], numeric: true }, { signal });
      assert.deepEqual(JSON.parse(evalSyncExiftool(input, carrier.args)!), [{ SourceFile: "-", ExposureTime: microseconds / 1e6 }]);
      assert.equal(evalSyncExiftool(input, ["-s3", "-ExposureTime", "-"]), display + "\n");
      assert.equal(evalSyncExiftool(input, ["-s3", "-ExposureTime#", "-"]), microseconds / 1e6 + "\n");
    }
  }
});

test("Picture Info recognizes shutter tokens only in APP12", () => {
  assert.equal(evalSyncExiftool(jpeg("[Picture Info] Quality=Fine Shutter=10000\0"), ["-s3", "-ExposureTime", "-"]), "1/100\n");
  for (const input of [jpeg("Shutter=10000", 0xed), jpeg("NotShutter=10000"), jpeg("Shutter="), jpeg("Shutter=invalid")]) {
    assert.equal(evalSyncExiftool(input, ["-s3", "-ExposureTime", "-"]), "");
  }
});

test("Picture Info respects work, retained bytes, decoded bytes, output and cancellation", async () => {
  const input = jpeg("[picture info]\r\nShutter=10000\r\n");
  const resources = new Resources({ signal });
  inspectJpeg(input, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget/);
  }
  const reason = new Error("cancel Picture Info read");
  assert.throws(() => inspectJpeg(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
  const row = recording.cases[2]!;
  assert.deepEqual(await run(row, { maxOutputBytes: Buffer.byteLength(row.stdout) }), { exitCode: 0, stdout: row.stdout, stderr: "" });
  await assert.rejects(run(row, { maxOutputBytes: Buffer.byteLength(row.stdout) - 1 }), /output budget/);
});
