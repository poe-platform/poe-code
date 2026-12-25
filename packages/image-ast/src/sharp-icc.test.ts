import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { inflateSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import sharp from "./sharp.js";
import { decodePngImage, encodePngImage } from "./codecs/png.js";

// Sharp 0.34.5 / libvips 8.17.3, independently matched by native and WASM.
// 3x2 sRGB input includes EXIF orientation 6, artist, description and XMP title.
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAABP2lDQ1BpY2MAAHicfZC/SwJxGMY/11WWWA05NBQcJU0FUUtTgYZOEfgj1Kbz/FGgdt33QprLoaloiEZrCaLZxhz6A4KgIQqirdWghpKLrw5aUM/yfnh4Xt6XB5TnvFEQ3RoUirYVDvm1eCKpuV5Q8dLPIGO6IczlSDAKIPSSMGwrzw+936PIeTe9rhfTO6/Xq8kFpbo7UY4FP1Yu+F/udEYYwBfgM0zLBkUDxku2KXkJ8BrrehqUODBlxRNJUPakn2vxieRUiy8lW9FwAJQaoOU6ONXBhfy2vCslv/dkirEI0AeMIggTwv9HpreZCRBgBmRfv3sQ2bnZ1pZnEXqeHOdtElyH0DhynM9Tx2mcgfoIta32/mYF5uugHrS91DFc7cPIQ9vzVWCoDNUbU7f0pqUCXdkNqJ/DQAKGb8G99g3j4l+xfPB+eQAAAAlwSFlzAAAD6AAAA+gBtXtSawAAAX10RVh0WE1MOmNvbS5hZG9iZS54bXAAPD94cGFja2V0IGJlZ2luPSLvu78iIGlkPSJXNU0wTXBDZWhpSHpyZVN6TlRjemtjOWQiPz48eDp4bXBtZXRhIHhtbG5zOng9ImFkb2JlOm5zOm1ldGEvIj48cmRmOlJERiB4bWxuczpyZGY9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkvMDIvMjItcmRmLXN5bnRheC1ucyMiPjxyZGY6RGVzY3JpcHRpb24geG1sbnM6ZGM9Imh0dHA6Ly9wdXJsLm9yZy9kYy9lbGVtZW50cy8xLjEvIj48ZGM6dGl0bGU+PHJkZjpBbHQ+PHJkZjpsaSB4bWw6bGFuZz0ieC1kZWZhdWx0Ij5BdWRpdCB0aXRsZTwvcmRmOmxpPjwvcmRmOkFsdD48L2RjOnRpdGxlPjwvcmRmOkRlc2NyaXB0aW9uPjwvcmRmOlJERj48L3g6eG1wbWV0YT48P3hwYWNrZXQgZW5kPSJ3Ij8+a3eI4wAAAPJlWElmSUkqAAgAAAAIAA4BAgAVAAAAfgAAABIBAwABAAAABgAAABoBBQABAAAAbgAAABsBBQABAAAAdgAAACgBAwABAAAAAgAAADsBAgAQAAAAlAAAABMCAwABAAAAAQAAAGmHBAABAAAApAAAAAAAAAA4YwAA6AMAADhjAADoAwAAT3JpZ2luYWwgZGVzY3JpcHRpb24AAE9yaWdpbmFsIGFydGlzdAAGAACQBwAEAAAAMDIxMAGRBwAEAAAAAQIDAACgBwAEAAAAMDEwMAGgAwABAAAA//8AAAKgBAABAAAAAwAAAAOgBAABAAAAAgAAAAAAAACOsZTFAAAAHElEQVR4nGO4wyXCdUeES+QOQ0VTj4icxrM7lwA++AdjTvEoPAAAAABJRU5ErkJggg==", "base64");
const expected = [202, 45, 36, 101, 217, 68, 11, 20, 211, 122, 130, 139, 22, 30, 39, 228, 220, 211];

for (const route of ["sync", "buffer", "stream", "file"] as const) {
  for (const attach of [undefined, true, false]) it(`converts sRGB to P3: ${route}, attach=${attach}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const image = sharp(input, route === "buffer" ? undefined : { filesystem: fs, workingDirectory: "/" })
      .withIccProfile("p3", attach === undefined ? undefined : { attach }).png();
    onTestFinished(() => image.dispose());
    let output: Uint8Array;
    if (route === "file") {
      await image.toFile("/out.png");
      output = await readFuseFile(fs, "/out.png");
    } else if (route === "stream") {
      const parts: Uint8Array[] = [];
      for await (const part of image.readable) parts.push(part);
      output = new Uint8Array(Buffer.concat(parts));
    } else output = route === "sync" ? image.toBufferSync() : await image.toBuffer();
    const decoded = decodePngImage(output);
    expect([...decoded.data].filter((_, index) => index % 4 !== 3)).toEqual(expected);
    expect([decoded.width, decoded.height]).toEqual([3, 2]);
    // Inspect emitted chunks directly instead of trusting our metadata reader.
    const chunks = new Map<string, Uint8Array>(), view = new DataView(output.buffer, output.byteOffset, output.byteLength);
    for (let offset = 8; offset < output.length; offset += view.getUint32(offset) + 12) {
      chunks.set(String.fromCharCode(...output.subarray(offset + 4, offset + 8)), output.subarray(offset + 8, offset + 8 + view.getUint32(offset)));
    }
    expect([...chunks.keys()].filter(type => ["eXIf", "orNT", "iTXt", "zTXt", "tEXt"].includes(type))).toEqual([]);
    expect(chunks.has("iCCP")).toBe(attach !== false);
    if (attach !== false) {
      const chunk = chunks.get("iCCP")!;
      const profile = inflateSync(chunk.subarray(chunk.indexOf(0) + 2));
      expect(profile.includes(Buffer.from("sP3C", "utf16le").swap16())).toBe(true);
    }
  });
}

it.each([null, 1, "false"])("rejects invalid attach=%s", attach => {
  const image = sharp(input);
  onTestFinished(() => image.dispose());
  expect(() => image.withIccProfile("p3", { attach: attach as boolean })).toThrow("attach");
});

it("uses the input profile when converting P3 back to sRGB", async () => {
  const original = sharp(input).withIccProfile("p3").png();
  onTestFinished(() => original.dispose());
  const image = sharp(await original.toBuffer()).withIccProfile("srgb").png();
  onTestFinished(() => image.dispose());
  const reference = [220, 8, 19, 11, 220, 19, 9, 20, 220, 120, 130, 140, 20, 30, 40, 230, 220, 210];
  const actual = [...decodePngImage(await image.toBuffer()).data].filter((_, index) => index % 4 !== 3);
  // The shared ICC engine evaluates curves directly; LittleCMS uses fixed-point
  // interpolation. Allow one code value for this inverse conversion.
  expect(Math.max(...actual.map((sample, index) => Math.abs(sample - reference[index]!)))).toBeLessThanOrEqual(1);
});

it("keeps alpha and assumes sRGB for untagged input", async () => {
  const rgba = Uint8Array.of(220, 10, 20, 0, 10, 220, 20, 128, 10, 20, 220, 255);
  const image = sharp(rgba, { raw: { width: 3, height: 1, channels: 4 } }).withIccProfile("p3").raw();
  onTestFinished(() => image.dispose());
  expect([...await image.toBuffer()]).toEqual([202, 45, 36, 0, 101, 217, 68, 128, 11, 20, 211, 255]);
  expect([...rgba]).toEqual([220, 10, 20, 0, 10, 220, 20, 128, 10, 20, 220, 255]);
});

it("clones the last requested profile and lets keepIccProfile re-enable attachment", async () => {
  const original = sharp(input).withIccProfile("srgb").withIccProfile("p3", { attach: false });
  const copy = original.clone().keepIccProfile();
  onTestFinished(() => original.dispose());
  onTestFinished(() => copy.dispose());
  const detached = decodePngImage(await original.png().toBuffer());
  const attached = decodePngImage(await copy.png().toBuffer());
  expect(detached.icc).toBeUndefined();
  expect(attached.icc).toBeDefined();
  expect(attached.data).toEqual(detached.data);
  expect([...attached.data].filter((_, index) => index % 4 !== 3)).toEqual(expected);
});

it("rejects unknown profiles instead of returning unchanged pixels", async () => {
  const image = sharp(input).withIccProfile("missing-profile").png();
  onTestFinished(() => image.dispose());
  await expect(image.toBuffer()).rejects.toThrow("Unsupported ICC profile");
});


it("retains 16-bit alpha and converts both stored sample planes", async () => {
  const samples = Uint16Array.of(56541, 2579, 5149, 12345, 2579, 56541, 5149, 65535);
  const bytes = encodePngImage({ width: 2, height: 1, data: Uint8Array.from(samples, value => Math.round(value / 257)),
    data16: samples, format: "png", channels: 4, hasAlpha: true, space: "srgb", depth: "ushort", density: 72 }, { pngBitDepth: 16 });
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const image = sharp(bytes, { filesystem: fs, workingDirectory: "/" }).withIccProfile("p3").png();
  onTestFinished(() => image.dispose());
  const sync = decodePngImage(image.toBufferSync());
  await image.toFile("/converted.png");
  const retained = decodePngImage(await readFuseFile(fs, "/converted.png"));
  expect(retained.data16).toEqual(sync.data16);
  expect(retained.data16![3]).toBe(12345);
  expect(retained.data16![7]).toBe(65535);
  // Compare high-precision colors at the recorded reference's 8-bit precision.
  const colors = [...retained.data16!].filter((_, index) => index % 4 !== 3).map(value => Math.round(value / 257));
  expect(colors).toEqual(expected.slice(0, 6));
});
