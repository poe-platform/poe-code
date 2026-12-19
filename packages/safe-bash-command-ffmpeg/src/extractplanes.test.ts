import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

async function run(filter: string, input = "101a242e38424c56606a747e", format = "yuv444p", size = "2x2",
  outputArgs: string[] = ["-pix_fmt", "gray"], options: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const volume = Volume.fromJSON({ "/in.raw": Buffer.from(input, "hex"), "/out.raw": "keep" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format, "-video_size", size,
      "-i", "/in.raw", "-vf", filter, ...outputArgs, "-f", "rawvideo", "/out.raw"],
    cwd: "/", env: {}, signal: new AbortController().signal,

    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out.raw") };
}

// Native Linux FFmpeg 7.0.2-static: source samples, without limited-range expansion.
for (const [plane, expected] of [["y", "101a242e"], ["u", "38424c56"], ["v", "606a747e"]]) {
  it(`extracts the original ${plane} plane through the public command`, async () => {
    const result = await run(`extractplanes=${plane}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), expected);
  });
}

// Native FFmpeg 7.0.2-static: YUVA420 preserves the source bytes in all four planes.
const yuva420 = "111c27323d48535e69747f8a95a0abb6c1ccd7e2";
for (const [filter, expected] of [
  ["extractplanes=y", "111c27323d48535e"],
  ["extractplanes=u", "6974"],
  ["extractplanes=v", "7f8a"],
  ["extractplanes=a", "95a0abb6c1ccd7e2"],
  ["alphaextract", "95a0abb6c1ccd7e2"]
]) {
  it(`extracts YUVA420 source bytes with ${filter}`, async () => {
    const result = await run(filter!, yuva420, "yuva420p", "4x2");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.output.toString("hex"), expected);
  });
}

for (const [plane, expected] of [
  ["y", "000102030405060708"], ["u", "090a0b0c"],
  ["v", "0d0e0f10"], ["a", "111213141516171819"]
]) {
  it(`extracts YUVA420 ${plane} with rounded-up odd chroma dimensions`, async () => {
    const result = await run(`extractplanes=${plane}`, "000102030405060708090a0b0c0d0e0f10111213141516171819", "yuva420p", "3x3");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), expected);
  });
}

it("preserves YUVA420 alpha per frame through downstream grayscale filtering", async () => {
  const second = "111c27323d48535e69747f8a00ff01fe02fd03fc";
  const result = await run("alphaextract,hflip", yuva420 + second, "yuva420p", "4x2", []);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), "b6aba095e2d7ccc1fe01ff00fc03fd02");
});

it("checks YUVA420 extraction output limits before replacing the destination", async () => {
  const result = await run("extractplanes=a", yuva420, "yuva420p", "4x2", undefined,
    { limits: { maxOutputBytes: 7 } });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /maxOutputBytes/);
  assert.equal(result.output.toString(), "keep");
});

// Compact planar input: extraction returns the original samples, including alpha endpoints.
const yuva444 = "00101f4080c0ebff00ff01807ffe20c0ff008001fe7fc02000ff01fe7f8020c0";
for (const [filter, expected] of [
  ["extractplanes=y", "00101f4080c0ebff"],
  ["extractplanes=u", "00ff01807ffe20c0"],
  ["extractplanes=v", "ff008001fe7fc020"],
  ["extractplanes=a", "00ff01fe7f8020c0"],
  ["alphaextract", "00ff01fe7f8020c0"]
]) {
  it(`extracts YUVA444 source bytes with ${filter} and infers grayscale output`, async () => {
    const result = await run(filter!, yuva444, "yuva444p", "4x2", []);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.output.toString("hex"), expected);
  });
}

it("preserves YUVA444 alpha per frame through downstream grayscale filtering", async () => {
  const second = yuva444.slice(0, -16) + "ff00fe01807fc020";
  const result = await run("alphaextract,hflip", yuva444 + second, "yuva444p", "4x2", []);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), "fe01ff00c020807f01fe00ff20c07f80");
});

for (const filter of ["alphaextract", "extractplanes=a"]) {
  it(`checks YUVA444 ${filter} output limits before replacing the destination`, async () => {
    const result = await run(filter, yuva444, "yuva444p", "4x2", [],
      { limits: { maxOutputBytes: 7 } });
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /maxOutputBytes/);
    assert.equal(result.output.toString(), "keep");
  });
}

const rgba = "4080c0ff4080c0800a141e00ff002040";

// Native FFmpeg 7.0.2-static, including color samples under transparent alpha.
for (const [plane, expected] of [["r", "40400aff"], ["g", "80801400"], ["b", "c0c01e20"], ["a", "ff800040"]]) {
  it(`extracts the original RGBA ${plane} component in pixel order`, async () => {
    const result = await run(`extractplanes=${plane}`, rgba, "rgba");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), expected);
  });
}

it("preserves the RGBA-to-YUV luma extraction control", async () => {
  const result = await run("format=yuv444p,extractplanes=y", rgba, "rgba");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), "74742055");
});

it("infers grayscale output for a named alpha plane", async () => {
  const result = await run("extractplanes=planes=a", rgba, "rgba", "2x2", []);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), "ff800040");
});

it("passes extracted RGB frames to downstream filters with opaque alpha", async () => {
  const result = await run("extractplanes=r,hflip", rgba.repeat(2), "rgba", "2x2", ["-pix_fmt", "rgba"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), "404040ff404040ffffffffff0a0a0aff".repeat(2));
});

it("checks RGB extraction output limits before replacing the destination", async () => {
  const result = await run("extractplanes=r", rgba, "rgba", "2x2", undefined,
    { limits: { maxOutputBytes: 3 } });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /maxOutputBytes/);
  assert.equal(result.output.toString(), "keep");
});

for (const [format, filter] of [["rgb24", "extractplanes=a"], ["yuv444p", "extractplanes=r"]]) {
  it(`rejects unavailable RGB/alpha planes in ${format}`, async () => {
    const result = await run(filter!, undefined, format);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /extractplanes/);
    assert.equal(result.output.toString(), "keep");
  });
}

it("keeps ordinary grayscale conversion unchanged", async () => {
  const result = await run("null");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), "000c1723");
});

it("accepts the named plane option and infers grayscale output", async () => {
  const result = await run("extractplanes=planes=u", undefined, undefined, undefined, []);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), "38424c56");
});

for (const [format, input, expected] of [
  ["yuv420p", "101a242e38424c5660606a747e808a949e", "606a747e"],
  ["yuv422p", "101a242e38424c5660606a747e808a909aa4aeb4bec8d2", "606a747e808a"]
]) {
  it(`extracts subsampled ${format} chroma at its own odd-sized dimensions`, async () => {
    const result = await run("extractplanes=u", input, format, "3x3");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), expected);
  });
}

it("preserves multiple frames and passes extracted pixels to downstream filters", async () => {
  const result = await run("extractplanes=u,hflip", "101a242e38424c56606a747e101a242e0001feff606a747e");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), "4238564c0100fffe");
});

for (const filter of ["extractplanes=u+v", "extractplanes=bogus", "extractplanes=u:bogus=1", "extractplanes=u:v"]) {
  it(`rejects ${filter} before replacing the output`, async () => {
    const result = await run(filter);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /extractplanes/);
    assert.equal(result.output.toString(), "keep");
  });
}

it("checks output limits before replacing the destination", async () => {
  const result = await run("extractplanes=u", undefined, undefined, undefined, undefined,
    { limits: { maxOutputBytes: 3 } });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /maxOutputBytes/);
  assert.equal(result.output.toString(), "keep");
});

for (const [format, filter] of [["rgb24", "extractplanes=y"], ["yuv444p", "format=rgb24,extractplanes=u"]]) {
  it(`rejects unavailable YUV planes after ${format} / ${filter}`, async () => {
    const result = await run(filter!, undefined, format);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /extractplanes: requires retained 8-bit planar YUV input/);
    assert.equal(result.output.toString(), "keep");
  });
}
