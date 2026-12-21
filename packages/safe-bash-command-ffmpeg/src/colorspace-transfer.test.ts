import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, checked against an independent fixed-point transfer model.
const recordings = JSON.parse(readFileSync(new URL("./fixtures/colorspace-transfer.json", import.meta.url), "utf8")) as {
  name: string; args: string[]; inputHex: string; expectedHex: string; packets: number[][];
}[];

for (const recording of recordings) {
  for (const format of ["rawvideo", "framecrc"]) {
    it(`converts colorspace ${recording.name} to recorded ${format}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(recording.inputHex, "hex") });
      const args = [...recording.args];
      args[args.length - 2] = format;
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      if (format === "rawvideo") assert.equal(output.toString("hex"), recording.expectedHex);
      else {
        const text = output.toString();
        assert.ok(text.includes("#tb 0: 1/4"), text);
        assert.deepEqual(text.split("\n").filter(line => line && !line.startsWith("#"))
          .map(line => line.split(",").map(Number)), recording.packets);
      }
      assert.equal((volume.readFileSync("/in") as Buffer).toString("hex"), recording.inputHex);
    });
  }
}
