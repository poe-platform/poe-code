import assert from "node:assert/strict";
import { it } from "node:test";
import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 getpix reference: 4x4 planar ramps, sampled at
// (X + 1.75, Y - 1.5). Every output plane receives the same lookup.
const samples = [
  ["0306090903060909030609090f121515", "3235383832353838323538383e414444",
    "6164676761646767616467676d707373", "9093969690939696909396969c9fa2a2"],
  ["4043464640434646404346464c4f5252", "6f7275756f7275756f7275757b7e8181",
    "9ea1a4a49ea1a4a49ea1a4a4aaadb0b0", "cdd0d3d3cdd0d3d3cdd0d3d3d9dcdfdf"]
];

for (const [format, planes] of [["gray", 1], ["gbrp", 3], ["gbrap", 4]] as const) {
  for (const [input, prefix] of ["a", "b"].entries()) {
    for (let plane = 0; plane < 4; plane++) {
      it(`bundled custom xfade ${prefix}${plane} respects the ${format} plane count`, async () => {
        const expected = Buffer.from(samples[input]![Math.min(plane, planes - 1)]!, "hex");
        assert.deepEqual(await run(format, planes, `${prefix}${plane}`), Buffer.concat(Array(planes).fill(expected)));
      });
    }
  }
}

// Full-frame digests from the larger recorded FFmpeg n7.0.2 GBRP cases.
for (const [width, height, lookup, digest] of [
  [8, 6, "a3", "d2ed545bcafdab2f620b74c5898c732e90823f859755ccd7eadce974a622e85e"],
  [8, 6, "b3", "35299402d6db4685f90fe2f73eea716fbe9d7a956bfd173aac7d8d83e10f7e17"],
  [16, 12, "a3", "8ab80e3c3a2a1aa5550dd72cb9650ba978e4cddee097c6a6d3a1e76c70fb64d9"],
  [16, 12, "b3", "00bb305c76e660a7dec2361f0be39e6c5fb0e8c55444f061ac314310ce414960"],
] as const) {
  it(`bundled custom xfade ${lookup} clamps the GBRP plane at ${width}x${height}`, async () => {
    const actual = await run("gbrp", 3, lookup, "[0:v][1:v]", width, height);
    assert.equal(actual.length, width * height * 3);
    assert.equal(createHash("sha256").update(actual).digest("hex"), digest);
  });
}

it("bundled custom xfade retains the GBRP plane count after input filtering", async () => {
  for (const [input, prefix] of ["a", "b"].entries()) {
    const expected = Buffer.from(samples[input]![2]!, "hex");
    assert.deepEqual(await run("gbrp", 3, `${prefix}3`, "[0:v]hflip,hflip[a];[1:v]hflip,hflip[b];[a][b]"),
      Buffer.concat([expected, expected, expected]));
  }
});

async function run(format: string, planes: number, lookup: string, graph = "[0:v][1:v]", width = 4, height = 4) {
  const pixels = width * height;
  const inputs = [0, 1].map(input => {
    const frame = Buffer.from(Array.from({ length: pixels * planes }, (_, i) =>
      (61 * input + 47 * Math.floor(i / pixels) + 3 * (i % pixels)) % 256));
    return Buffer.concat([frame, frame, frame, frame]);
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/a", inputs[0]!);
    await writeFuseFile(fs, "/b", inputs[1]!);
    const options = ["-f", "rawvideo", "-pixel_format", format, "-video_size", `${width}x${height}`, "-framerate", "4"];
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      args: ["-v", "error", ...options, "-i", "/a", ...options, "-i", "/b",
        "-filter_complex", `${graph}xfade=transition=custom:duration=1:offset=0:expr='${lookup}(X+1.75,Y-1.5)'`,
        "-frames:v", "1", "-pix_fmt", format, "-f", "rawvideo", "/out"],
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a")), inputs[0]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/b")), inputs[1]);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally { await fs.destroy(); }
}
