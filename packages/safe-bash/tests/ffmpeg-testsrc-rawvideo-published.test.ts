import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, type FfmpegLimits } from "../src/commands/ffmpeg/index.js";

async function render(source: string, args: string[] = [], limits?: Partial<FfmpegLimits>, pipe = false) {
  const fs = createMemoryFuseFileSystem();
  const output: Uint8Array[] = [];
  let stderr = "";
  try {
    const result = await createFfmpegCommand(limits ? { limits } : {}).execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", source,
        ...args, "-f", "rawvideo", pipe ? "pipe:1" : "/out.raw"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { output.push(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stderr, bytes: pipe ? Buffer.concat(output)
      : Buffer.from(await readFuseFile(fs, "/out.raw")) };
  } finally {
    await fs.destroy();
  }
}

for (const [width, height] of [[64, 48], [128, 72]] as const) {
  it(`defaults testsrc ${width}x${height} rawvideo to exact RGB24 bytes`, async () => {
    const source = `testsrc=s=${width}x${height}:r=5:d=0.6`;
    const actual = await render(source, ["-frames:v", "3"]);
    const explicit = await render(source, ["-frames:v", "3", "-pix_fmt", "rgb24"]);
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(explicit.exitCode, 0, explicit.stderr);
    assert.equal(actual.bytes.length, width * height * 3 * 3);
    assert.deepEqual(actual.bytes, explicit.bytes);
  });
}

// Compact recorded FFmpeg 7.0.2 references from testsrc.test.ts and testsrc2.test.ts.
for (const [source, format, frameSize, hashes] of [
  ["testsrc=s=16x8:r=2:d=0.5", "rgb24", 384,
    ["29a11cf4feef25fd4455278ef894089ee4ed0c07468690ed0121990ed726fad6"]],
  ["testsrc2=s=16x16:r=2:d=1", "yuv420p", 384,
    ["7496a5837480a949a4342dc0c41f2ea8091d62935b9cebb76eb76a3f84e1cba4",
      "a5aad829870d90b1d82c369de63e01bbd45eba9dbb4093b977aaddf76be61cc6"]]
] as const) {
  it(`retains native ${format} for ${source}`, async () => {
    const actual = await render(source);
    const explicit = await render(source, ["-pix_fmt", format]);
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(explicit.exitCode, 0, explicit.stderr);
    assert.equal(actual.bytes.length, frameSize * hashes.length);
    assert.deepEqual(actual.bytes, explicit.bytes);
    assert.deepEqual(hashes.map((_, index) => createHash("sha256")
      .update(actual.bytes.subarray(index * frameSize, (index + 1) * frameSize)).digest("hex")), hashes);
  });
}

for (const format of ["gray", "yuv420p"]) {
  it(`honors testsrc conversion to ${format} in the source and output filters`, async () => {
    const source = "testsrc=s=16x8:r=2:d=1";
    const explicit = await render(source, ["-pix_fmt", format]);
    assert.equal(explicit.exitCode, 0, explicit.stderr);
    assert.equal(explicit.bytes.length, 16 * 8 * 2 * (format === "gray" ? 1 : 1.5));
    for (const actual of [await render(`${source},format=${format}`),
      await render(source, ["-vf", `format=${format}`])]) {
      assert.equal(actual.exitCode, 0, actual.stderr);
      assert.deepEqual(actual.bytes, explicit.bytes);
    }
  });
}

for (const pipe of [false, true]) {
  it(`checks negotiated RGB24 bytes against the ${pipe ? "pipe" : "file"} budget`, async () => {
    const source = "testsrc=s=16x8:r=2:d=1";
    const limit = pipe ? "maxOutputBytes" : "maxFileBytes";
    const rejected = await render(source, [], { [limit]: 767 }, pipe);
    assert.notEqual(rejected.exitCode, 0);
    assert.ok(rejected.stderr.includes("limit exceeded"), rejected.stderr);
    assert.ok(rejected.bytes.length <= 767);
    for (const [args, length] of [[[], 768], [["-pix_fmt", "yuv420p"], 384]] as const) {
      const actual = await render(source, [...args], { [limit]: length }, pipe);
      assert.equal(actual.exitCode, 0, actual.stderr);
      assert.equal(actual.bytes.length, length);
    }
  });
}

it("honors the frame limit before writing default RGB24 output", async () => {
  const actual = await render("testsrc=s=16x8:r=2:d=1", ["-frames:v", "1"], { maxFileBytes: 384 });
  assert.equal(actual.exitCode, 0, actual.stderr);
  assert.equal(actual.bytes.length, 384);
});
