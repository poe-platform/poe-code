import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { readJpegApp } from "./jpeg-app.js";
import { Resources, type ResourceLimits } from "./resources.js";
import recording from "./fixtures/jpeg-ducky-text.json" with { type: "json" };

async function run(row: typeof recording.cases[number], limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(row.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args: row.args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } catch (error) {
    assert.equal(stdout, "");
    assert.equal(stderr, "");
    throw error;
  } finally {
    for (const [name, hex] of Object.entries(row.files)) assert.deepEqual(await readFuseFile(fs, "/" + name), new Uint8Array(Buffer.from(hex, "hex")));
    assert.equal((await readFuseDirectory(fs, "/")).length, Object.keys(row.files).length);
    await fs.destroy();
  }
}

for (const row of recording.cases) test(`Ducky text matches recorded ${row.name}`, async () => {
  const result = await run(row);
  if (row.args.includes("-j")) {
    assert.equal(result.exitCode, row.expected.exitCode);
    assert.equal(result.stderr, row.expected.stderr);
    assert.deepEqual(JSON.parse(result.stdout), JSON.parse(row.expected.stdout));
  } else {
    // The COM File/JPEG group label is tracked separately.
    assert.equal(result.exitCode, row.expected.exitCode);
    assert.equal(result.stderr, row.expected.stderr);
    assert.deepEqual(result.stdout.replace("[JPEG]", "[File]").split("\n").sort(), row.expected.stdout.split("\n").sort());
  }
});

test("Ducky text works through the synchronous reader", () => {
  const row = recording.cases[1]!;
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, row.args, () => Buffer.from(row.files["input.jpg"], "hex"))!), JSON.parse(row.expected.stdout));
});

test("Ducky text respects work, retained memory, decoding and output budgets before publication", async () => {
  const row = recording.cases[1]!;
  const size = Buffer.byteLength(row.expected.stdout);
  assert.deepEqual(await run(row, { maxOutputBytes: size }), row.expected);
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxDecodedBytes: 1 }, { maxOutputBytes: size - 1 }]) {
    await assert.rejects(run(row, limits), /budget/);
  }
});

test("Ducky text reads bounded UTF-16BE records without image data or trusting the character count", () => {
  // Two UTF-16 code units form one non-BMP character. Counts may disagree with the payload.
  const payload = new Uint8Array([68, 117, 99, 107, 121,
    0, 2, 0, 8, 255, 255, 255, 255, 0xd8, 0x3d, 0xde, 0x80,
    0, 3, 0, 4, 0, 0, 0, 99, 0, 0]);
  const parts = [{ marker: 236, start: 2, payload }];
  const tags: unknown[] = [];
  const resources = new Resources({ signal: new AbortController().signal });
  readJpegApp(parts, resources, (name, value, group) => { tags.push({ name, value, group }); });
  assert.deepEqual(tags, [
    { name: "Comment", value: "🚀", group: "Ducky" },
    { name: "Copyright", value: "", group: "Ducky" },
  ]);
  for (const limits of [{ maxDecodedBytes: 3 }, { maxRetainedBytes: 3 }, { maxWork: payload.length + 8 }]) {
    assert.throws(() => readJpegApp(parts, new Resources({ signal: new AbortController().signal, ...limits }), () => assert.fail("published unadmitted text")), /budget/);
  }
  for (const bytes of [[0, 2, 0, 2, 0, 0], [0, 3, 0, 5, 0, 0, 0, 0, 65], [0, 2, 0, 8, 0, 0, 0, 1]]) {
    assert.throws(() => readJpegApp([{ marker: 236, start: 2, payload: new Uint8Array([68, 117, 99, 107, 121, ...bytes]) }],
      new Resources({ signal: new AbortController().signal }), () => assert.fail("published malformed text")), /Ducky/);
  }
});
