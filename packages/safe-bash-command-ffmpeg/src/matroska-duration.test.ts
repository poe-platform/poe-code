import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 output; the gap must not extend the preceding packet.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/matroska-duration.json", import.meta.url), "utf8")) as {
  name: string; args: string[]; inputHex: string; native: string; exit: number;
}[];

for (const fixture of fixtures) {
  for (const sync of [false, true]) {
    for (const explicit of [false, true]) {
      it(`${fixture.name} packet durations: sync=${sync}, explicit=${explicit}`, async () => {
        const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex") });
        const args = ["-v", "error", ...(explicit ? ["-f", "matroska"] : []), "-i", "/in", "-c", "copy", "-f", "framecrc", "/out"];
        if (sync) {
          // Checksums use the async command; first exercise the synchronous demux/remux path.
          assert.equal(evalSyncFfmpeg(["-y", ...args.slice(0, -3), "-f", "matroska", "/sync.mkv"], undefined,
            path => volume.readFileSync(path) as Buffer,
            (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
          volume.writeFileSync("/in", volume.readFileSync("/sync.mkv"));
        }
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, fixture.exit, stderr);
        const normalize = (text: string) => text.split("\n").filter(line => !line.startsWith("#software:"));
        assert.deepEqual(normalize(volume.readFileSync("/out", "utf8") as string), normalize(fixture.native));
      });
    }
  }
}
