import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources, type ResourceLimits } from "./resources.js";
import recording from "./fixtures/jpeg-afcp.json" with { type: "json" };

const signal = new AbortController().signal;
const blue = new Uint8Array(Buffer.from(recording.files.afcpBlue, "hex"));
async function run(input: Uint8Array, args: readonly string[], limits: Partial<ResourceLimits> = {}, commandSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/news.jpg", input);
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args,
      fs, cwd: "/", env: {}, signal: commandSignal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/news.jpg"), input);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
    await fs.destroy();
  }
}

for (const row of recording.cases) test("AFCP matches recorded " + row.name, async () => {
  const input = new Uint8Array(Buffer.from(recording.files[row.file as keyof typeof recording.files], "hex"));
  assert.deepEqual(await run(input, row.args), { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
});

test("AFCP shares IPTC decoding with synchronous extraction and preserves group selection", async () => {
  assert.equal(evalSyncExiftool(blue, ["-s3", "-IPTC2:ObjectName", "-"]), "Blue\n");
  assert.equal((await run(blue, ["-b", "-ObjectName", "news.jpg"])).stdout, "Blue");
});

test("AFCP retains work, memory, output and cancellation checks", async () => {
  const resources = new Resources({ signal });
  inspectJpeg(blue, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(blue, { signal, [limit]: resources.usage[kind] - 1 }), /budget/);
    await assert.rejects(run(blue, ["-s3", "-ObjectName", "news.jpg"], { [limit]: 1 }), /budget/);
  }
  assert.equal((await run(blue, ["-s3", "-ObjectName", "news.jpg"], { maxOutputBytes: 5 })).stdout, "Blue\n");
  await assert.rejects(run(blue, ["-s3", "-ObjectName", "news.jpg"], { maxOutputBytes: 4 }), /output|Output/);
  const reason = new Error("cancel AFCP read");
  assert.throws(() => inspectJpeg(blue, { signal: AbortSignal.abort(reason) }), error => error === reason);
  await assert.rejects(run(blue, ["-ObjectName", "news.jpg"], {}, AbortSignal.abort(reason)), error => error === reason);
});

test("AFCP accepts little-endian AXS* directories", async () => {
  const input = blue.slice(), view = new DataView(input.buffer);
  const footer = input.length - 12, start = view.getUint32(footer + 4);
  input[start + 3] = input[footer + 3] = 42;
  view.setUint16(start + 6, 1, true);
  view.setUint32(start + 16, 16, true);
  view.setUint32(start + 20, start + 24, true);
  view.setUint32(footer + 4, start, true);
  assert.equal((await run(input, ["-s3", "-ObjectName", "news.jpg"])).stdout, "Blue\n");
});

test("AFCP rejects directories and datasets outside the input", () => {
  const footer = blue.length - 12, start = new DataView(blue.buffer).getUint32(footer + 4);
  for (const [offset, value, width] of [[footer + 4, 0xffffffff, 4], [start + 6, 0xffff, 2],
    [start + 16, 0xffffffff, 4], [start + 20, 0xffffffff, 4]] as const) {
    const input = blue.slice(), view = new DataView(input.buffer);
    if (width === 2) view.setUint16(offset, value); else view.setUint32(offset, value);
    assert.throws(() => inspectJpeg(input, { signal }), /AFCP/);
  }
});
