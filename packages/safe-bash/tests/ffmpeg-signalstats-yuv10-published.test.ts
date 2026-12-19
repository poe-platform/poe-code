import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled signalstats measures retained 10-bit YUV samples and preserves frame hashes", async () => {
  // Each plane has four six-sample groups. Rotate the groups between frames:
  // distributions stay constant, but temporal differences must use 10-bit words.
  const planes = [[5, 256, 764, 1008], [0, 256, 768, 1023], [1023, 768, 256, 0]];
  const frames = Array.from({ length: 3 }, (_, frame) => {
    const bytes = Buffer.alloc(144);
    for (const [p, values] of planes.entries()) {
      for (let i = 0; i < 24; i++) {
        bytes.writeUInt16LE(values[(Math.floor(i / 6) + frame) % 4]!, (p * 24 + i) * 2);
      }
    }
    return bytes;
  });
  // Direct sample arithmetic: saturation=floor(hypot(U-512,V-512));
  // hue=floor(180+atan2(U-512,V-512)*180/pi). Bit depth counts set bits in the OR.
  const measurements = {
    YMIN: "5", YLOW: "5", YAVG: "508.25", YHIGH: "1008", YMAX: "1008",
    UMIN: "0", ULOW: "0", UAVG: "511.75", UHIGH: "1023", UMAX: "1023",
    VMIN: "0", VLOW: "0", VAVG: "511.75", VHIGH: "1023", VMAX: "1023",
    SATMIN: "362", SATLOW: "362", SATAVG: "542.5", SATHIGH: "723", SATMAX: "723",
    HUEMED: "315", HUEAVG: "224.75", YBITDEPTH: "9", UBITDEPTH: "10", VBITDEPTH: "10"
  };
  const input = Buffer.concat(frames);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await shell.exec("ffmpeg -v error -f rawvideo -pixel_format yuv444p10le -video_size 6x4 -framerate 3 -i /in -vf signalstats,metadata=print:file=/tags -vsync 0 -pix_fmt yuv444p10le -f framehash /out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const records = new TextDecoder().decode(await readFuseFile(fs, "/tags")).trim().split("frame:").slice(1);
    assert.equal(records.length, 3);
    for (const [n, record] of records.entries()) {
      const [header, ...lines] = record.trim().split("\n");
      assert.equal(Number(header!.split("pts:")[1]!.trim().split(" ")[0]), n);
      assert.equal(Number(header!.split("pts_time:")[1]), Number((n / 3).toFixed(6)));
      const actual = Object.fromEntries(lines.map(line => line.slice("lavfi.signalstats.".length).split("=")));
      assert.deepEqual(actual, { ...measurements,
        YDIF: n === 0 ? "0" : "501.5", UDIF: n === 0 ? "0" : "511.5", VDIF: n === 0 ? "0" : "511.5"
      });
    }
    const hashes = new TextDecoder().decode(await readFuseFile(fs, "/out")).trim().split("\n")
      .filter(line => !line.startsWith("#")).map(line => line.split(",").map(field => field.trim()));
    assert.deepEqual(hashes, frames.map((frame, n) => ["0", String(n), String(n), "1", "144",
      createHash("sha256").update(frame).digest("hex")]));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
