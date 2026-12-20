import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

const source = "4080c0ff4080c0800a141e00ff002040";

async function render(filter: string, input = source, destination = "pipe:1", pixelFormat = "rgba") {
  const volume = Volume.fromJSON({ "/out.raw": "existing output" });
  volume.writeFileSync("/in.raw", Buffer.from(input, "hex"));
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", pixelFormat, "-video_size", "2x2", "-framerate", "4", "-i", "/in.raw",
      "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-bitexact", "-f", "rawvideo", destination],
    cwd: "/", env: {}, signal: new AbortController().signal,

    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } }
  } as never, volume);
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString(), volume };
}

// Exact native FFmpeg 7.0.2 RGBA output, including invisible RGB samples.
for (const [filter, expected] of [
  ["null", source],
  ["colorchannelmixer", source],
  ["colorchannelmixer=aa=0.5", "4080c0804080c0400a141e00ff002020"],
  ["colorchannelmixer=rr=0:rb=1:br=1:bb=0", "c08040ffc08040801e140a002000ff40"],
  ["colorchannelmixer=0:0:1:0:0:1:0:0:1:0:0", "c08040ffc08040801e140a002000ff40"],
  ["colorchannelmixer=rr=2:rg=-1:ar=1:aa=0", "0080c0400080c04000141e0aff0020ff"],
  ["colorchannelmixer=rr=0:ra=1:gg=0:gr=1:bb=0:bg=1:aa=0:ab=1", "ff4080c0804080c0000a141e40ff0020"],
  ["colorchannelmixer=aa=1/2, colorchannelmixer=aa=2", "4080c0ff4080c0800a141e00ff002040"]
] as const) {
  it(`matches native RGBA bytes for ${filter}`, async () => {
    const result = await render(filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.toString("hex"), expected);
  });
}

it("rounds each coefficient contribution to nearest even before summing", async () => {
  const result = await render("colorchannelmixer=rr=0.5:rg=0.5:gg=0.5:bb=0.5:aa=0.5", "01010101030303030505050507070707");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString("hex"), "00000000040202020402020208040404");
});

it("mixes each frame and writes the resulting bytes to a file", async () => {
  const result = await render("colorchannelmixer=aa=0.5", source.repeat(2), "/out.raw");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/out.raw").toString("hex"), "4080c0804080c0400a141e00ff002020".repeat(2));
});

for (const option of ["rr=2.01", "aa=-2.01", "rg=NaN", "bb=1/0", "rr=", "unknown=1", "pc=lum"]) {
  it(`rejects ${option} without replacing existing output`, async () => {
    const result = await render(`colorchannelmixer=${option}`, source, "/out.raw");
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /colorchannelmixer/);
    assert.equal(result.volume.readFileSync("/out.raw").toString(), "existing output");
    assert.equal(result.stdout.length, 0);
  });
}

// Four distinct pixels, repeated across three frames. Expected contributions
// follow FFmpeg 7.0.2: absent alpha contributes zero, actual alpha is retained.
for (const [format, input, redFromAlpha, mixed] of [
  ["rgb24", "14283c64788c0c1824c8b4a0", "00283c00788c00182400b4a0", "0a1414323c64060c0c645ac8"],
  ["gbrp", "287818b43c8c24a014640cc8", "287818b43c8c24a000000000", "143c0c5a14640cc80a320664"],
  ["rgba", "14283c5064788ca00c182430c8b4a028", "50283c50a0788ca03018243028b4a028", "320064288200ff501e003c187846f014"],
  ["gbrap", "287818b43c8c24a014640cc850a03028", "287818b43c8c24a050a0302850a03028", "0000004664ff3cf032821e7828501814"]
] as const) {
  for (const [filter, expected] of [
    ["colorchannelmixer=rr=0:ra=1", redFromAlpha],
    ["colorchannelmixer=rr=0.5:ra=0.5:gg=0.5:ga=-0.5:bb=0:br=1:ba=1:aa=0.5", mixed]
  ] as const) {
    it(`uses ${format} alpha availability for ${filter} across frames`, async () => {
      const result = await render(filter, input.repeat(3), "pipe:1", format);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout.toString("hex"), expected.repeat(3));
    });
  }
}

it("keeps absent alpha opaque when a later format filter adds an alpha channel", async () => {
  const result = await render("format=rgb24,colorchannelmixer=rr=0:ra=1:aa=0,format=rgba");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString("hex"), "0080c0ff0080c0ff00141eff000020ff");
});

