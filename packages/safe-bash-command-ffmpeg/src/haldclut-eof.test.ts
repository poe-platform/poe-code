import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: four RGB main frames and two changing level-2 CLUTs.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/haldclut-eof.json.gz", import.meta.url))).toString()) as
  { name: string; args: string[]; files: Record<string, string>; expected: string; timing: string }[];

for (const fixture of cases) {
  it(`matches recorded Hald pixels and timing: ${fixture.name}`, async () => {
    const files = Object.fromEntries(Object.entries(fixture.files).map(([name, hex]) => [name, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    for (const format of ["rawvideo", "framecrc"]) {
      const args = [...fixture.args];
      args[args.length - 2] = format;
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      if (format === "rawvideo") assert.equal(output.toString("hex"), fixture.expected);
      else {
        // Header ordering and padding are muxer presentation; compare the clock and frame records.
        const records = (text: string) => text.trim().split("\n")
          .filter(line => line.startsWith("#tb") || !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim()));
        assert.deepEqual(records(output.toString()), records(fixture.timing));
      }
    }
    for (const [name, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(name), bytes);
  });
}
