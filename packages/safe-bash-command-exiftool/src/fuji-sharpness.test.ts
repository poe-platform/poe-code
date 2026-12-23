import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources, type ResourceLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import recording from "./fixtures/fuji-sharpness.json" with { type: "json" };

const signal = new AbortController().signal;
async function run(args: readonly string[], limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(recording.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args,
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally {
    for (const [name, hex] of Object.entries(recording.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), Object.keys(recording.files));
    await fs.destroy();
  }
}

for (const row of recording.cases) test("FujiFilm Sharpness matches recorded " + row.name, async () => {
  const result = await run(row.args);
  assert.equal(result.exitCode, row.exitCode);
  assert.equal(result.stderr, row.stderr);
  if (row.args.includes("-j")) assert.deepEqual(JSON.parse(result.stdout), JSON.parse(row.stdout));
  else assert.equal(result.stdout, row.stdout);
});

test("FujiFilm Sharpness preserves SDK numeric and per-tag raw selection", () => {
  const input = Buffer.from(recording.files["input.jpg"], "hex"), original = Buffer.from(input);
  for (const numeric of [false, true]) {
    const carrier = createExiftoolArguments({ files: ["-"], format: "json", tags: ["FujiFilm:Sharpness"], numeric }, { signal });
    assert.deepEqual(JSON.parse(evalSyncExiftool(input, carrier.args)!), [{ SourceFile: "-", Sharpness: numeric ? 3 : "0 (normal)" }]);
  }
  assert.equal(evalSyncExiftool(input, ["-s3", "-FujiFilm:Sharpness#", "-"]), "3\n");
  assert.deepEqual(input, original);
});

test("FujiFilm Sharpness respects metadata and output budgets", async () => {
  const input = Buffer.from(recording.files["input.jpg"], "hex");
  const resources = new Resources({ signal });
  inspectJpeg(input, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget/);
  }
  const row = recording.cases[1]!;
  assert.deepEqual(await run(row.args, { maxOutputBytes: Buffer.byteLength(row.stdout) }), { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
  await assert.rejects(run(row.args, { maxOutputBytes: Buffer.byteLength(row.stdout) - 1 }), /output budget/);
});

test("FujiFilm Sharpness acquisition skips JPEG pixels", async () => {
  const input = Buffer.from(recording.files["input.jpg"], "hex");
  const sos = input.indexOf(Buffer.from([255, 218]));
  const end = sos + 2 + input.readUInt16BE(sos + 2);
  const image = Buffer.concat([input.subarray(0, end), Buffer.alloc(1024 * 1024), Buffer.from([255, 217])]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.jpg", image);
    const read = fs.read.bind(fs);
    fs.read = async (ino, fh, offset, size, options) => {
      assert.ok(Number(offset) + size <= end || Number(offset) >= image.length - 2, "must not read JPEG pixels");
      return read(ino, fh, offset, Math.min(size, 7), options);
    };
    let stdout = "", stderr = "";
    const result = await createExiftoolCommand({ limits: { maxRetainedBytes: 256 * 1024, maxWork: 256 * 1024 } }).execute({
      command: "exiftool", args: ["-j", "-Sharpness", "input.jpg"], fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "input.jpg", Sharpness: "0 (normal)" }]);
    fs.read = read;
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.jpg")), image);
  } finally { await fs.destroy(); }
});
