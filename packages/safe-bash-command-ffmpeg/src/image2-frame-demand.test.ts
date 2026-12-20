import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import sharp from "sharp";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const images = [
  "89504e470d0a1a0a0000000d49484452000000030000000208020000001216f14d0000001c49444154789c6360b0ad928f996957bd834138a0d7287f4d60df69003ce30724ee3b112b0000000049454e44ae426082",
  "89504e470d0a1a0a0000000d49484452000000030000000208020000001216f14d0000001d49444154789c63889b7da376d7f73937c5180ad7bd9e70966bfd1b4d006efb0ac0d20256660000000049454e44ae426082",
  "89504e470d0a1a0a0000000d49484452000000030000000208020000001216f14d0000001d49444154789c63e83dc5bee6a5da690e57860577a5f6ffb1bc271d01005c07090e0535e3920000000049454e44ae426082"
].map(hex => Buffer.from(hex, "hex"));
const input = ["-start_number", "7", "-framerate", "5/2", "-i", "/in%02d.png"];
const output = ["-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-start_number", "21", "/out%03d.png"];

async function run(args: string[], files: (Buffer | undefined)[] = images, maxFrames?: number, signal = new AbortController().signal) {
  const volume = Volume.fromJSON(Object.fromEntries(files.flatMap((bytes, index) => bytes ? [[`/in${String(index + 7).padStart(2, "0")}.png`, bytes]] : [])));
  let stderr = "";
  let decodedFrames = 0;
  const result = await executeWithVolume(createFfmpegCommand({ limits: maxFrames === undefined ? {} : { maxFrames }, onMetrics(stats) { decodedFrames = stats.decodedFrames; } }), {
    args: ["-v", "info", ...args], cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, volume, decodedFrames };
}

async function assertImages(volume: Volume, expected: Buffer[], start = 21, prefix = "out") {
  assert.deepEqual(volume.readdirSync("/").filter(name => String(name).startsWith(prefix)),
    expected.map((_, index) => `${prefix}${String(start + index).padStart(3, "0")}.png`));
  for (const [index, bytes] of expected.entries()) {
    const actual = volume.readFileSync(`/${prefix}${String(start + index).padStart(3, "0")}.png`) as Buffer;
    assert.deepEqual(await sharp(actual).raw().toBuffer({ resolveWithObject: true }),
      await sharp(bytes).raw().toBuffer({ resolveWithObject: true }));
  }
}

for (const filters of [[], ["-vf", "showinfo"]]) {
  it(`stops before a corrupt unrequested PNG with ${filters.join(" ") || "no filters"}`, async () => {
    const result = await run([...input, "-frames:v", "1", ...filters, ...output], [images[0]!, Buffer.from([0]), ...images.slice(1)]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.decodedFrames, 1);
    await assertImages(result.volume, images.slice(0, 1));
  });
}

for (const requested of [0, 1, 2, 5]) {
  it(`writes the exact prefix for ${requested} requested PNG frames within its frame budget`, async () => {
    const result = await run([...input, "-frames:v", String(requested), ...output], images, Math.max(1, requested));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.decodedFrames, Math.min(images.length, Math.max(1, requested)));
    await assertImages(result.volume, images.slice(0, requested));
  });
}

it("preserves ordinary unbounded sequences", async () => {
  const result = await run([...input, ...output]);
  assert.equal(result.exitCode, 0, result.stderr);
  await assertImages(result.volume, images);
});

for (const [before, after, expected] of [
  [[], ["-vf", "reverse"], images.slice(-1)],
  [["-ss", "0.4"], [], images.slice(1, 2)],
  [[], ["-ss", "0.4"], images.slice(1, 2)],
  [[], ["-filter_complex", "[0:v]reverse[v]", "-map", "[v]"], images.slice(-1)]
] as const) {
  it(`preserves future input for ${[...before, ...after].join(" ")}`, async () => {
    const result = await run([...before, ...input, ...after, "-frames:v", "1", ...output]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.decodedFrames, images.length);
    await assertImages(result.volume, expected);
  });
}

it("preserves another output's complete sequence", async () => {
  const result = await run([...input, "-frames:v", "1", ...output, "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "/all%03d.png"]);
  assert.equal(result.exitCode, 0, result.stderr);
  await assertImages(result.volume, images.slice(0, 1));
  await assertImages(result.volume, images, 1, "all");
});

it("keeps startup search before counting requested frames", async () => {
  const result = await run(["-start_number", "5", "-framerate", "5/2", "-i", "/in%02d.png", "-frames:v", "1", ...output], images, 1);
  assert.equal(result.exitCode, 0, result.stderr);
  await assertImages(result.volume, images.slice(0, 1));
});

it("stops at a sequence gap", async () => {
  const result = await run([...input, "-frames:v", "2", ...output], [images[0], undefined, images[2]], 1);
  assert.equal(result.exitCode, 0, result.stderr);
  await assertImages(result.volume, images.slice(0, 1));
});

it("honors cancellation with a bounded image sequence", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(run([...input, "-frames:v", "1", ...output], images, 1, controller.signal), { name: "AbortError" });
});
