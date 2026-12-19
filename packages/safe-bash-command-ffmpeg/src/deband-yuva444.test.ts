import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

const input = Buffer.from(Array.from({ length: 256 }, (_, offset) => {
  const plane = Math.floor(offset / 64), i = offset % 64;
  return 80 + plane * 25 + ((i * 7 + Math.floor(i / 8) * 11 + plane * 3) % 21);
}));

async function run(filter: string, pixelFormat = "yuva444p") {
  const volume = Volume.fromJSON({ "/in": input.subarray(0, pixelFormat === "yuva444p" ? 256 : 192) });
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", pixelFormat,
      "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-vf", filter,
      "-frames:v", "1", "-pix_fmt", pixelFormat, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  return volume.readFileSync("/out") as Buffer;
}

// Recorded FFmpeg 5.1.4 outputs. Fixed negative range/direction avoid random sampling differences.
for (const [options, alphaHash, colorHash] of [
  ["range=-2:direction=-0.7", "1bf163432cb1a31c3d7a6603836598b12d178d339264735c8da591c57115edda", "0a46052c24d0d5c52d092c2f9d1218dc78f60702fdf114a519af4360ef758965"],
  ["range=-2:direction=-0.7:1thr=0.1", "ea528a9698189594375f5870315c334086e65319ac231b2785097fda8e96a6f2", "634a4e7ee564b3067205174de62359b7eca566b45913f477866a411a7fb90a25"],
  ["range=-2:direction=-0.7:2thr=0.1", "64a0421245c4148e97543b7474e0dd0f3d969bed7a3907a3bea3947635710b8c", "9e845158b44fbaefc4045afd7f06b54b19bea198992d4e3361c7266b6901a932"],
  ["range=-2:direction=-0.7:3thr=0.1", "dcc8040236ce52d070df437809134c412afb3bf19ddf04c8202dd42a094b86b9", "da75aee718778141f77f71aada129293a1b77924d5b20207ea5fd44356075c1a"],
  ["range=-2:direction=-0.7:4thr=0.1", "759e06033532fa3eeba607c103aa9bed19e60614657e58cf099ea27ecc03bf37", "0a46052c24d0d5c52d092c2f9d1218dc78f60702fdf114a519af4360ef758965"],
  ["range=-2:direction=-0.7:blur=0", "89ffaacbe46b9a2754ccd072dbe710abd9af58c64e148bc96981d042c31a1ef8", "38bdb15ddc74533d28d6cb53868a5eddaaf366a43c76a1b30b270333558c7bba"],
  ["range=-2:direction=-0.7:coupling=1", "3b9d3e6e8927f0e3ce604fa5e48bf23d292362b41f0739984a6aabd86844f74d", "7ae0bbbb8638b1c93069ca11d709cb795304e6ffd92935a9e9d2261a098ee61c"],
  ["range=-3:direction=-0.7", "218930bec04780215aabda08b87e7dff29ee9e94aaee121b80649c612dd1815b", "b8c0e3e01253fc765739496f76b7da650c0b7f36f17d5dc46526563fe46ccc3c"],
  ["range=-2:direction=-1.2", "7037e02692b943666af49148fbd7660948912fc975a7a5c701887bddea2ff40d", "32e0b07cae33742d6e38ac5d3d12378dc89d9feefff0390ab8efcc1a6962a470"],
] as const) {
  for (const [pixelFormat, hash] of [["yuva444p", alphaHash], ["yuv444p", colorHash]] as const) {
    it(`matches recorded ${pixelFormat} deband ${options}`, async () => {
      const output = await run(`deband=${options}`, pixelFormat);
      assert.equal(output.length, pixelFormat === "yuva444p" ? 256 : 192);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    });
  }
}

it("applies the fourth threshold only to alpha", async () => {
  const baseline = await run("deband=range=-2:direction=-0.7");
  const output = await run("deband=range=-2:direction=-0.7:4thr=0.1");
  assert.deepEqual(output.subarray(0, 192), baseline.subarray(0, 192));
  assert.equal(output.subarray(192).filter((value, i) => value !== baseline[192 + i]).length, 49);
});

it("lets the alpha threshold veto coupled changes to every plane", async () => {
  const filter = "deband=range=-2:direction=-0.7:1thr=0.1:2thr=0.1:3thr=0.1:4thr=0.00003";
  const coupled = await run(`${filter}:coupling=1`);
  const independent = await run(filter);
  assert.deepEqual(coupled, input);
  assert.notDeepEqual(independent.subarray(0, 192), input.subarray(0, 192));
  assert.deepEqual(independent.subarray(192), input.subarray(192));
});

it("retains filtered alpha samples through a subsequent deband", async () => {
  const filter = "deband=range=-2:direction=-0.7:4thr=0.1";
  const output = await run(`${filter},deband=1thr=0.00003:2thr=0.00003:3thr=0.00003:4thr=0.00003`);
  assert.deepEqual(output, await run(filter));
});
