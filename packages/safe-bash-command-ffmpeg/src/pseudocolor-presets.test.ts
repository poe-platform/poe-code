import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: three frames per case, all 256 alpha indices at widths 16 and 32.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/pseudocolor-presets.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, string>; expected: string;
}[];

for (let pair = 0; pair < cases.length; pair += 2) {
  const fixtures = cases.slice(pair, pair + 2);
  it(`matches all frames of ${fixtures[0]!.name} and its p alias`, async () => {
    const outputs: Buffer[] = [];
    for (const fixture of fixtures) {
      const files = Object.fromEntries(Object.entries(fixture.files).map(([path, hex]) => [`/${path}`, Buffer.from(hex, "hex")]));
      const volume = Volume.fromJSON(files);
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      assert.deepEqual(output, Buffer.from(fixture.expected, "hex"));
      assert.deepEqual(volume.readFileSync("/0"), files["/0"]);
      outputs.push(output);
    }
    assert.deepEqual(outputs[0], outputs[1]);
    const fixture = fixtures[0]!, output = outputs[0]!, input = Buffer.from(fixture.files["0"]!, "hex");
    const [width, height] = fixture.args[fixture.args.indexOf("-video_size") + 1]!.split("x").map(Number);
    const size = width! * height!, colors = new Map<number, number[]>();
    assert.equal(output.length, size * 4 * 3);
    for (let frame = 0; frame < 3; frame++) {
      const start = frame * size * 4;
      for (let pixel = 0; pixel < size; pixel++) {
        const alpha = input[start + size * 3 + pixel]!;
        const color = [0, 1, 2].map(plane => output[start + plane * size + pixel]!);
        if (colors.has(alpha)) assert.deepEqual(color, colors.get(alpha));
        else colors.set(alpha, color);
        assert.equal(output[start + size * 3 + pixel], 255);
      }
    }
    if (size >= 256) assert.equal(colors.size, 256);
  });
}
