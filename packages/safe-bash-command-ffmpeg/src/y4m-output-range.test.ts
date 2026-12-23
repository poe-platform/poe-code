import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const codec of [[], ["-c:v", "copy"]]) {
  for (const [source, override, target] of [["LIMITED", "pc", "FULL"], ["FULL", "tv", "LIMITED"]] as const) {
    for (const explicit of [false, true]) {
      it(`${codec.length ? "copies" : "encodes"} Y4M ${source} with ${explicit ? override : "omitted"} output range and unchanged samples`, async () => {
        const header = "YUV4MPEG2 W2 H2 F2:1 Ip A1:1 C420jpeg XYSCSS=420JPEG XCOLORRANGE=";
        const frames = Buffer.concat([
          Buffer.from("FRAME\n"), Buffer.from("0010ebff4080", "hex"),
          Buffer.from("FRAME\n"), Buffer.from("ffeb1000c040", "hex")
        ]);
        const input = Buffer.concat([Buffer.from(`${header}${source}\n`), frames]);
        const volume = Volume.fromJSON({ "/in.y4m": input });
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg",
          args: ["-v", "error", "-y", "-i", "/in.y4m", ...codec, "-fps_mode", "passthrough",
            "-pix_fmt", "yuv420p", "-f", "yuv4mpegpipe", ...(explicit ? ["-color_range", override] : []), "/out.y4m"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(volume.readFileSync("/out.y4m"),
          Buffer.concat([Buffer.from(`${header}${explicit ? target : source}\n`), frames]));
        assert.deepEqual(volume.readFileSync("/in.y4m"), input);
      });
    }
  }
}