// Compact 16-bit reference samples: FFmpeg n7.0.2 rounds each coefficient
// contribution to nearest even, sums at native depth, then clips to 0..65535.
// Odd words distinguish contribution rounding from rounding the final sum.
for (const [format, input, permutation, rounding, negative, alpha, quarter, clipping] of [
  ["rgb48le", "0100030005000101e503cb07ffff0180034005000100fdff",
    "030005000100e503cb07010101800340ffff0100fdff0500",
    "0200020002007202f201e60300c00040022002000000fe7f",
    "050003000500c906e503cb0703000180034000000100fdff",
    "00000100030000000101e5030000ffff0180000005000100",
    "0300030005001f05e503cb07028001800340ff7f0100fdff",
    "000006000a001000ca07960fffffffff06800a000200ffff"],
  ["rgba64le", "01000300050007000101e503cb07b10bffff0180034001c005000100fdff0000",
    "0300050001000700e503cb070101b10b01800340ffff01c00100fdff05000000",
    "02000200020004007202f201e603d80500c000400220006002000000fe7f0000",
    "0500030005000100c906e503cb070101030001800340ffff00000100fdff0500",
    "0700010003000500b10b0101e503cb0701c0ffff01800340000005000100fdff",
    "03000300050006001f05e503cb07be090280018003400280ff7f0100fdfffe7f",
    "000002000a000e001000f201960f6217ffff02a00680ffff0a000200ffff0000"]
] as const) {
  for (const [filter, expected] of [
    ["null", input],
    ["colorchannelmixer", input],
    ["colorchannelmixer=rr=0:rg=1:gg=0:gb=1:bb=0:br=1", permutation],
    ["colorchannelmixer=rr=0.5:rg=0.5:gg=0.5:bb=0.5:aa=0.5", rounding],
    ["colorchannelmixer=rr=-1:rg=2:ar=1:aa=0", negative],
    ["colorchannelmixer=rr=0:ra=1:gg=0:gr=1:bb=0:bg=1:aa=0:ab=1", alpha],
    ["colorchannelmixer=rr=0.25:rg=0.25:rb=0.5:ab=0.5:aa=0.5", quarter],
    ["colorchannelmixer=rr=2:rg=-0.5:gg=2:ga=-0.5:bb=2:aa=2", clipping],
    ["colorchannelmixer,colorchannelmixer", input]
  ] as const) {
    it(`preserves native ${format} samples across frames for ${filter}`, async () => {
      const result = await render(filter, input.repeat(3), "pipe:1", format);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout.toString("hex"), expected.repeat(3));
    });
  }

  it(`retains big-endian ${format.slice(0, -2)} samples and clips native contributions`, async () => {
    const result = await render("colorchannelmixer=rr=2:rg=-0.5:gg=2:ga=-0.5:bb=2:aa=2",
      Buffer.from(input, "hex").swap16().toString("hex"), "pipe:1", `${format.slice(0, -2)}be`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.toString("hex"), Buffer.from(clipping, "hex").swap16().toString("hex"));
  });
}

// Four 2x2 RGBA frames at 4 fps; exact bytes qualified with FFmpeg WASM 5.1.4.
const timedSource = "013f83000141840101438581014586ff053f85000541860105438781054588ff093f8700094188010943898109458aff0d3f89000d418a010d438b810d458cff";
const swapped = "013f83000141840101438581014586ff853f05008641050187430581884505ff873f090088410901894309818a4509ff893f0d008a410d018b430d818c450dff";
const swapCommands = "0.25 colorchannelmixer rr 0;0.25 colorchannelmixer rb 1;0.25 colorchannelmixer br 1;0.25 colorchannelmixer bb 0";

for (const [commands, filters, expected] of [
  ["0.25 colorchannelmixer rr 1", "colorchannelmixer", timedSource],
  [swapCommands, "colorchannelmixer", swapped],
  [`${swapCommands};0.75 colorchannelmixer rr 1;0.75 colorchannelmixer rb 0;0.75 colorchannelmixer br 0;0.75 colorchannelmixer bb 1`,
    "colorchannelmixer", swapped.slice(0, 96) + timedSource.slice(96)],
  ["0.5 colorchannelmixer@mix rr 0;0.5 colorchannelmixer@mix rg 1;0.5 colorchannelmixer@mix gg 0;0.5 colorchannelmixer@mix gb 1;0.5 colorchannelmixer@mix bb 0;0.5 colorchannelmixer@mix br 1",
    "colorchannelmixer@other,colorchannelmixer@mix",
    timedSource.slice(0, 64) + "3f8709004188090143890981458a09ff3f890d00418a0d01438b0d81458c0dff"],
  ["0.25 colorchannelmixer rr 0.5", "colorchannelmixer",
    "013f83000141840101438581014586ff023f85000241860102438781024588ff043f8700044188010443898104458aff063f890006418a0106438b8106458cff"],
  ["0.25 colorchannelmixer@missing rr 0", "colorchannelmixer@mix", timedSource],
  ["0.25 colorchannelmixer rr 0.5;0.5 colorchannelmixer rr invalid;0.5 colorchannelmixer rr 3;0.5 colorchannelmixer rr NaN;0.75 colorchannelmixer rr default",
    "colorchannelmixer", timedSource.slice(0, 32) + "023f85000241860102438781024588ff043f8700044188010443898104458aff" + timedSource.slice(96)],
  [swapCommands, "colorchannelmixer@first,colorchannelmixer@second", swapped]
] as const) {
  it(`applies timed coefficients at the triggering frame: ${commands}`, async () => {
    const result = await render(`sendcmd=c='${commands}',${filters}`, timedSource);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.toString("hex"), expected);
  });
}

it("updates native 16-bit coefficients without discarding low sample bits", async () => {
  const input = "01000300050007000101e503cb07b10bffff0180034001c005000100fdff0000";
  const halfRed = "00000300050007008000e503cb07b10b00800180034001c002000100fdff0000";
  const result = await render("sendcmd=c='0.25 colorchannelmixer rr 0.5',colorchannelmixer", input.repeat(2), "pipe:1", "rgba64le");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString("hex"), input + halfRed);
});
