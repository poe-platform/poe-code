import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand } from "./index.js";

// Recorded FFmpeg 5.1.4 (@ffmpeg/core 0.12.10) stereo float reference.
const input = Buffer.from("a4703d0ad763c0bf1f85eb51b88ed0bf48e17a14ae87b3bf3e0ad7a3707dcabf2085eb51b81e99bf3e0ad7a370ddc3bfe07a14ae47e19b3f7b14ae47e17ababfb81e85eb5138b43ff6285c8fc275aabf5c8fc2f528bcc03f0014ae47e17a143f5c8fc2f5285cc73f0ad7a3703d8aaa3f5c8fc2f528fccd3f85eb51b81e85ba3fae47e17a144ed23fc2f5285c8fe2c33fae47e17a149ed53f1f85eb51b88ed2bf48e17a14ae87bbbf3e0ad7a3707dcebf90c2f5285c8facbf3e0ad7a370ddc7bf8014ae47e17a70bf3e0ad7a3703dc1bf703d0ad7a370a83f7b14ae47e13ab5bfb81e85eb5178b93fec51b81e85eb9fbf5c8fc2f5285cc33f14ae47e17a14953f", "hex");
const expected = Buffer.from("00000040943510bf000000a0fc5f20bf0000004027d548bf00000080188159bf00000000327971bf00000020925d82bf00000060d1b18dbf000000808226a0bf00000080e9bba0bf000000a0953eb3bf00000000226fa9bf000000001237c0bf000000800dc9a7bf000000c0cf5dc3bf000000a0199985bf000000e01b02bfbf000000408c1ba83f00000000c548a9bf000000c02178b93f0000006044ad913f000000009fcdc03f000000a03d91a73f000000e0104ac33f00000000fde3a53f000000c0bf67c53f000000008415963f0000004032ffc43f000000a0a1599bbf000000803a5ebc3f000000a032a2bbbf000000002e678c3f000000405803c7bf", "hex");

for (const graph of [false, true]) it(`asupercut retains negotiated float arithmetic with double output (${graph ? "graph" : "simple"})`, async () => {
  const actual = await run("aformat=sample_fmts=fltp,asetnsamples=n=3:p=0,asupercut=cutoff=20000:order=10:level=0.7", graph);
  assert.deepEqual(actual, expected);
});

// Compact outputs recorded from upstream FFmpeg 8.0.1 Wasm, with the same
// stereo input. Float arithmetic is exact; double tolerates libm rounding.
for (const [order, precision, sampleRate, cutoff, hex] of [
  [3, "fltp", 96000, 30000, "000000e0d1049abf00000040e448aabf00000040b7b0b2bf000000000a39c4bf000000800aa0afbf0000002069b6c5bf00000000f08a4e3f00000060e627b6bf00000000856ba23f00000080e029aabf0000006038f2af3f000000c01bdba0bf000000c0c7b5ba3f0000006008388b3f000000408f11c23f000000005b0eaa3f00000000df65c63f00000080722eb53f000000a02b2bcb3f000000001ba7963f000000a07239c33f000000a00e33c5bf000000405edca3bf000000801ad5cbbf000000c0e2e4b6bf00000080b677babf000000a0e30b993f0000002087beb0bf000000407ccaaf3f000000c08b19afbf00000080e826b13f00000040c3db80bf"],
  [20, "fltp", 48000, 20000, "00000060abca68bf000000e0870b79bf000000e00b8696bf000000809664a7bf000000401f14afbf000000e07115c1bf000000800429b2bf000000400f7fc7bf0000008048c387bf00000040f1f4bbbf000000606e68a83f0000004052979dbf000000e034e9ad3f000000400286a3bf00000020b561b83f00000000f2a466bf00000080c32fc33f00000080826bb13f00000000d88ec53f00000000130daf3f00000080ac28c93f00000000b198983f000000c0c915c53f000000401b4dbbbf0000000020064dbf0000004029fecfbf000000405c38bbbf000000c093c5c1bf00000000201e8abf00000000abfd95bf00000040183cb83f0000008090f7b3bf"],
  [10, "dblp", 96000, 20000, "4685cd60943510bfb9d15ca1fc5f20bfae30376827d548bfdecfed85188159bfda417019327971bf489c0f2f925d82bfc4957783d1b18dbffefe2d8f8226a0bf50da9eaee9bba0bfca8f66bf953eb3bfa1291b3a226fa9bf55e994201237c0bfeb5170c30dc9a7bf5d0d6dd1cf5dc3bf3e940a401a9985bf788f38ea1b02bfbf7a932d648c1ba83f428ffd1dc548a9bf223723d82178b93f8ae7355844ad913f611a2c2a9fcdc03f0bb812cd3d91a73ff6d47e02114ac33f4ad93b40fde3a53f01bf10eebf67c53f1c6cab278415963feb55623a32ffc43f07a5af19a2599bbf2f1810ab3a5ebc3fe85ae1e332a2bbbf222495602f678c3faa166b675803c7bf"],
] as const) it(`asupercut ${precision} order ${order} at ${sampleRate} Hz matches upstream`, async () => {
  const actual = await run(`aformat=sample_fmts=${precision},asupercut=cutoff=${cutoff}:order=${order}:level=0.7`, false, "f64le", sampleRate);
  const reference = Buffer.from(hex, "hex");
  assert.equal(actual.length, reference.length);
  for (let offset = 0; offset < actual.length; offset += 8) {
    if (precision === "fltp") assert.equal(actual.readDoubleLE(offset), reference.readDoubleLE(offset));
    else assert.ok(Math.abs(actual.readDoubleLE(offset) - reference.readDoubleLE(offset)) < 1e-14);
  }
});

