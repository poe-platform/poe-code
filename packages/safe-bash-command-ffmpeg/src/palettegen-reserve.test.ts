import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: three frames at each size, eight opaque colors.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/palettegen-reserve.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, string> };
  expectedHex: string;
}[];

async function run(fixture: typeof fixtures[number], options: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const files = Object.fromEntries(Object.entries(fixture.case.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
  const volume = Volume.fromJSON({ ...files, "/out": "KEEP" });
  let stderr = "";
  let reserved = 0;
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: fixture.case.args, cwd: "/", env: {}, signal: new AbortController().signal,
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.equal(reserved, 0);
  for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  return { result, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

for (const fixture of fixtures) it(`matches recorded ${fixture.case.name}`, async () => {
  const output = await run(fixture);
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.bytes.toString("hex"), fixture.expectedHex);
});

it("accounts for the palette output before replacing the destination", async () => {
  const output = await run(fixtures[0]!, { limits: { maxOutputBytes: 1023 } });
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes("maxOutputBytes"), output.stderr);
  assert.equal(output.bytes.toString(), "KEEP");
});

for (const limits of [{ maxFrames: 3 }, { maxPixelsPerFrame: 255 }, { maxMemoryBytes: 767 }]) {
  it(`enforces ${Object.keys(limits)[0]} before replacing the destination`, async () => {
    const output = await run(fixtures[0]!, { limits });
    assert.notEqual(output.result.exitCode, 0);
    assert.ok(output.stderr.includes(Object.keys(limits)[0]!), output.stderr);
    assert.equal(output.bytes.toString(), "KEEP");
  });
}
