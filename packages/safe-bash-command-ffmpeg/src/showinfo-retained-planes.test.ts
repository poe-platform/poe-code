import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded native-plane Adler32 (seed 0), rounded mean and population deviation.
// Each 3x2 frame uses full-depth packed samples or G/B/R/A and Y/U/V/A plane order.
// Gray16le and GBRAP reproduce the independently qualified FFmpeg reference frames.
for (const [format, hex, statistics] of [
  ["gray16le", "00007502ea045f07d409490c", " checksum:127602FD plane_checksum:[127602FD] mean:[1573] stdev:[1074.2]"],
  ["gray16be", "0000027504ea075f09d40c49", " checksum:0FBD02FD plane_checksum:[0FBD02FD] mean:[1573] stdev:[1074.2]"],
  ["rgb48le", "0000ef1ede3dcd5cbc7bab9a9ab989d878f76716563545543473239212b101d0f0eedf0d", " checksum:3C5F114B plane_checksum:[3C5F114B] mean:[30903] stdev:[20002.7]"],
  ["rgb48be", "00001eef3dde5ccd7bbc9aabb99ad889f77816673556544573349223b112d001eef00ddf", " checksum:3BFC114B plane_checksum:[3BFC114B] mean:[30903] stdev:[20002.7]"],
  ["rgba64le", "0000ef1ede3dcd5cbc7bab9a9ab989d878f76716563545543473239212b101d0f0eedf0dce2cbd4bac6a9b898aa879c7", " checksum:35F117F9 plane_checksum:[35F117F9] mean:[30994] stdev:[18596.6]"],
  ["rgba64be", "00001eef3dde5ccd7bbc9aabb99ad889f77816673556544573349223b112d001eef00ddf2cce4bbd6aac899ba88ac779", " checksum:349217F9 plane_checksum:[349217F9] mean:[30994] stdev:[18596.6]"],
  ["gbrp", "00254a6f94b9476c91b6db008eb3d8fd2247", " checksum:47A8087F plane_checksum:[050F022B 09E202D5 0DB5037F] mean:[93 121 149] stdev:[63.2 72.1 77.0]"],
  ["gbrap", "00254a6f94b9476c91b6db008eb3d8fd2247d5fa1f44698e", " checksum:872A0BA8 plane_checksum:[050F022B 09E202D5 0DB5037F 0C880329] mean:[93 121 149 135] stdev:[63.2 72.1 77.0 77.0]"],
  ["yuva444p", "00254a6f94b9476c91b6db008eb3d8fd2247d5fa1f44698e", " checksum:872A0BA8 plane_checksum:[050F022B 09E202D5 0DB5037F 0C880329] mean:[93 121 149 135] stdev:[63.2 72.1 77.0 77.0]"],
  ["yuv420p10le", "00007500ea005f01d4014902d3004801a6011b02", " checksum:342004BF plane_checksum:[120802DF 03DD011C 02D300C4] mean:[293 270 481] stdev:[199.8 58.5 58.5]"],
  ["yuv444p10le", "00007500ea005f01d4014902d3004801bd013202a7021c03a6011b02900205037a03ef03", " checksum:A1370882 plane_checksum:[120802DF 16BF02D6 118002CD] mean:[293 504 715] stdev:[199.8 199.8 199.8]"]
] as const) {
  for (const checksum of [true, false]) {
    it(`reports retained ${format} planes with checksum=${checksum}`, async () => {
      const input = Buffer.from(hex.repeat(3), "hex");
      const volume = Volume.fromJSON({ "/in.raw": input });
      const output: Uint8Array[] = [];
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", format, "-video_size", "3x2",
          "-framerate", "7/3", "-i", "/in.raw", "-vf",
          checksum ? "showinfo" : "setsar=3/2,setfield=tff,showinfo=checksum=0",
          "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "pipe:1"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes: Uint8Array) { output.push(bytes); } },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.concat(output), input);
      const rows = stderr.split("\n").filter(line => line.startsWith("[showinfo] n:"));
      assert.deepEqual(rows, ["0", "0.428571", "0.857143"].map((time, n) =>
        `[showinfo] n:${n} pts:${n} pts_time:${time} duration:1 duration_time:0.428571 ` +
        `fmt:${format} cl:unspecified sar:${checksum ? "0/1" : "3/2"} s:3x2 ` +
        `i:${checksum ? "P" : "T"} iskey:1 type:I${checksum ? statistics : ""}`));
    });
  }
}
