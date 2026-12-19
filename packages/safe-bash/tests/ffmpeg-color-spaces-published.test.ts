import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const yuv = "437dc10f67c935ab2bb549e78f41fdc3936d513f3739455b7ba5d9175fb10d73e35de16f07a9550bcb9569472f211d23";

async function run(filter: string, complex = false, input = yuv, pixelFormat = "yuv444p", size = "4x4") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", Buffer.from(input, "hex"));
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      fs,
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", pixelFormat,
        "-video_size", size, "-framerate", "1", "-i", "/in",
        ...(complex ? ["-filter_complex", `[0:v]${filter}[v]`, "-map", "[v]"] : ["-vf", filter]),
        "-pix_fmt", "yuv444p", "-vsync", "0", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stderr, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally {
    await fs.destroy();
  }
}

// Unknown input metadata already satisfies these constraints: samples must remain exact.
for (const filter of ["null", "format=pix_fmts=yuv444p", "format=color_spaces=unknown",
  "format=pix_fmts=yuv444p:color_spaces=unknown", "format=color_spaces=bt709|unknown",
  "format=color_spaces=unknown|bt709", "format=yuv444p:unknown"]) {
  it(`preserves unknown-space samples through ${filter}`, async () => {
    const result = await run(filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), yuv);
  });
}

for (const option of ["color_spaces=unknown", "pix_fmts=yuv444p:color_spaces=unknown"]) {
  it(`negotiates ${option} in filter_complex`, async () => {
    const result = await run(`format=${option}`, true);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), yuv);
  });
}

for (const value of ["bogus", "unknown|bogus", "bogus|unknown", "unknown|", "|unknown", "2", "unspecified"]) {
  it(`rejects invalid color-space list ${value} without replacing output`, async () => {
    const result = await run(`format=color_spaces=${value}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("Invalid argument"), result.stderr);
    assert.equal(result.output.toString(), "keep");
  });
}

// Complete recorded native FFmpeg 7.0.2 RGB24 -> YUV444P outputs.
const rgb = "101e2e40546a829cb8d624466a90b8103c6a9acc2e649cd6407ebe2e72b82e78c440901064ba409a24821072d66ad26ad6721082249a40ba64109040c4782eb8722ebe7e40d69c642ecc9a6a3c10b8906a4624d6b89c826a54402e1e10d6ccc4bebab8b8babec4ccd6101e2e40546a829cb8d624466a90b8103c6a9acc2e649cd6407ebe2e72b82e78c440901064ba409a24821072d66ad26ad6721082249a40ba64109040c4782eb8722ebe7e40d69c642ecc9a6a3c10b8906a4624d6b89c82";
const conversions = [
  ["bt709", "28569352873eac8f756a6e75984a66ab7e47946f807a849d9f499140995b2cc1b0b0be28569352873eac8f756a6e75984a66ab7e47946f807a849d9f49914099888c8f7d9599409fa2a6a950539db65d4baa676a585b5e627a686bcb7275787b7f8285888c8f7d9599409fa2a6a950539db65d4baa676a585b5e627a686bcb72797673cd6e6b7065625f5c625fb05157b0a54e4ba4a19f9c3d9693888d8a8885827f7c797673cd6e6b7065625f5c625fb05157b0a54e4ba4a19f9c3d9693888d"],
  ["smpte170m", "28559260863da38d73676c6b8e56639f82538863837d879f924b92499b5c2dc1b1b0be28559260863da38d73676c6b8e56639f82538863837d879f924b92499b898d9075979b42a2a5a9ac545798ba6246a66c7054585b5f816669c97074777b7f8286898d9075979b42a2a5a9ac545798ba6246a66c7054585b5f816669c970797673cc6c697563605d5a6663ad4e5ab3a1514da7a4a19d3e9794828e8b8885827f7c797673cc6c697563605d5a6663ad4e5ab3a1514da7a4a19d3e9794828e"]
] as const;
for (const [space, expected] of conversions) {
  it(`negotiates ${space} and converts RGB samples with its matrix`, async () => {
    const result = await run(`format=color_spaces=${space}:pix_fmts=yuv444p`, false, rgb, "rgb24", "8x8");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), expected);
  });
}

it("keeps a negotiated matrix through later constraints and a complex graph", async () => {
  const result = await run("format=color_spaces=ictcp|bt709:pix_fmts=yuv444p,format=color_spaces=unknown|bt709",
    true, rgb, "rgb24", "8x8");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), conversions[0][1]);
});

it("rejects invalid color-space names in filter_complex", async () => {
  const result = await run("format=color_spaces=unknown|bogus", true);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("Invalid argument"), result.stderr);
  assert.equal(result.output.toString(), "keep");
});
