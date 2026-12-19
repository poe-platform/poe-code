import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function render(options: string, input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba",
        "-video_size", "8x4", "-framerate", "4", "-i", "/in", "-vf", `colorchannelmixer=${options}`,
        "-frames:v", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}

// Recorded FFmpeg 5.1.4 WASM bytes; preserve arithmetic is unchanged in 7.0.2.
const mixed = "062f5311104c783c1a699d672386c2922ca3e7bd36c00ce840dd311349fa563e52177b695c34a0946651c5bf6f6eeaea788b0f1502a834400cc5596b15e27e961effa3c1281cc8ec3239ed173b5612424473376d4e905c9858ad81c361caa6ee6ae7cb197404f0447e21156f073e3a9a105b5fc51a7884f02495a91b2db2ce46";
const preserved = "06335a111255863c1e77b267289ae09233beffbd36c00ce840dd31134cff593e6a1e9e69663ab2946853c9bf6f6eeaeac7e7191502aa35400dcf5e6b17f5899621ffb5c1281cc8ec333af3174d7018424d823e6d57a1679866ca96c377f9ccee89ffff197404f044e93d276f0844409a12696ec51e8c9af02aaec61b35d2f346";
const halfway = "0631561111507f3c1c70a8672690d19230b0fabd36c00ce840dd31134aff583e5e1a8d696137a9946752c7bf6f6eeaeaa0b9141502a934400cca5b6b16ec839620ffacc1281cc8ec333af01744631542487a3b6d539861985fbb8cc36ce1b9ee79ffe8197404f044b42f1e6f07413d9a116266c51c828ff027a2b71b31c2e046";

it("bundled colorchannelmixer changes pixels for paired preserve mode and amount controls", async () => {
  const input = Buffer.from(Array.from({ length: 32 }, (_, i) =>
    [(19 * i + 13) % 256, (29 * i + 47) % 256, (37 * i + 83) % 256, (43 * i + 17) % 256]).flat());
  const outputs = new Map<string, Buffer>();
  for (const [options, expected] of [
    ["rr=0.5", mixed],
    ["rr=0.5:pa=0.5", mixed],
    ["rr=0.5:pc=none:pa=1", mixed],
    ["rr=0.5:pc=lum:pa=1", preserved],
    ["rr=0.5:pc=lum:pa=0", mixed],
    ["rr=0.5:pc=lum:pa=0.5", halfway]
  ] as const) {
    const output = await render(options, input);
    assert.equal(output.toString("hex"), expected, options);
    assert.deepEqual(output.filter((_, index) => index % 4 === 3), input.filter((_, index) => index % 4 === 3));
    outputs.set(options, output);
  }
  assert.notDeepEqual(outputs.get("rr=0.5:pc=none:pa=1"), outputs.get("rr=0.5:pc=lum:pa=1"));
  assert.notDeepEqual(outputs.get("rr=0.5:pc=lum:pa=0"), outputs.get("rr=0.5:pc=lum:pa=0.5"));
});

it("bundled colorchannelmixer admits every preserve mode and preserves the alpha matrix", async () => {
  const input = Buffer.from("643c144c".repeat(32), "hex");
  const options = "rr=0.5:gg=0.5:bb=0.5:aa=0.5:pa=1";
  const inactive = await render(`${options}:pc=none`, input);
  assert.equal(inactive.toString("hex"), "321e0a26".repeat(32));
  for (const mode of ["lum", "max", "avg", "sum", "nrm", "pwr"]) {
    const output = await render(`${options}:pc=${mode}`, input);
    // Halving RGB gives a preserve ratio of two, except avg adds one before averaging.
    assert.equal(output.toString("hex"), (mode === "avg" ? "633c1426" : "643c1426").repeat(32), mode);
    assert.notDeepEqual(output, inactive, mode);
  }
});