// 1031 frames exercise multiple 127-sample frames and an unpadded partial tail.
// Hashes retain all encoded PCM16 samples without a large binary fixture.
for (const [order, cutoff, hash] of [
  [3, 20000, "7249ae5ad0cdad4f0bfcee82edf39d878810c53da772248ecefde9352f436af2"],
  [10, 20000, "29d72d483b2daca34c1a6849058a055922933af9007f49ae90a9b7d2fa142d07"],
  [20, 30000, "2156ead894b7c0d25c3649446e4514a7caae9da7d3b926500fc19c162756fca9"],
] as const) it(`asupercut float order ${order} retains state and PCM16 rounding across frames`, async () => {
  const bytes = Buffer.alloc(1031 * 16);
  for (let i = 0; i < 1031; i++) {
    bytes.writeDoubleLE(((i * 73) % 997 - 498) / 997, i * 16);
    bytes.writeDoubleLE(((i * 113) % 991 - 495) / 991, i * 16 + 8);
  }
  const actual = await run(`aformat=sample_fmts=fltp,asetnsamples=n=127:p=0,asupercut=cutoff=${cutoff}:order=${order}:level=0.7`, false, "s16le", 96000, bytes);
  assert.equal(actual.length, 1031 * 4);
  assert.equal(createHash("sha256").update(actual).digest("hex"), hash);
});

for (const precision of ["fltp", "dblp"]) {
  it(`anull preserves negotiated ${precision}`, async () => {
    const actual = await run(`aformat=sample_fmts=${precision},anull`);
    for (let offset = 0; offset < input.length; offset += 8) {
      assert.equal(actual.readDoubleLE(offset), precision === "fltp" ? Math.fround(input.readDoubleLE(offset)) : input.readDoubleLE(offset));
    }
  });
  for (const rate of [8000, 40000]) it(`asupercut ${precision} bypass at ${rate} Hz ignores level`, async () => {
    const actual = await run(`aformat=sample_fmts=${precision},asupercut=level=0`, false, "f64le", rate);
    const reference = await run(`aformat=sample_fmts=${precision},anull`, false, "f64le", rate);
    assert.deepEqual(actual, reference);
  });
}

async function run(filter: string, graph = false, output = "f64le", sampleRate = 96000, bytes = input) {
  const volume = Volume.fromJSON({ "/in": bytes });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "f64le", "-ar", String(sampleRate), "-ac", "2", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]), "-f", output, "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  return volume.readFileSync("/out") as Buffer;
}
