import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources, type ResourceLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import recording from "./fixtures/jpeg-kodak-meta.json" with { type: "json" };

const signal = new AbortController().signal;
const input = Buffer.from(recording.files["meta0.jpg"], "hex");
async function run(row: typeof recording.cases[number], limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(Buffer.from(recording.files[row.file as keyof typeof recording.files], "hex"));
  await writeFuseFile(fs, "/frame.jpg", bytes);
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args: row.args,
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/frame.jpg"), bytes);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
    await fs.destroy();
  }
}

for (const row of recording.cases) test("Kodak Meta matches recorded " + row.name, async () => {
  assert.deepEqual(await run(row), { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
});

test("Kodak Meta FrameNumber supports SDK numeric and group selection", () => {
  const carrier = createExiftoolArguments({ files: ["-"], format: "json", tags: ["MetaIFD:FrameNumber"], numeric: true }, { signal });
  assert.deepEqual(JSON.parse(evalSyncExiftool(input, carrier.args)!), [{ SourceFile: "-", FrameNumber: 4 }]);
  assert.equal(evalSyncExiftool(input, ["-s3", "-FrameNumber#", "-"]), "4\n");
});

test("Kodak Meta validates TIFF bounds and only reads the APP3 Meta signature", () => {
  for (const [offset, value] of [[21, 0xe2], [24, 0], [28, 1]] as const) {
    const changed = new Uint8Array(input); changed[offset] = value;
    assert.equal(inspectJpeg(changed, { signal }).tags.some(tag => tag.name === "FrameNumber"), false);
  }
  for (const [offset, value] of [[30, 0], [37, 255], [39, 255], [47, 255]] as const) {
    const changed = new Uint8Array(input); changed[offset] = value;
    assert.throws(() => inspectJpeg(changed, { signal }), /EXIF/);
  }
});

test("Kodak Meta respects work, retained memory, decoded bytes, output and cancellation", async () => {
  const resources = new Resources({ signal });
  inspectJpeg(input, resources);
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"], ["decoded", "maxDecodedBytes"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget/);
  }
  const reason = new Error("cancel Kodak Meta read");
  assert.throws(() => inspectJpeg(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
  const row = recording.cases[2]!;
  assert.deepEqual(await run(row, { maxOutputBytes: Buffer.byteLength(row.stdout) }), { exitCode: 0, stdout: row.stdout, stderr: "" });
  await assert.rejects(run(row, { maxOutputBytes: Buffer.byteLength(row.stdout) - 1 }), /output budget/);
});
