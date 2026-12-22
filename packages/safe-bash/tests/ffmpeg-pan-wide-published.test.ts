import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.from("60f048f430f818fc0000e803d007b80b71f059f441f829fc1100f903e107c90b82f06af452f83afc22000a04f207da0b", "hex");

// FFmpeg 7.0.2 recordings for three eight-channel PCM16 frames.
// Reversed-route expectations apply the recorded SWR Q15 matrix after routing:
// 19195 for retained speakers, 13573 for the folded back/side speaker.
const layouts = [
  {
    name: "7.1(wide)",
    identity: Buffer.from("d9f623f96cfbb6fd3c03240700000000e3f62df976fbc0fd4d03350700000000edf637f980fbcafd5e03460700000000", "hex"),
    reversed: [1757, 1172, 586, 0, -1828, -2828, 0, 0,
      1767, 1182, 596, 10, -1811, -2811, 0, 0,
      1777, 1191, 606, 20, -1794, -2794, 0, 0]
  },
  {
    name: "7.1(wide-side)",
    identity: Buffer.from("d9f623f96cfbb6fd0000000094047c08e3f62df976fbc0fd00000000a5048d08edf637f980fbcafd00000000b6049e08", "hex"),
    reversed: [1757, 1172, 586, 0, 0, 0, -2172, -3172,
      1767, 1182, 596, 10, 0, 0, -2155, -3155,
      1777, 1191, 606, 20, 0, 0, -2138, -3138]
  },
  { name: "7.1", identity: input, reversed: undefined }
];

for (const layout of layouts) {
  for (const reversed of [false, true]) {
    for (const filter of ["pan", "channelmap"]) {
      test(`bundled ${filter} preserves ${layout.name} PCM (${reversed ? "reversed" : "identity"} route)`, async () => {
        const route = Array.from({ length: 8 }, (_, channel) => reversed ? 7 - channel : channel);
        const mapped = Buffer.alloc(input.length);
        for (let frame = 0; frame < 3; frame++) {
          route.forEach((source, channel) => mapped.writeInt16LE(
            input.readInt16LE((frame * 8 + source) * 2), (frame * 8 + channel) * 2));
        }
        let expected = mapped;
        if (filter === "pan") {
          if (!reversed) expected = layout.identity;
          else if (layout.reversed) {
            expected = Buffer.alloc(input.length);
            layout.reversed.forEach((sample, index) => expected.writeInt16LE(sample, index * 2));
          }
        }
        const expression = filter === "pan"
          ? `pan=${layout.name}|${route.map((source, channel) => `c${channel}=c${source}`).join("|")}`
          : `channelmap=map=${route.join("|")}:channel_layout=${layout.name}`;
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/in", input);
          let stderr = "";
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "8", "-i", "/in",
              "-af", expression, "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
