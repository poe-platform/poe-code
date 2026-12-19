import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.alloc(257 * 4);
for (let i = 0; i < 257; i++) for (let c = 0; c < 2; c++) {
  input.writeInt16LE(Math.round(4500 * Math.sin(i * (0.17 + c * 0.013) + c * 0.3)), (i * 2 + c) * 2);
}

async function render(layout: string, graph = false, format = "s16le", options = "") {
  const fs = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const filter = `surround=chl_in=stereo:chl_out=${layout}${options}`;
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-channel_layout", "stereo", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
      "-f", format, "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, fs);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  return fs.readFileSync("/out") as Buffer;
}

// PCM16 recorded with native FFmpeg 7.0.2 using the input above and default window.
for (const [layout, channels, mask, hash] of [
  ["quad(side)", 4, 0x603, "a61766105c8e94a5c62652458f119d29eb98f237ea3185132ae104499c997040"],
  ["mono", 1, 0x4, "5e63ebdf98a58c48abed2d185c30d964ae1bbffdb8e307eb0a940b6649fb7788"],
  ["2.1", 3, 0xb, "504bfeec9c3165dfc5d042f803fc7979d6b91e751017aa167da327b7b3867d84"],
  ["3.0", 3, 0x7, "3396b4a055db02a998925d5f32220566dce768e25efd3d3efe074a767f30f406"],
  ["4.0", 4, 0x107, "1063b044cb1b9b92952874d26bb50f4e719122509657109d7166c798bfd44a7f"],
  ["5.0", 5, 0x37, "a130eee9cd840cddff8f30b0b9fc7a41f6b5f9e985432b151dc9b1192fcf5c65"],
  ["6.1", 7, 0x70f, "aecfc7a1ec62c337cf415c9f4377e9ea7c96c7fe1899f648fe86cdf1e2a7fe4b"]
] as const) for (const graph of [false, true]) {
  it(`surround stereo to ${layout} preserves nonzero PCM, length and speaker order (graph=${graph})`, async () => {
    const pcm = await render(layout, graph);
    assert.equal(pcm.length, 257 * channels * 2);
    assert.ok(pcm.some(byte => byte !== 0));
    assert.equal(createHash("sha256").update(pcm).digest("hex"), hash);
    const audio = parseWav(await render(layout, graph, "wav")).tracks[0]!.decodedAudio!;
    assert.equal(audio.channels, channels);
    if (channels > 2) assert.equal(audio.channelMask, mask);
    assert.equal(audio.channelData[0]!.length, 257);
  });
}

it("surround back-center gain mutes only the back-center speaker", async () => {
  const baseline = await render("6.1");
  const muted = await render("6.1", false, "s16le", ":bc_out=0");
  let nonzero = 0;
  for (let i = 0; i < 257 * 7; i++) {
    if (i % 7 === 4) {
      assert.equal(muted.readInt16LE(i * 2), 0);
      if (baseline.readInt16LE(i * 2) !== 0) nonzero++;
    } else assert.equal(muted.readInt16LE(i * 2), baseline.readInt16LE(i * 2));
  }
  assert.ok(nonzero > 0);
});

// Native back-center controls use center phase and total magnitude.
for (const [option, hash] of [
  ["bcx=2", "c0c97fb265245e477ba53b9e8695be6abd3ae4b32e5e6b3aeaf28749b1b85423"],
  ["bcy=2", "3974fbcdc0ff5b0258bfce1a1f6bd9e09162618c889d6afbdf1ef180be72b64a"],
  ["bc_out=0.5", "0857d00140d13a1b98cd5b6e800098ef52c2e3fe5f30c7373515c7a79acd410e"],
  ["lfe_mode=sub", "c7d616ea7e08e9e39aa63b2d2030bbb19e97a27ddd9d290f09c42743ac1acdea"]
] as const) {
  it(`surround 6.1 ${option} matches native PCM`, async () => {
    const pcm = await render("6.1", false, "s16le", `:${option}`);
    assert.equal(createHash("sha256").update(pcm).digest("hex"), hash);
  });
}

it("surround quad(side) accepts the equivalent speaker mask", async () => {
  assert.deepEqual(await render("0x603"), await render("quad(side)"));
});
