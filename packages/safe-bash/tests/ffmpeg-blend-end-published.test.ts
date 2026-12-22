import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six YUVA444P main frames at 4 fps and three
// secondary frames at 3 fps. Stop at the final secondary timestamp, not
// its timestamp plus duration: shortest=1 and eof_action=endall emit 3 frames.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-blend-end.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; secondHex: string; expectedHex: string;
}[];

for (const fixture of cases) {
  test(`bundled blend matches recorded EOF behavior: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const input = Buffer.from(fixture.inputHex, "hex"), secondary = Buffer.from(fixture.secondHex, "hex");
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/in2", secondary);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, Buffer.from(fixture.expectedHex, "hex"));
      const stop = fixture.args.some(arg => arg.includes("shortest=1") || arg.includes("eof_action=endall"));
      const indices = stop ? [0, 0, 1] : [0, 0, 1, 2, 2, 2];
      const frameBytes = secondary.length / 3;
      assert.deepEqual(output, Buffer.concat(indices.map(index => secondary.subarray(index * frameBytes, (index + 1) * frameBytes))));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), secondary);
    } finally {
      await fs.destroy();
    }
  });
}
