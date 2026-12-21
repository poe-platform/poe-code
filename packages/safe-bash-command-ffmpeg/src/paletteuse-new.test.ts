import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: three RGBA frames with alpha values around 128 and palette
// light endpoints 255, 128, 64. The final palette entry is transparent green.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/paletteuse-new.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, string> };
  model: { expected: string };
}[];

async function run(fixture: typeof fixtures[number], args = fixture.case.args,
  options: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const files = Object.fromEntries(Object.entries(fixture.case.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
  const volume = Volume.fromJSON({ ...files, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  return { result, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

for (const fixture of fixtures) it(`matches recorded paletteuse ${fixture.case.name}`, async () => {
  const output = await run(fixture);
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.bytes.toString("hex"), fixture.model.expected);
});

it("retains the first palette by default", async () => {
  const fixture = fixtures[0]!;
  const output = await run(fixture, fixture.case.args.map(arg => arg.replace(":new=0", "")));
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.bytes.toString("hex"), fixture.model.expected);
});

it("enforces the output limit before replacing the destination", async () => {
  const output = await run(fixtures[0]!, undefined, { limits: { maxOutputBytes: 767 } });
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes("maxOutputBytes"), output.stderr);
  assert.equal(output.bytes.toString(), "KEEP");
});
