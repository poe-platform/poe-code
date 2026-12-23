import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources, type ResourceLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import recording from "./fixtures/jpeg-copyright-flag.json" with { type: "json" };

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
    for (const [name, hex] of Object.entries(recording.files)) assert.deepEqual(await readFuseFile(fs, "/" + name), new Uint8Array(Buffer.from(hex, "hex")));
    assert.equal((await readFuseDirectory(fs, "/")).length, Object.keys(recording.files).length);
    await fs.destroy();
  }
}

for (const row of recording.cases) test("Photoshop CopyrightFlag matches recorded " + row.name, async () => {
  assert.deepEqual(await run(row.args), { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
});

function jpeg(value: number, name: string, size = 1): Uint8Array {
  const field = [name.length, ...new TextEncoder().encode(name)];
  if (field.length % 2) field.push(0);
  const payload = [...new TextEncoder().encode("Photoshop 3.0\0"),
    56, 66, 73, 77, 4, 10, ...field, 0, 0, 0, size, value, 0];
  return new Uint8Array([255, 216, 255, 237, 0, payload.length + 2, ...payload, 255, 217]);
}

test("CopyrightFlag preserves false and true, Pascal-name padding and numeric SDK selection", () => {
  for (const value of [0, 1]) for (const name of ["", "A", "AB"]) {
    const input = jpeg(value, name);
    for (const numeric of [false, true]) {
      const carrier = createExiftoolArguments({ files: ["-"], format: "json", tags: ["Photoshop:CopyrightFlag"], numeric }, { signal });
      assert.deepEqual(JSON.parse(evalSyncExiftool(input, carrier.args)!), [{ SourceFile: "-", CopyrightFlag: numeric ? value : Boolean(value) }]);
    }
    assert.equal(evalSyncExiftool(input, ["-s3", "-CopyrightFlag", "-"]), value ? "True\n" : "False\n");
    assert.equal(evalSyncExiftool(input, ["-s3", "-Photoshop:CopyrightFlag#", "-"]), value + "\n");
  }
});

test("CopyrightFlag rejects malformed resources and respects budgets and cancellation", async () => {
  for (const size of [0, 2, 3]) assert.throws(() => inspectJpeg(jpeg(1, "", size), { signal }), /Photoshop/);
  const input = jpeg(1, "");
  const resources = new Resources({ signal });
  inspectJpeg(input, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget/);
  }
  const reason = new Error("cancel CopyrightFlag read");
  assert.throws(() => inspectJpeg(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
  const row = recording.cases.find(row => row.name === "irb-CopyrightFlag-raw")!;
  assert.deepEqual(await run(row.args, { maxOutputBytes: Buffer.byteLength(row.stdout) }), { exitCode: 0, stdout: row.stdout, stderr: "" });
  await assert.rejects(run(row.args, { maxOutputBytes: Buffer.byteLength(row.stdout) - 1 }), /output budget/);
});

test("CopyrightFlag reads metadata without acquiring the JPEG pixel stream", async () => {
  const fs = createMemoryFuseFileSystem();
  const header = jpeg(1, "").subarray(0, -2);
  const input = new Uint8Array(1024 * 1024);
  input.set(header);
  input.set([255, 218, 0, 2], header.length);
  input.set([255, 217], input.length - 2);
  await writeFuseFile(fs, "/large.jpg", input);
  const read = fs.read.bind(fs);
  let acquired = 0, stdout = "", stderr = "";
  fs.read = async (...args) => {
    const bytes = await read(...args);
    acquired += bytes.length;
    return bytes;
  };
  try {
    const result = await createExiftoolCommand({ limits: { maxRetainedBytes: 100_000, maxWork: 100_000 } }).execute({ command: "exiftool",
      args: ["-j", "-n", "-CopyrightFlag", "-FileSize", "large.jpg"],
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "large.jpg", CopyrightFlag: 1, FileSize: input.length }]);
    assert.ok(acquired < 1024, "metadata reads must skip image pixels");
    assert.deepEqual(await readFuseFile(fs, "/large.jpg"), input);
  } finally { await fs.destroy(); }
});
