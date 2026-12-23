import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources, type ResourceLimits } from "./resources.js";
import recording from "./fixtures/jpeg-fotostation.json" with { type: "json" };

const signal = new AbortController().signal;
const blue = new Uint8Array(Buffer.from(recording.files.fotoBlue, "hex"));
async function run(input: Uint8Array, args: readonly string[], limits: Partial<ResourceLimits> = {}, commandSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/news.jpg", input);
  let stdout = "", stderr = "", acquired = 0;
  const read = fs.read.bind(fs);
  fs.read = async (...args) => {
    const bytes = await read(...args);
    acquired += bytes.length;
    return bytes;
  };
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args,
      fs, cwd: "/", env: {}, signal: commandSignal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { result: { ...result, stdout, stderr }, acquired };
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/news.jpg"), input);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
    await fs.destroy();
  }
}

for (const row of recording.cases) test("FotoStation matches recorded " + row.name, async () => {
  const input = new Uint8Array(Buffer.from(recording.files[row.file as keyof typeof recording.files], "hex"));
  assert.deepEqual((await run(input, row.args)).result, { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
});

test("FotoStation shares IPTC decoding with synchronous extraction and preserves group selection", async () => {
  assert.equal(evalSyncExiftool(blue, ["-s3", "-IPTC2:ObjectName", "-"]), "Blue\n");
  assert.deepEqual((await run(blue, ["-b", "-ObjectName", "news.jpg"])).result,
    { exitCode: 0, stdout: "Blue", stderr: "" });
});

test("FotoStation walks backwards over other records and validates footer and IPTC bounds", () => {
  const unknown = new Uint8Array([...blue, 0, 99, 0, 0, 0, 10, 0xa1, 0xb2, 0xc3, 0xd4]);
  assert.equal(evalSyncExiftool(unknown, ["-s3", "-ObjectName", "-"]), "Blue\n");
  for (const size of [0, 9, blue.length, 0xffffffff]) {
    const input = blue.slice();
    new DataView(input.buffer).setUint32(input.length - 8, size);
    assert.equal(evalSyncExiftool(input, ["-s3", "-ObjectName", "-"]), "");
  }
  const badSignature = blue.slice(); badSignature[badSignature.length - 1] = 0;
  const wrongTag = blue.slice(); wrongTag[wrongTag.length - 9] = 99;
  for (const input of [badSignature, wrongTag, blue.subarray(0, blue.length - 1)]) {
    assert.equal(evalSyncExiftool(input, ["-s3", "-ObjectName", "-"]), "");
  }
  const badIptc = blue.slice(); badIptc[badIptc.length - 16] = 255;
  assert.throws(() => inspectJpeg(badIptc, { signal }), /IPTC/);
});

test("FotoStation retains work, memory, output and cancellation checks", async () => {
  const resources = new Resources({ signal });
  inspectJpeg(blue, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(blue, { signal, [limit]: resources.usage[kind] - 1 }), /budget/);
    await assert.rejects(run(blue, ["-s3", "-ObjectName", "news.jpg"], { [limit]: 1 }), /budget/);
  }
  assert.equal((await run(blue, ["-s3", "-ObjectName", "news.jpg"], { maxOutputBytes: 5 })).result.stdout, "Blue\n");
  await assert.rejects(run(blue, ["-s3", "-ObjectName", "news.jpg"], { maxOutputBytes: 4 }), /output|Output/);
  const reason = new Error("cancel FotoStation read");
  assert.throws(() => inspectJpeg(blue, { signal: AbortSignal.abort(reason) }), error => error === reason);
  await assert.rejects(run(blue, ["-ObjectName", "news.jpg"], {}, AbortSignal.abort(reason)), error => error === reason);
});

test("FotoStation metadata reads skip the JPEG pixel stream", async () => {
  const input = new Uint8Array(1024 * 1024);
  input.set(blue.subarray(0, blue.length - 28));
  input.set(blue.subarray(-28), input.length - 28);
  const { result, acquired } = await run(input, ["-j", "-ObjectName", "-ImageWidth", "-ImageHeight", "news.jpg"],
    { maxRetainedBytes: 100_000, maxWork: 100_000 });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "news.jpg", ObjectName: "Blue", ImageWidth: 8, ImageHeight: 8 }]);
  assert.ok(acquired < 1024, "metadata reads must skip image pixels");
});
