import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCliSync, runMagickCli } from "./index.js";
import profiles from "./icc-conversion-fixtures.json" with { type: "json" };

const gray = Buffer.from(profiles["default_gray.icc"], "base64");
const srgb = readFileSync(new URL("./fixtures/icc/srgb.icc", import.meta.url));
// Recorded ImageMagick 7.1.2-35 Q16-HDRI GRAYA -> RGBA samples.
const input = "00000000000100017fff7ffffffefffeffffffff000100007fff0001fffe7ffffffffffe0000ffff7fff0000fffe0001ffff7fff0000fffe0001ffff";
const output = "000000000000000000000000000000017ffa7ffa7ffa7ffffff6fff6fff6fffefff7fff7fff7ffff00000000000000007ffa7ffa7ffa0001fff6fff6fff67ffffff7fff7fff7fffe000000000000ffff7ffa7ffa7ffa0000fff6fff6fff60001fff7fff7fff77fff000000000000fffe000000000000ffff";

it("keeps distinct profile output channels when the gray-profile image has RGB storage", () => {
  const files = new Map<string, Uint8Array>([
    ["/gray.icc", gray], ["/srgb.icc", srgb], ["/in.raw", Buffer.from("7fff7fffffff0001", "hex")],
  ]);
  const result = runConvertCliSync([
    "-size", "2x1", "-depth", "16", "-endian", "MSB", "GRAYA:/in.raw", "-profile", "/gray.icc",
    "-set", "colorspace", "sRGB", "-profile", "/srgb.icc", "RGBA:/out.raw",
  ], files);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  // Recorded with ImageMagick 7.1.2-36 Q16-HDRI; setting the colorspace
  // expands the pixel channel map, while -type TrueColorAlpha does not.
  expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe("7ffb80017ffa7ffffff9fffffff70001");
});

for (const depth of [8, 16]) {
  for (const intent of ["perceptual", "relative", "saturation", "absolute"]) {
    for (const bpc of [false, true]) {
      for (const custom of [false, true]) {
        it(`matches native gray ICC conversion at ${depth} bits, ${intent}, BPC ${bpc}, custom primaries ${custom}`, () => {
          const files = new Map<string, Uint8Array>([
            ["/gray.icc", gray], ["/srgb.icc", srgb],
            ["/in.raw", depth === 16 ? Buffer.from(input, "hex") : Buffer.from("000001017f7ffefeffff01007f01fe7ffffe00ff7f00fe01ff7f00fe01ff", "hex")],
          ]);
          const result = runConvertCliSync([
            "-size", "5x3", "-depth", String(depth), "-endian", "MSB", "GRAYA:/in.raw", "-profile", "/gray.icc",
            ...(custom ? ["-red-primary", "0.68,0.32", "-green-primary", "0.265,0.69", "-blue-primary", "0.15,0.07", "-white-point", "0.3457,0.3585"] : []),
            "-intent", intent, bpc ? "-black-point-compensation" : "+black-point-compensation", "-profile", "/srgb.icc", "RGBA:/out.raw",
          ], files);
          expect(result).toMatchObject({ exitCode: 0, stderr: "" });
          expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(depth === 16 ? output
            : "00000000010101017f7f7f7ffefefefeffffffff010101007f7f7f01fefefe7ffffffffe000000ff7f7f7f00fefefe01ffffff7f000000fe010101ff");
        });
      }
    }
  }
}

for (const variant of ["plain", "promote-first", "promote-after", "opaque"]) {
  it(`retains native gray ICC samples and alpha through SafeFS (${variant})`, async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/gray.icc", gray);
    await writeFuseFile(filesystem, "/srgb.icc", srgb);
    await writeFuseFile(filesystem, "/in.raw", Buffer.from(input, "hex"));
    const result = await runMagickCli([
      "-size", "5x3", "-depth", "16", "-endian", "MSB", "GRAYA:/in.raw", "-profile", "/gray.icc",
      ...(variant === "promote-first" ? ["-type", "TrueColorAlpha"] : variant === "opaque" ? ["-alpha", "off"] : []),
      "-intent", "relative", "+black-point-compensation", "-profile", "/srgb.icc",
      ...(variant === "promote-after" ? ["-type", "TrueColorAlpha"] : []), "RGBA:/out.raw",
    ], { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const expected = Buffer.from(output, "hex");
    if (variant === "opaque") for (let i = 6; i < expected.length; i += 8) expected.writeUInt16BE(65535, i);
    expect(Buffer.from(await readFuseFile(filesystem, "/out.raw"))).toEqual(expected);
  });
}

// Recorded ImageMagick 7.1.2-36 controls: other ICC routes retain their exact
// 16-bit and 8-bit samples, including distinct intent/BPC behavior and alpha.
it.each([
  ["rgb-cmyk", "relative", false, "ffffd2304cc3322f7fff0000ffff280800000001", "ffd14c327f00ff280000"],
  ["rgb-cmyk", "absolute", true, "ffffca1f373210297fff0000f7c804aa00000001", "ffc937107f00f7050000"],
  ["cmyk-rgb", "relative", false, "ce64a90082197fff000061aa5b270001", "cea8827f00615b00"],
  ["cmyk-rgb", "absolute", true, "b46c931a6c9d7fff0000543d4bd30001", "b4936c7f00544c00"],
  ["rgb-cmyk-rgb", "relative", false, "30344a5773437fffee0229f780980001", "304a737fed2a8000"],
  ["rgb-cmyk-rgb", "absolute", true, "2a9b48c972f87fffd04d2c7c79880001", "2a49737fcf2c7900"],
  ["rgb-gray", "relative", false, "42ef42ef42ef7fff85d085d085d00001", "4343437f85858500"],
  ["rgb-gray", "absolute", true, "42ef42ef42ef7fff85d085d085d00001", "4343437f85858500"],
] as const)("preserves %s ICC samples with %s intent and BPC %s", (route, intent, bpc, expected16, expected8) => {
  const cmykInput = route === "cmyk-rgb";
  const files = new Map<string, Uint8Array>([
    ["/gray.icc", gray], ["/srgb.icc", srgb],
    ["/cmyk.icc", readFileSync(new URL("./fixtures/icc/default_cmyk.icc", import.meta.url))],
    ["/in.raw", Buffer.from(cmykInput ? "12344567789a24687fffffff01007fff98760001" : "12344567789a7fffffff01007fff0001", "hex")],
  ]);
  const coder = route === "rgb-cmyk" ? "CMYKA" : "RGBA";
  const result = runConvertCliSync([
    "-size", "2x1", "-depth", "16", "-endian", "MSB", `${cmykInput ? "CMYKA" : "RGBA"}:/in.raw`,
    "-profile", cmykInput ? "/cmyk.icc" : "/srgb.icc", "-intent", intent,
    bpc ? "-black-point-compensation" : "+black-point-compensation",
    "-profile", route === "rgb-gray" ? "/gray.icc" : cmykInput ? "/srgb.icc" : "/cmyk.icc",
    ...(route === "rgb-cmyk-rgb" ? ["-profile", "/srgb.icc"] : []),
    "-write", `${coder}:/out16.raw`, "-depth", "8", `${coder}:/out8.raw`,
  ], files);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(Buffer.from(files.get("/out16.raw")!).toString("hex")).toBe(expected16);
  expect(Buffer.from(files.get("/out8.raw")!).toString("hex")).toBe(expected8);
});
